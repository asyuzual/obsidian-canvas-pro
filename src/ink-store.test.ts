import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {InkStore, supportsInkStore} from './ink-store';
import type {InkCanvas, InkStroke} from './ink-store';
import {check} from './property';
import type {TextAnchor} from './text-anchor';

type Data = Record<string, unknown>;
const id = fc.string({minLength: 1, maxLength: 20});
const mark = fc.record(
  {
    id,
    width: fc.integer({min: 1, max: 20}),
    points: fc.array(fc.tuple(fc.integer(), fc.integer()), {minLength: 1}),
  },
  {noNullPrototype: true},
);
const quote: TextAnchor = {
  quote: '关键词',
  prefix: '圈住',
  suffix: '之后',
  offset: 2,
  box: [10, 20, 54, 22],
  rows: 1,
};
const ink = (...strokes: unknown[]) => ({canvasLodInk: {version: 1, strokes}});

function pane(file: object = {}, data: Data = {}) {
  let saves = 0;
  let reads = 0;
  let writes = 0;
  let stopped = 0;
  let resume = () => {};
  const nodes = new Map<
    string,
    {isEditing?: boolean; getData(): Data; setData(data: Data): void}
  >();
  function card(id: string, fields: Data = {}) {
    let value: Data = {id, ...fields};
    const node = {
      isEditing: false,
      getData() {
        reads++;
        return value;
      },
      setData(next: Data) {
        writes++;
        value = next;
      },
    };
    nodes.set(id, node);
    return node;
  }
  const canvas: InkCanvas = {
    data,
    nodes,
    view: {file},
    readonly: false,
    history: {
      data: [],
      replace(snapshot) {
        this.data[Math.max(0, this.data.length - 1)] = snapshot;
      },
    },
    requestPushHistory: {run() {}},
    pushHistory(snapshot) {
      this.history.data.push(snapshot);
    },
    getData() {
      return {...this.data, nodes: [...nodes.values()].map(n => n.getData())};
    },
    requestSave() {
      saves++;
    },
    addNode({id}) {
      card(id);
    },
    removeNode({id}) {
      nodes.delete(id);
    },
    clear() {
      nodes.clear();
      this.data = {};
    },
    importData() {},
  };
  const store = new InkStore(canvas, (_, cb) => {
    resume = cb;
    return () => {
      stopped++;
    };
  });
  const batches: Array<ReadonlySet<string | undefined> | null> = [];
  store.subscribe(dirty => batches.push(dirty));
  return {
    canvas,
    store,
    card,
    batches,
    resume: () => resume(),
    counts: () => ({reads, writes, saves, stopped}),
    [Symbol.dispose]() {
      store.destroy();
    },
  };
}

void test('ordinary saves skip every card and changes read just their owner', () =>
  check(
    fc.asyncProperty(mark, fc.integer({min: 1, max: 10}), async (stroke, n) => {
      using p = pane();
      for (let i = 0; i < 5000; i++) p.card(String(i));
      p.canvas.history.data.push({});
      for (let i = 0; i < n; i++) p.canvas.requestSave();
      await Promise.resolve();
      assert.equal(p.counts().reads, 0);
      assert.deepEqual(p.batches, []);
      const nodeId = '4999';
      assert.ok(p.store.add({...stroke, nodeId}));
      await Promise.resolve();
      assert.deepEqual(p.batches, [new Set([nodeId])]);
      assert.deepEqual(p.store.strokesFor(nodeId), [{...stroke, nodeId}]);
      assert.equal(p.counts().reads, 2);
    }),
    12,
  ));

void test('partial imports union dirty owners, replacements dominate and teardown cancels pending work', () =>
  check(
    fc.asyncProperty(mark, fc.array(id), async (stroke, ids) => {
      using p = pane();
      const {canvas, store, batches} = p;
      const first = {id: stroke.id};
      canvas.addNode!(first);
      canvas.nodes.get(first.id)!.setData({...first, ...ink(stroke)});
      for (const id of ids) canvas.importData({nodes: [first, {id}]}, false);
      canvas.requestSave();
      await Promise.resolve();
      assert.deepEqual(batches, [new Set([first.id, ...ids])]);
      assert.deepEqual(store.strokesFor(first.id), [
        {...stroke, nodeId: first.id},
      ]);
      canvas.removeNode!(first);
      await Promise.resolve();
      assert.deepEqual(batches[1], new Set([first.id]));
      assert.deepEqual(store.strokesFor(first.id), []);
      const world: InkStroke[][] = [];
      store.subscribe(() => world.push(store.strokesFor(undefined)));
      for (const mode of ['replace', 'clear', 'destroy']) {
        canvas.addNode!(first);
        if (mode === 'replace') {
          canvas.importData({nodes: []}, true);
          canvas.data = ink(stroke);
        } else {
          if (mode === 'destroy') store.destroy();
          canvas.clear();
        }
        canvas.addNode!(first);
        await Promise.resolve();
      }
      assert.deepEqual(batches.slice(2), [null, null]);
      assert.deepEqual(world, [[stroke], []]);
    }),
  ));

