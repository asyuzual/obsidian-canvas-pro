import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  InitialCards,
  onCanvasImport,
  watchImportedCards,
  watchMarginNotes,
} from './canvas-import';
import {InkStore, type InkCanvas} from './ink-store';

void test('import observers survive a failing subscriber and restore native and ink hooks', async t => {
  t.mock.method(console, 'warn', () => {});
  const raw = () => 42;
  const board: InkCanvas = {
    data: {},
    nodes: new Map(),
    view: {file: {}},
    readonly: false,
    history: {data: []},
    requestPushHistory: {run() {}},
    pushHistory() {},
    getData() {
      return {};
    },
    requestSave() {},
    clear() {},
    importData: raw,
  };
  const bad = onCanvasImport(board, () => {
    throw Error('module unavailable');
  });
  const ink = new InkStore(board);
  const batches: unknown[] = [];
  ink.subscribe(batch => batches.push(batch));
  const imports: unknown[] = [];
  const watch = onCanvasImport(board, input => imports.push(input));
  const paste = {nodes: [{id: 'a'}]};
  assert.equal(board.importData(paste, false), 42);
  board.importData({nodes: []}, true);
  await Promise.resolve();
  assert.deepEqual(imports, [paste, {nodes: []}]);
  assert.deepEqual(batches, [null]);
  watch();
  ink.destroy();
  bad();
  assert.ok(board.importData === raw);
});

void test('fallback bursts render only surviving changes, once per ID, with the last value', async () =>
  check(
    fc.asyncProperty(
      fc.array(fc.tuple(fc.nat(8), fc.boolean()), {
        minLength: 1,
        maxLength: 60,
      }),
      async edits => {
        const nodes = new Map<string, {id: string; value: number}>();
        const actual = new Map<string, number>();
        let renders = 0;
        const stop = watchImportedCards({nodes}, ({id, value}) => {
          renders++;
          actual.set(id, value);
        });
        for (const [value, [key, insert]] of edits.entries()) {
          const id = String(key);
          if (insert) nodes.set(id, {id, value});
          else nodes.delete(id);
        }
        await Promise.resolve();
        stop();
        assert.deepEqual(
          actual,
          new Map([...nodes].map(([id, n]) => [id, n.value])),
        );
        assert.equal(renders, nodes.size);
        assert.ok(nodes.set === Map.prototype.set);
      },
    ),
  ));

void test('locked importData falls back to incremental updates without borders or a board scan', async () => {
  for (const methods of [true, false]) {
    let reads = 0;
    let notes: string[] = [];
    const getData = () => {
      reads++;
      return {canvasLodMarginNotes: notes};
    };
    const nodes = new Map(
      Array.from({length: 5000}, (_, i) => [
        String(i),
        {id: String(i), getData},
      ]),
    );
    const board = {
      nodes,
      ...(methods
        ? {
            addNode(node: {id: string; getData: typeof getData}) {
              nodes.set(node.id, node);
            },
            removeNode(node: {id: string}) {
              nodes.delete(node.id);
            },
          }
        : {}),
      importData(add: boolean) {
        const node = {id: 'child', getData};
        if (add) {
          if (this.addNode) this.addNode(node);
          else nodes.set(node.id, node);
          notes = ['final'];
        } else if (this.removeNode) this.removeNode(node);
        else nodes.delete(node.id);
      },
    };
    Object.defineProperty(board, 'importData', {
      configurable: false,
      writable: false,
    });
    const before = board.addNode;
    const marks: unknown[] = [];
    const margins = watchMarginNotes(board, (id, data) => {
      if (id === 'child') marks.push(data);
    });
    const batches: unknown[] = [];
    const stop = onCanvasImport(board, input => batches.push(input));
    reads = 0;
    board.importData(true);
    board.importData(true);
    await Promise.resolve();
    board.importData(false);
    await Promise.resolve();
    board.importData(true);
    await Promise.resolve();
    assert.deepEqual(marks, [['final'], ['final']]);
    assert.equal(reads, 2);
    assert.deepEqual(batches, Array(3).fill({nodes: [{id: 'child'}]}));
    board.importData(false);
    margins();
    stop();
    await Promise.resolve();
    assert.equal(batches.length, 3);
    assert.equal(board.addNode, before);
    assert.ok(nodes.set === Map.prototype.set);
    assert.ok(nodes.delete === Map.prototype.delete);
  }
});

