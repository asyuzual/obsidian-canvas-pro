import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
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
          replace => {
            if (!replace) return;
            reconciles++;
            for (const id of watched) if (!nodes.has(id)) watched.delete(id);
          },
          id => watched.delete(id),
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