void test('new schemas, invalid geometry, closed files and unwritable owners cause no mutation', () =>
  check(
    fc.property(
      mark,
      fc.integer({min: 2}),
      fc.constantFrom(0, -1, Infinity, NaN),
      (stroke, version, width) => {
        const data = {canvasLodInk: {version, strokes: [stroke]}};
        using p = pane({}, data);
        const {store, canvas} = p;
        assert.deepEqual(store.strokes(), []);
        assert.ok(
          !store.add({...stroke, id: 'x' + stroke.id}) && !store.remove(stroke),
        );
        assert.equal(canvas.data, data);
        const duplicate = ink(stroke, {...stroke, width: stroke.width + 1});
        canvas.data = duplicate;
        assert.equal(store.remove(stroke), false);
        assert.equal(canvas.data, duplicate);
        canvas.data = {};
        assert.ok(!store.add({...stroke, width}));
        assert.ok(!store.add({...stroke, points: [[NaN, 0]]}));
        const gap = structuredClone(stroke);
        Reflect.deleteProperty(gap.points[0], 1);
        assert.ok(!store.add(gap));
        Reflect.deleteProperty(gap.points, 0);
        assert.ok(!store.add(gap));
        const card = {...stroke, nodeId: 'card'};
        assert.ok(!store.add(card));
        canvas.readonly = true;
        assert.ok(!store.add(stroke));
        canvas.readonly = false;
        const file = canvas.view.file;
        canvas.view.file = null;
        assert.ok(!store.add(stroke));
        canvas.view.file = file;
        Reflect.deleteProperty(p.card('card', ink(stroke)), 'setData');
        assert.deepEqual(store.strokesFor('card'), [card]);
        assert.ok(!store.remove(card));
        assert.deepEqual(canvas.history.data, []);
        assert.deepEqual(canvas.data, {});
        assert.equal(p.counts().saves, 0);
        assert.ok(store.add(stroke));
        assert.equal(p.counts().saves, 1);
      },
    ),
  ));

void test('card round trips preserve text, anchors, custom fields, duplicates and pre-edit history', () =>
  check(
    fc.property(
      mark,
      fc.string(),
      fc.jsonValue().map(value => structuredClone(value)),
      fc.constantFrom(quote, null, undefined),
      (stroke, text, custom, textAnchor) => {
        const base = {text, custom, type: 'text'};
        const stored =
          textAnchor === undefined
            ? stroke
            : {
                ...stroke,
                textAnchor,
                ...(textAnchor === null ? {underlineChecked: true} : {}),
              };
        using p = pane({}, {color: 'red'});
        const note = p.card('a', base);
        const added = {...stored, nodeId: 'a'} as InkStroke;
        assert.ok(p.store.add(added));
        assert.deepEqual(p.store.strokes(), [added]);
        const withInk = {...base, ...ink(stored)};
        assert.deepEqual(note.getData(), {id: 'a', ...withInk});
        assert.ok(!p.store.add(added));
        if (textAnchor !== undefined)
          p.store.bindLegacy('a', new Map([[stroke.id, quote]]));
        assert.deepEqual(p.store.strokes(), [added]);
        assert.deepEqual(p.canvas.history.data, [
          {color: 'red', nodes: [{id: 'a', ...base}]},
        ]);
        assert.ok(p.store.remove(added));
        assert.deepEqual(note.getData(), {id: 'a', ...base});
        assert.equal(p.counts().saves, 2);
        using copy = pane();
        const first = copy.card('a', withInk);
        const second = copy.card('b', withInk);
        const before = structuredClone({
          nodes: [first.getData(), second.getData()],
        });
        assert.ok(copy.store.remove({...added, nodeId: 'b'}));
        assert.deepEqual(first.getData(), before.nodes[0]);
        assert.deepEqual(second.getData(), {id: 'b', ...base});
        assert.deepEqual(copy.store.strokes(), [added]);
        assert.deepEqual(copy.canvas.history.data, [before]);
      },
    ),
  ));