void test('locked imports observe in-place history changes, without intercepting saves or watching normal history twice', async () => {
  const initial = {id: 'same', file: 'a.canvas', canvasLodPreview: false};
  const updated = {...initial, file: 'b.canvas', canvasLodPreview: true};
  let data = initial;
  const card = {id: 'same', getData: () => data};
  const board = {
    nodes: new Map([[card.id, card]]),
    importData(snapshot: {nodes: (typeof initial)[]}) {
      data = snapshot.nodes[0];
    },
    applyHistory(snapshot: {nodes: (typeof initial)[]}) {
      this.importData(snapshot);
      return 42;
    },
    requestSave() {},
  };
  const original: unknown = Object.getOwnPropertyDescriptor(
    board,
    'applyHistory',
  )?.value;
  const applied: (typeof initial)[] = [];
  for (const locked of [false, true]) {
    if (locked)
      Object.defineProperty(board, 'importData', {
        configurable: false,
        writable: false,
      });
    const stop = watchImportedCards(board, node =>
      applied.push(node.getData()),
    );
    assert.equal(board.applyHistory === original, !locked);
    assert.equal(board.applyHistory({nodes: [updated]}), 42);
    await Promise.resolve();
    board.requestSave();
    board.applyHistory({nodes: [initial]});
    await Promise.resolve();
    assert.deepEqual(applied.splice(0), [initial, updated, initial]);
    assert.equal(board.nodes.get(card.id), card);
    stop();
    assert.ok(board.applyHistory === original);
  }
});

void test('a later history wrapper can unwind after the final import subscriber', async () => {
  const applyHistory = () => 42;
  const board = {applyHistory};
  const stop = onCanvasImport(board, () => {});
  const prior = board.applyHistory;
  const wrapped = () => prior();
  board.applyHistory = wrapped;
  stop();
  assert.equal(board.applyHistory, wrapped);
  board.applyHistory = prior;
  await Promise.resolve();
  assert.equal(board.applyHistory, applyHistory);
});

void test('direct deletes and clear release previews even on hosts with importData', () =>
  check(
    fc.asyncProperty(
      fc.uniqueArray(fc.nat(200), {minLength: 2, maxLength: 35}),
      fc.boolean(),
      async (ids, useBoard) => {
        const nodes = new Map(ids.map(n => [String(n), {id: String(n)}]));
        const board = {
          nodes,
          importData() {},
          ...(useBoard
            ? {
                removeNode(node: {id: string}) {
                  nodes.delete(node.id);
                },
                clear() {
                  nodes.clear();
                },
              }
            : {}),
        };
        const watched = new Set<string>();
        let renders = 0;
        let reconciles = 0;
        const stop = watchImportedCards(
          board,
          card => {
            watched.add(card.id);
            renders++;
          },
          {
            changed: replace => {
              if (!replace) return;
              reconciles++;
              for (const id of watched) if (!nodes.has(id)) watched.delete(id);
            },
            missing: id => watched.delete(id),
          },
        );
        assert.equal(renders, ids.length);
        for (const n of ids.slice(1)) {
          if (board.removeNode) board.removeNode({id: String(n)});
          else nodes.delete(String(n));
        }
        await Promise.resolve();
        assert.deepEqual([...watched], [String(ids[0])]);
        assert.equal(renders, ids.length);
        assert.equal(reconciles, 0);
        if (board.clear) board.clear();
        else nodes.clear();
        await Promise.resolve();
        assert.equal(watched.size, 0);
        assert.equal(reconciles, 1);
        stop();
        assert.ok(nodes.delete === Map.prototype.delete);
        assert.ok(nodes.clear === Map.prototype.clear);
      },
    ),
  ));