void test('board and card crossings round trip without rewriting older strokes', () =>
  check(
    fc.property(mark, old => {
      const crossing: InkStroke = {...old, id: '+' + old.id, crossing: true};
      const original = ink(old);
      using p = pane({}, original);
      const card = p.card('card', original);
      assert.ok(p.store.add(crossing));
      assert.ok(p.store.add({...crossing, nodeId: 'card', textAnchor: quote}));
      const saved = structuredClone(p.canvas.data);
      const savedCard = structuredClone(card.getData());
      assert.deepEqual(saved, ink(old, crossing));
      assert.deepEqual(savedCard, {
        id: 'card',
        ...ink(old, {...crossing, textAnchor: quote}),
      });
      using reopened = pane({}, saved);
      reopened.card('card', savedCard);
      assert.deepEqual(reopened.store.strokes(), [
        old,
        crossing,
        {...old, nodeId: 'card'},
        {...crossing, nodeId: 'card', textAnchor: quote},
      ]);
      assert.deepEqual(original, ink(old));
      assert.ok(!('crossing' in old));
    }),
  ));

void test('erasing board ink uses its container, even if its stored nodeId points to an identical card stroke', () =>
  check(
    fc.property(
      mark,
      id,
      fc.constantFrom(undefined, null, quote),
      (mark, nodeId, anchor) => {
        const stroke =
          anchor === undefined ? mark : {...mark, textAnchor: anchor};
        const stored = {...stroke, nodeId};
        const raw = ink(stored);
        using p = pane({}, raw);
        p.card(nodeId, ink(stroke));
        const board = p.store.strokesFor(undefined);
        assert.deepEqual(board, [stroke]);
        assert.ok(p.store.remove(board[0]));
        assert.deepEqual(p.store.strokes(), [stored]);
        assert.deepEqual(raw, ink({...stroke, nodeId}));
      },
    ),
  ));

void test('neither local nor mirrored erasures can remove a different version sharing the same ID', () =>
  check(
    fc.property(mark, id, (stroke, nodeId) => {
      for (const changed of [
        {...stroke, width: stroke.width + 1},
        {...stroke, points: [...stroke.points, [0, 1]]},
        {...stroke, crossing: true},
        {...stroke, textAnchor: quote},
      ]) {
        const file = {};
        using origin = pane(file);
        using peer = pane(file);
        origin.card(nodeId, ink(stroke));
        const node = peer.card(nodeId, ink(changed));
        const old = {...stroke, nodeId};
        assert.ok(!peer.store.remove(old));
        assert.ok(origin.store.remove(old));
        assert.deepEqual(node.getData(), {id: nodeId, ...ink(changed)});
        assert.equal(peer.counts().writes, 0);
        assert.equal(peer.counts().saves, 0);
        assert.deepEqual(peer.canvas.history.data, []);
      }
    }),
  ));

void test('one migration upgrades only surviving legacy strokes on both sides of the undo cursor', () =>
  check(
    fc.property(
      mark,
      fc.uniqueArray(id, {minLength: 2, maxLength: 12}),
      fc.string(),
      (stroke, ids, custom) => {
        const file = {};
        using p = pane(file);
        using peer = pane(file);
        const raw = [
          {...stroke, id: 'old', custom},
          {...stroke, id: 'line', textAnchor: null},
          {...stroke, id: 'free', textAnchor: null},
          {...stroke, id: 'checked', textAnchor: null, underlineChecked: true},
          {...stroke, id: 'future', textAnchor: {version: 2}},
        ];
        const expected = [
          {...raw[0], textAnchor: quote},
          {...raw[1], textAnchor: quote},
          {...raw[2], underlineChecked: true},
          ...raw.slice(3),
        ];
        const fields = (strokes: unknown[]) => ({
          canvasLodInk: {version: 1, strokes, custom},
        });
        const snapshot = (text: string, strokes: unknown[]) => ({
          nodes: ids.map(id => ({id, text, ...fields(strokes)})),
        });
        const matches = new Map(
          raw.map(s => [s.id, s.id === 'free' ? null : quote]),
        );
        const updates = new Map(ids.map(id => [id, matches]));
        for (const id of ids) {
          p.card(id, {text: 'now', ...fields(raw)});
          peer.card(id, {text: 'pending', ...fields(raw)}).isEditing = true;
        }
        const absent = {nodes: ids.map(id => ({id}))};
        const old = snapshot('old', raw);
        p.canvas.history.data = [
          'before',
          absent,
          old,
          p.canvas.getData(),
          snapshot('redo', raw),
        ];
        p.canvas.history.replace = s => {
          p.canvas.history.data[3] = s;
        };
        p.store.bindLegacyBatch(updates);
        for (const n of peer.canvas.nodes.values()) n.isEditing = false;
        p.canvas.readonly = true;
        p.store.bindLegacyBatch(updates);
        assert.equal(p.counts().saves, 0);
        p.canvas.readonly = false;
        p.store.bindLegacyBatch(updates);
        p.store.bindLegacyBatch(updates);
        assert.equal(p.counts().saves, 1);
        assert.equal(peer.counts().saves, 0);
        assert.deepEqual(p.canvas.history.data, [
          'before',
          absent,
          snapshot('old', expected),
          snapshot('now', expected),
          snapshot('redo', expected),
        ]);
        assert.deepEqual(old, snapshot('old', raw));
        assert.deepEqual(peer.canvas.getData(), snapshot('pending', expected));
        assert.deepEqual(
          p.store.strokesFor(ids[0]).map(s => s.textAnchor),
          [quote, quote, null, null, null],
        );
      },
    ),
  ));

void test('only matching panes see ink, preserving unrelated edits even across a broken peer', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  return check(
    fc.asyncProperty(mark, id, fc.string(), async (stroke, nodeId, custom) => {
      const file = {};
      using origin = pane(file);
      using broken = pane(file);
      using peer = pane(file, {custom});
      using other = pane();
      for (const p of [origin, broken, peer]) p.card(nodeId);
      const card = {...stroke, nodeId};
      const start = warn.mock.callCount();
      broken.canvas.nodes.get(nodeId)!.setData = () => {
        throw Error('closed editor');
      };
      assert.ok(origin.store.add(card));
      await Promise.resolve();
      assert.deepEqual(peer.store.strokesFor(nodeId), [card]);
      assert.ok(peer.store.add(stroke));
      await Promise.resolve();
      assert.deepEqual(origin.store.strokesFor(undefined), [stroke]);
      for (const p of [origin, peer])
        assert.deepEqual(p.batches, [new Set([nodeId]), new Set([undefined])]);
      assert.ok(origin.store.remove(stroke));
      assert.deepEqual(peer.store.strokesFor(undefined), []);
      assert.equal(peer.canvas.data.custom, custom);
      for (const p of [origin, peer, broken]) p.card(nodeId, ink(stroke));
      broken.canvas.nodes.get(nodeId)!.setData = () => {
        throw Error('closed editor');
      };
      origin.store.bindLegacy(nodeId, new Map([[stroke.id, quote]]));
      assert.deepEqual(peer.store.strokesFor(nodeId), [
        {...card, textAnchor: quote},
      ]);
      Object.defineProperty(broken.canvas.view, 'file', {
        get() {
          throw Error('detached');
        },
      });
      assert.ok(!origin.store.remove(card)); // Predates the text binding.
      assert.ok(origin.store.remove({...card, textAnchor: quote}));
      await Promise.resolve();
      assert.deepEqual(peer.store.strokes(), []);
      assert.equal(warn.mock.callCount() - start, 3);
      assert.equal(origin.counts().saves, 4);
      assert.equal(peer.counts().saves, 1);
      assert.deepEqual(other.batches, []);
      assert.deepEqual(other.store.strokes(), []);
      assert.equal(other.counts().saves, 0);
    }),
  );
});

void test('a passive pane serializes once across 100 strokes and keeps independent undo steps', async t => {
  const file = {};
  using source = pane(file);
  using peer = pane(file, {custom: 'own', edges: [{id: 'e'}]});
  for (let i = 0; i < 5000; i++) {
    source.card(String(i));
    peer.card(String(i), {text: String(i)});
  }
  // Native saves capture an entire snapshot before pushing history.
  source.canvas.requestSave = function () {
    this.data = this.getData();
    this.pushHistory(this.data);
  };
  for (const p of [source, peer]) p.canvas.pushHistory(p.canvas.getData());
  const active = t.mock.method(source.canvas, 'getData');
  const passive = t.mock.method(peer.canvas, 'getData');
  const before = peer.counts().reads;
  const nodeId = '4999';
  for (let i = 0; i < 100; i++) {
    assert.ok(
      source.store.add({id: String(i), nodeId, points: [[1, i]], width: 1}),
    );
    await Promise.resolve();
  }
  assert.equal(active.mock.callCount(), 100);
  assert.equal(passive.mock.callCount(), 1);
  assert.equal(peer.counts().saves, 0);
  assert.ok(peer.counts().reads - before <= 5200);
  for (const p of [source, peer]) {
    assert.equal(p.canvas.history.data.length, 101);
    for (const [i, snapshot] of p.canvas.history.data.entries()) {
      const {nodes} = snapshot as {
        nodes: Array<{canvasLodInk?: {strokes: unknown[]}}>;
      };
      assert.equal(nodes[4999].canvasLodInk?.strokes.length ?? 0, i);
    }
  }
  assert.equal(peer.canvas.data.custom, 'own');
  assert.deepEqual(peer.canvas.data.edges, [{id: 'e'}]);
  assert.deepEqual(peer.canvas.data, peer.canvas.getData());
});