void test('ink and import subscribers can leave in either order without changing native calls', () =>
  check(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.array(fc.constantFrom('add', 'undo', 'remove', 'clear', 'throw'), {
        minLength: 1,
        maxLength: 16,
      }),
      async (inkFirst, stopInkFirst, gap, actions) => {
        const calls: string[] = [];
        const events: string[] = [];
        const item = {id: 'a'};
        const failure = Error('native');
        const board = {
          data: {},
          nodes: new Map(),
          view: {file: {}},
          readonly: false,
          history: {data: []},
          requestPushHistory: {run() {}},
          pushHistory() {},
          getData() {
            return {};
          },
          requestSave() {},
          clear() {
            calls.push('clear');
          },
          addNode(node: typeof item) {
            calls.push('add ' + node.id);
          },
          removeNode(node: typeof item) {
            calls.push('remove ' + node.id);
          },
          importData(input: typeof item | null, replace = true) {
            assert.equal(this, board);
            calls.push('import');
            if (!input) throw failure;
            if (replace) this.clear();
            this.addNode(input);
            return 42;
          },
        };
        const original = Object.getOwnPropertyDescriptors(board);
        const ink = () => {
          const store = new InkStore(board);
          store.subscribe(() => events.push('ink'));
          return () => store.destroy();
        };
        const imports = () =>
          onCanvasImport(board, () => events.push('import'));
        const stopFirst = inkFirst ? ink() : imports();
        const stopSecond = inkFirst ? imports() : ink();
        const stopInk = inkFirst ? stopFirst : stopSecond;
        const stopImport = inkFirst ? stopSecond : stopFirst;
        for (const action of actions) {
          switch (action) {
            case 'throw':
              assert.throws(
                () => board.importData(null),
                e => e === failure,
              );
              assert.deepEqual(calls, ['import']);
              break;
            case 'clear':
              board.clear();
              assert.deepEqual(calls, ['clear']);
              break;
            case 'remove':
              board.removeNode(item);
              assert.deepEqual(calls, ['remove a']);
              break;
            default:
              assert.equal(board.importData(item, action === 'undo'), 42);
              assert.deepEqual(
                calls,
                action === 'undo'
                  ? ['import', 'clear', 'add a']
                  : ['import', 'add a'],
              );
          }
          calls.length = 0;
          await Promise.resolve();
          assert.equal(
            events.filter(e => e === 'ink').length,
            action === 'throw' ? 0 : 1,
          );
          assert.ok(events.includes('import'));
          events.length = 0;
        }
        (stopInkFirst ? stopInk : stopImport)();
        if (gap) await Promise.resolve();
        board.importData(item, false);
        await Promise.resolve();
        assert.deepEqual(events, [stopInkFirst ? 'import' : 'ink']);
        board.clear();
        (stopInkFirst ? stopImport : stopInk)();
        events.length = 0;
        await Promise.resolve();
        assert.deepEqual(events, []);
        assert.deepEqual(Object.getOwnPropertyDescriptors(board), original);
      },
    ),
  ));

void test('subscribers mounted during an import cannot inherit that operation', () => {
  const received: string[] = [];
  let change = () => {};
  const board = {
    importData() {
      change();
      return 'native result';
    },
    clear() {},
    nodes: new Map(),
    data: {},
    view: {file: {}},
    readonly: false,
    history: {data: []},
    requestPushHistory: {run() {}},
    pushHistory() {},
    getData() {
      return {};
    },
    requestSave() {},
  };
  const descriptor = Object.getOwnPropertyDescriptor(board, 'importData');
  const store = new InkStore(board);
  const stop = onCanvasImport(board, () => received.push('removed'));
  let unsubscribe: () => void = () => {};
  change = () => {
    stop();
    unsubscribe = onCanvasImport(board, () => received.push('new'));
    change = () => {};
  };
  assert.equal(board.importData(), 'native result');
  assert.deepEqual(received, []);
  board.importData();
  assert.deepEqual(received, ['new']);
  unsubscribe();
  store.destroy();
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(board, 'importData'),
    descriptor,
  );
});