void test('mirroring uses the latest board and card after saves, local edits, replacement and undo', () => {
  const file = {};
  using source = pane(file);
  using peer = pane(file);
  const {canvas} = peer;
  for (const p of [source, peer]) {
    p.card('a');
    p.card('b');
    p.card('c');
  }
  const mark: InkStroke = {id: 'i', points: [[1, 2]], width: 2};
  let i = 0;
  function mirror(nodeId?: string) {
    assert.ok(source.store.add({...mark, id: String(i++), nodeId}));
    assert.deepEqual(canvas.data, canvas.getData());
    assert.equal(canvas.history.data.at(-1), canvas.data);
  }
  mirror('a');
  mirror('b');
  mirror();
  assert.ok(source.store.remove({...mark, id: '0', nodeId: 'a'}));
  assert.deepEqual(canvas.data, canvas.getData());
  // A local input may arrive before the native save replaces canvas.data.
  peer.store.invalidatePeerSnapshot();
  canvas.nodes.get('c')!.setData({id: 'c', text: 'typing'});
  mirror('a');
  canvas.nodes.get('c')!.setData({id: 'c', text: 'native save'});
  canvas.data = {...canvas.getData(), edges: [{id: 'native'}]};
  mirror('a');
  canvas.nodes.get('c')!.setData({id: 'c', text: 'local edit'});
  assert.ok(peer.store.add({...mark, nodeId: 'b'}));
  mirror('a');
  for (const replace of [true, false]) {
    const other = {id: 'c', text: replace ? 'undo' : 'import'};
    canvas.importData({nodes: [other]}, replace);
    canvas.nodes.get('c')!.setData(other);
    mirror('a');
  }
  canvas.removeNode!({id: 'c'});
  canvas.addNode!({id: 'd'});
  mirror();
  const nextFile = {};
  source.canvas.view.file = canvas.view.file = nextFile;
  canvas.nodes.get('d')!.setData({id: 'd', text: 'new file'});
  mirror('a');
  canvas.clear();
  canvas.addNode!({id: 'x'});
  mirror();
  assert.equal(peer.counts().saves, 1);
});

void test('deferred ink survives source close or reload but respects undo, target replacement and file changes', () =>
  check(
    fc.asyncProperty(
      mark,
      fc.string(),
      fc.uniqueArray(id, {minLength: 1}),
      fc.constantFrom(
        'resume',
        'source undo',
        'undo',
        'source close',
        'source reload',
        'close',
        'replace',
        'delete',
        'switch',
        'source switch',
        'clear',
      ),
      async (stroke, text, ids, action) => {
        const file = {};
        using source = pane(file);
        using peer = pane(file);
        const nodeId = 'card';
        const initial = {text: 'old', ...ink({...stroke, id: '-'})};
        source.card(nodeId, initial);
        const node = peer.card(nodeId, initial);
        node.isEditing = true;
        const temp = {...stroke, nodeId, id: 'temp'};
        const keep = ids.map(id => ({...stroke, nodeId, id: '+' + id}));
        assert.ok(source.store.add(temp) && source.store.remove(temp));
        assert.ok(source.store.remove({...temp, id: '-'}));
        for (const mark of keep) assert.ok(source.store.add(mark));
        await Promise.resolve();
        assert.equal(peer.counts().writes, 0);
        node.setData({...initial, text, custom: 42});
        node.isEditing = false;
        peer.canvas.readonly = true;
        peer.resume();
        assert.equal(peer.counts().writes, 1);
        peer.canvas.readonly = false;
        if (action === 'undo') peer.canvas.importData({}, true);
        if (action === 'source undo')
          source.canvas.importData({nodes: [{id: nodeId, ...initial}]}, true);
        if (action === 'source reload')
          source.canvas.importData(
            structuredClone(source.canvas.getData()),
            true,
          );
        if (action === 'close') peer.store.destroy();
        if (action === 'source close') source.store.destroy();
        if (action === 'replace') peer.canvas.addNode!({id: nodeId});
        if (action === 'delete') peer.canvas.removeNode!({id: nodeId});
        if (action === 'switch') peer.canvas.view.file = {};
        if (action === 'source switch') source.canvas.view.file = {};
        if (action === 'clear') peer.canvas.clear();
        peer.resume();
        peer.resume();
        assert.equal(peer.counts().stopped, 1);
        assert.equal(source.counts().saves, keep.length + 3);
        assert.equal(peer.counts().saves, 0);
        assert.equal(node.getData().text, text);
        assert.equal(node.getData().custom, 42);
        if (
          action === 'resume' ||
          action === 'source close' ||
          action === 'source reload'
        ) {
          assert.equal(peer.counts().writes, 2);
          assert.deepEqual(peer.store.strokesFor(nodeId), keep);
        } else {
          assert.equal(peer.counts().writes, 1);
          assert.equal(peer.canvas.history.data.length, 0);
        }
      },
    ),
  ));

void test('a locked pane retains saved deltas after source teardown, including board ink', () =>
  check(
    fc.property(mark, id, (stroke, cardId) => {
      for (const nodeId of [undefined, cardId]) {
        const file = {};
        const added = nodeId ? {...stroke, nodeId} : stroke;
        using source = pane(file);
        using peer = pane(file);
        source.card(cardId);
        const node = peer.card(cardId);
        peer.canvas.readonly = true;
        assert.ok(source.store.add(added));
        source.canvas.clear();
        source.store.destroy();
        peer.canvas.readonly = false;
        peer.resume();
        node.setData({...node.getData(), text: 'newest'});
        const saved = peer.canvas.getData();
        assert.equal(node.getData().text, 'newest');
        assert.deepEqual(peer.store.strokesFor(nodeId), [added]);
        assert.deepEqual(
          (nodeId ? node.getData() : saved).canvasLodInk,
          ink(stroke).canvasLodInk,
        );
        assert.equal(peer.counts().saves, 0);
      }
    }),
  ));

void test('a source reload rechecks just the waiting strokes, including partial undo and redo', () =>
  check(
    fc.property(
      mark,
      id,
      fc.constantFrom(
        'undo',
        'redo',
        'changed',
        'missing',
        'duplicate',
        'unrelated',
      ),
      (first, nodeId, action) => {
        const file = {};
        using source = pane(file);
        using peer = pane(file);
        source.card(nodeId);
        const target = peer.card(nodeId);
        target.isEditing = true;
        const second: InkStroke = {
          ...first,
          id: '+' + first.id,
          textAnchor: quote,
        };
        assert.ok(source.store.add({...first, nodeId}));
        assert.ok(source.store.add({...second, nodeId}));
        const snapshot = (...marks: InkStroke[]) =>
          structuredClone({nodes: [{id: nodeId, ...ink(...marks)}]});
        const reads = source.counts().reads;
        if (action === 'undo' || action === 'redo')
          source.canvas.importData(snapshot(first), true);
        if (action === 'redo')
          source.canvas.importData(snapshot(first, second), true);
        if (action === 'missing') source.canvas.importData({nodes: []}, true);
        if (action === 'changed')
          source.canvas.importData(
            snapshot(first, {...second, points: [...first.points, [1, 3]]}),
            false,
          );
        if (action === 'duplicate')
          source.canvas.importData(snapshot(first, second, second), true);
        if (action === 'unrelated')
          source.canvas.importData({nodes: [{id: '-' + nodeId}]}, false);
        assert.equal(source.counts().reads, reads);
        source.store.destroy();
        target.setData({id: nodeId, text: 'latest', custom: true});
        target.isEditing = false;
        peer.resume();
        const expected =
          action === 'missing'
            ? []
            : action === 'redo' || action === 'unrelated'
              ? [first, second]
              : [first];
        assert.deepEqual(
          peer.store.strokesFor(nodeId),
          expected.map(s => ({...s, nodeId})),
        );
        assert.equal(target.getData().text, 'latest');
        assert.equal(target.getData().custom, true);
      },
    ),
  ));

void test('undoing an erasure restores the earlier addition still queued in a locked pane', () =>
  check(
    fc.property(mark, fc.boolean(), (stroke, redo) => {
      const file = {};
      using source = pane(file);
      using peer = pane(file);
      peer.canvas.readonly = true;
      assert.ok(source.store.add(stroke));
      assert.ok(source.store.remove(stroke));
      source.canvas.importData({...ink(stroke), nodes: []}, true);
      if (redo) source.canvas.importData({nodes: []}, true);
      source.store.destroy();
      peer.canvas.readonly = false;
      peer.resume();
      assert.deepEqual(peer.store.strokesFor(undefined), redo ? [] : [stroke]);
    }),
  ));