void test('initial previews share one read per card, then imports always read fresh data', t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  check(
    fc.property(
      fc.array(fc.integer({min: 0, max: 31}), {minLength: 1, maxLength: 25}),
      fc.integer({min: 0, max: 2}),
      fc.boolean(),
      (values, broken, replace) => {
        warnings.mock.resetCalls();
        const initial = new InitialCards();
        let reads = 0;
        function card(id: string, value: number) {
          return {
            id,
            value,
            getData() {
              reads++;
              return {value: this.value};
            },
          };
        }
        const nodes = new Map(
          values.map((n, i) => [String(i), card(String(i), n)]),
        );
        const board = {
          nodes,
          importData(data: unknown, replace: boolean) {
            return {data, replace};
          },
        };
        const seen = [[], [], []] as number[][];
        const stops = seen.map((out, i) =>
          watchImportedCards(
            board,
            (node, read) => {
              const data = read(node);
              if (i === broken) throw Error('renderer');
              out.push(data.value);
            },
            {initial},
          ),
        );
        const cancel = watchImportedCards(
          board,
          () => assert.fail('disposed'),
          {initial},
        );
        cancel();
        initial.flush();
        initial.flush();
        assert.equal(reads, values.length);
        assert.equal(warnings.mock.callCount(), values.length);
        const id = String(values.length - 1);
        if (replace) nodes.set(id, card(id, 42));
        else nodes.get(id)!.value = 42;
        board.importData({nodes: [{id}]}, false);
        assert.equal(reads, values.length + 3);
        seen.forEach((out, i) =>
          assert.deepEqual(out, i === broken ? [] : [...values, 42]),
        );
        stops.forEach(stop => stop());
      },
    ),
  );
});

void test('a replacement during mount or a failing getter cannot poison the next reader', t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  check(
    fc.property(fc.boolean(), fc.boolean(), (fail, replace) => {
      warnings.mock.resetCalls();
      const initial = new InitialCards();
      let calls = 0;
      const id = 'same';
      const nodes = new Map([
        [
          id,
          {
            id,
            getData() {
              if (++calls === 1 && fail) throw Error('temporary');
              return {value: 1};
            },
          },
        ],
      ]);
      const results: number[] = [];
      const a = watchImportedCards(
        {nodes},
        (node, read) => {
          try {
            results.push(read(node).value);
          } finally {
            if (replace) nodes.set(id, {id, getData: () => ({value: 2})});
          }
        },
        {initial},
      );
      const b = watchImportedCards(
        {nodes},
        (node, read) => results.push(read(node).value),
        {initial},
      );
      initial.flush();
      assert.deepEqual(results, [...(fail ? [] : [1]), replace ? 2 : 1]);
      assert.equal(warnings.mock.callCount(), Number(fail));
      b();
      a();
    }),
  );
});

void test('a late preview reads current cards immediately, even after an empty first pass', () =>
  check(
    fc.property(fc.array(fc.integer(), {maxLength: 24}), values => {
      const initial = new InitialCards();
      const nodes = new Map(
        values.map((value, index) => [
          String(index),
          {id: String(index), getData: () => value},
        ]),
      );
      initial.flush();
      const seen: number[] = [];
      const stop = watchImportedCards(
        {nodes},
        (card, read) => seen.push(read(card)),
        {initial},
      );
      assert.deepEqual(seen, values);
      initial.flush();
      assert.deepEqual(seen, values);
      stop();
    }),
  ));