void test('queued erasing cannot delete another stroke with the same ID or redo a reverted erasure', () =>
  check(
    fc.property(
      mark,
      id,
      fc.constantFrom(
        'source undo',
        'target updated',
        'target crossing',
        'source reload',
      ),
      (stroke, nodeId, change) => {
        const file = {};
        using source = pane(file);
        using peer = pane(file);
        const updated: InkStroke =
          change === 'target crossing'
            ? {...stroke, crossing: true}
            : {...stroke, width: stroke.width + 1};
        source.card(nodeId, ink(stroke));
        const target = peer.card(nodeId, ink(stroke));
        target.isEditing = true;
        assert.ok(source.store.remove({...stroke, nodeId}));
        if (change === 'source undo')
          source.canvas.importData(
            {nodes: [{id: nodeId, ...ink(stroke)}]},
            true,
          );
        if (change === 'source reload')
          source.canvas.importData({nodes: [{id: nodeId}]}, true);
        if (change === 'target updated' || change === 'target crossing')
          target.setData({id: nodeId, text: 'new', ...ink(updated)});
        source.store.destroy();
        target.isEditing = false;
        peer.resume();
        assert.deepEqual(
          peer.store.strokesFor(nodeId),
          change === 'source reload'
            ? []
            : [{...(change === 'source undo' ? stroke : updated), nodeId}],
        );
      },
    ),
  ));

void test('mandatory hooks roll back, optional hooks can be absent, unload preserves newer or inherited methods', () =>
  check(
    fc.asyncProperty(
      mark,
      fc.constantFrom('importData', 'clear'),
      async (stroke, key) => {
        using p = pane();
        const c = p.canvas;
        p.store.destroy();
        delete c.addNode;
        delete c.removeNode;
        delete c.history.replace;
        assert.ok(supportsInkStore(c));
        const inherited = Object.create(c) as InkCanvas;
        const store = new InkStore(inherited);
        const dirty: unknown[] = [];
        store.subscribe(change => dirty.push(change));
        assert.ok(store.add(stroke));
        inherited.importData({nodes: [{id: stroke.id}]}, false);
        await Promise.resolve();
        assert.deepEqual(dirty, [new Set([undefined, stroke.id])]);
        const external = () => {};
        inherited[key] = external;
        store.destroy();
        store.destroy();
        assert.ok(inherited[key] === external);
        assert.equal(
          Object.prototype.hasOwnProperty.call(
            inherited,
            key === 'clear' ? 'importData' : 'clear',
          ),
          false,
        );
        Object.defineProperty(c, key, {configurable: false});
        const before = Object.getOwnPropertyDescriptors(c);
        assert.ok(!supportsInkStore(c));
        assert.throws(() => new InkStore(c), /cannot watch/);
        assert.deepEqual(Object.getOwnPropertyDescriptors(c), before);
        assert.equal(p.counts().saves, 1);
      },
    ),
  ));

void test('locked peers apply migration before erasure only to the original stroke version', () =>
  check(
    fc.property(
      mark,
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom(
        'same',
        'width',
        'path',
        'boundary',
        'anchor',
        'duplicate',
      ),
      (stroke, erase, locked, kind) => {
        const file = {};
        using source = pane(file);
        using peer = pane(file);
        source.card('x', ink(stroke));
        const other =
          kind === 'width'
            ? {...stroke, width: stroke.width + 1}
            : kind === 'path'
              ? {...stroke, points: [...stroke.points, [0, 1]]}
              : kind === 'boundary'
                ? {...stroke, crossing: true}
                : kind === 'anchor'
                  ? {...stroke, textAnchor: {...quote, quote: 'other'}}
                  : structuredClone(stroke);
        const fields = kind === 'duplicate' ? ink(other, other) : ink(other);
        const target = peer.card('x', fields);
        const original = structuredClone(target.getData());
        peer.canvas.readonly = locked;
        const early = {
          nodes: [{id: 'x', ...ink({...stroke, width: stroke.width + 1})}],
        };
        peer.canvas.history.data = [early, peer.canvas.getData()];
        source.store.bindLegacy('x', new Map([[stroke.id, quote]]));
        if (erase)
          assert.ok(source.store.remove(source.store.strokesFor('x')[0]));
        if (locked) assert.deepEqual(target.getData(), original);
        peer.canvas.readonly = false;
        peer.resume();
        assert.equal(peer.counts().saves, 0);
        assert.equal(peer.canvas.history.data[0], early);
        if (kind === 'same')
          assert.deepEqual(
            peer.store.strokesFor('x'),
            erase ? [] : [{...stroke, nodeId: 'x', textAnchor: quote}],
          );
        else assert.deepEqual(target.getData(), original);
      },
    ),
  ));

void test('a delayed legacy migration never writes into a replacement card or another file', () =>
  check(
    fc.property(mark, id, fc.boolean(), (stroke, nodeId, replace) => {
      const file = {};
      using source = pane(file);
      using peer = pane(file);
      source.card(nodeId, ink(stroke));
      peer.card(nodeId, ink(stroke));
      peer.canvas.readonly = true;
      source.store.bindLegacy(nodeId, new Map([[stroke.id, quote]]));
      if (replace) peer.card(nodeId, ink(stroke));
      else peer.canvas.view.file = {};
      peer.canvas.readonly = false;
      peer.resume();
      assert.equal(peer.counts().writes, 0);
      assert.deepEqual(peer.store.strokesFor(nodeId), [{...stroke, nodeId}]);
    }),
  ));

void test('a history flush cannot overwrite newer card text or move ink to another owner', () =>
  check(
    fc.property(
      mark,
      fc.string(),
      fc.constantFrom('edit', 'replace', 'file', 'lock'),
      fc.constantFrom('add', 'erase', 'anchor'),
      (stroke, text, change, action) => {
        using p = pane();
        const initial = action === 'add' ? {} : ink(stroke);
        const node = p.card('a', {...initial, text: 'old'});
        const current = {id: 'a', ...initial, text, revision: 2};
        let flushed = false;
        p.canvas.requestPushHistory.run = () => {
          if (flushed) return;
          flushed = true;
          node.setData(current);
          if (change === 'replace') p.card('a', {text: 'replacement'});
          if (change === 'lock') p.canvas.readonly = true;
          if (change === 'file') p.canvas.view.file = {};
        };
        const item = {...stroke, nodeId: 'a'};
        if (action === 'anchor')
          p.store.bindLegacy('a', new Map([[stroke.id, quote]]));
        else if (action === 'add') p.store.add(item);
        else p.store.remove(item);
        assert.ok(flushed);
        if (change !== 'edit') {
          assert.deepEqual(node.getData(), current);
          assert.equal(p.counts().saves, 0);
          if (change === 'replace')
            assert.deepEqual(p.canvas.nodes.get('a')?.getData(), {
              id: 'a',
              text: 'replacement',
            });
          return;
        }
        assert.equal(node.getData().text, text);
        assert.equal(node.getData().revision, 2);
        assert.equal(p.counts().saves, 1);
        assert.deepEqual(
          p.store.strokesFor('a'),
          action === 'add'
            ? [item]
            : action === 'erase'
              ? []
              : [{...item, textAnchor: quote}],
        );
      },
    ),
  ));

void test('pen style round-trips on both boards and cards without recoloring legacy ink', () =>
  check(
    fc.property(
      mark,
      fc.boolean(),
      fc.constantFrom('auto', '1', '4', '6', '#86adf2'),
      (stroke, card, color) => {
        using p = pane();
        const owner = card ? 'a' : undefined;
        const item = card
          ? {...stroke, nodeId: 'a', color}
          : {...stroke, color};
        if (card) p.card('a');
        assert.ok(p.store.add(item));
        assert.deepEqual(p.store.strokesFor(owner), [item]);
        const data = structuredClone(
          card ? p.canvas.nodes.get('a')!.getData() : p.canvas.data,
        );
        using restored = pane({}, card ? {} : data);
        if (card) restored.card('a', data);
        assert.deepEqual(restored.store.strokesFor(owner), [item]);
        assert.ok(restored.store.remove(item));
        assert.deepEqual(restored.store.strokesFor(owner), []);
        assert.ok(restored.store.add(stroke));
        assert.deepEqual(restored.store.strokesFor(undefined), [stroke]);
      },
    ),
  ));
void test('ink never accepts arbitrary CSS as a saved color', () =>
  check(
    fc.property(mark, fc.string(), (stroke, suffix) => {
      using p = pane();
      const invalid = {...stroke, color: 'url(' + suffix + ')'};
      assert.ok(!p.store.add(invalid));
      assert.deepEqual(p.store.strokes(), []);
    }),
  ));
