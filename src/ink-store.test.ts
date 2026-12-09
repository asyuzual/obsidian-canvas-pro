import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {InkStore, supportsInkStore} from './ink-store';
import type {InkCanvas, InkStroke} from './ink-store';
import type {TextAnchor} from './text-anchor';

const stroke: InkStroke = {id: 'a', width: 2, points: [[10, 20]]};
const textAnchor: TextAnchor = {
  quote: '关键词',
  prefix: '圈住',
  suffix: '之后',
  offset: 2,
  box: [10, 20, 54, 22],
  rows: 1,
};
type Data = Record<string, unknown>;

function fixture(t: TestContext, data: Data = {}, file: object = {}) {
  let saves = 0;
  const nodes = new Map<
    string,
    {isEditing?: boolean; getData(): Data; setData(data: Data): void}
  >();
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
      let card: Data = {id};
      nodes.set(id, {
        getData: () => card,
        setData(value) {
          card = value;
        },
      });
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
  const store = new InkStore(canvas);
  t.after(() => store.destroy());
  return {canvas, nodes, store, saves: () => saves};
}

function changes(store: InkStore) {
  const batches: Array<ReadonlySet<string | undefined> | null> = [];
  store.subscribe(dirty => batches.push(dirty && new Set(dirty)));
  return batches;
}

void test('ordinary saves skip all 5,000 cards and a stroke reads only its owner', async t => {
  const {canvas, store, nodes} = fixture(t);
  const reads = new Set<string>();
  for (let i = 0; i < 5000; i++) {
    const id = String(i);
    let data: Data = {id};
    nodes.set(id, {
      getData() {
        reads.add(id);
        return data;
      },
      setData(value) {
        data = value;
      },
    });
  }
  // An existing history entry avoids the host's initial board snapshot.
  canvas.history.data.push({});
  const batches = changes(store);
  for (let i = 0; i < 3; i++) {
    canvas.requestSave();
    await Promise.resolve();
  }
  assert.equal(batches.length, 0);
  assert.equal(reads.size, 0);
  const mark = {...stroke, nodeId: '4999'};
  assert.ok(store.add(mark));
  await Promise.resolve();
  assert.deepEqual(batches, [new Set(['4999'])]);
  assert.deepEqual(store.strokesFor('4999'), [mark]);
  assert.deepEqual(reads, new Set(['4999']));
});

void test('coalesces imported owners and clears deleted card ink', async t => {
  const {canvas, store, nodes} = fixture(t);
  const batches = changes(store);
  canvas.addNode!({id: 'a'});
  nodes
    .get('a')!
    .setData({id: 'a', canvasLodInk: {version: 1, strokes: [stroke]}});
  canvas.importData({nodes: [{id: 'a'}, {id: 'b'}]}, false);
  canvas.importData({nodes: [{id: 'b'}, {id: 'c'}]}, false);
  canvas.requestSave();
  await Promise.resolve();
  assert.deepEqual(batches, [new Set(['a', 'b', 'c'])]);
  assert.deepEqual(store.strokesFor('a'), [{...stroke, nodeId: 'a'}]);
  canvas.removeNode!({id: 'a'});
  await Promise.resolve();
  assert.deepEqual(batches[1], new Set(['a']));
  assert.deepEqual(store.strokesFor('a'), []);
});

void test('full imports and clear override pending and later partial changes', async t => {
  const {canvas, store} = fixture(t);
  const batches = changes(store);
  const world: InkStroke[][] = [];
  store.subscribe(() => world.push(store.strokesFor(undefined)));
  canvas.addNode!({id: 'old'});
  canvas.importData({nodes: []}, true);
  // Canvas assigns top-level data after importData returns during undo.
  canvas.data = {canvasLodInk: {version: 1, strokes: [stroke]}};
  canvas.addNode!({id: 'new'});
  await Promise.resolve();
  canvas.removeNode!({id: 'new'});
  canvas.clear();
  canvas.addNode!({id: 'next'});
  await Promise.resolve();
  assert.deepEqual(batches, [null, null]);
  assert.deepEqual(world, [[stroke], []]);
});

void test('notifies only matching panes of world and card ink changes', async t => {
  const file = {};
  const a = fixture(t, {}, file);
  const b = fixture(t, {}, file);
  const other = changes(fixture(t).store);
  for (const pane of [a, b]) pane.canvas.addNode!({id: 'note'});
  await Promise.resolve();
  const first = changes(a.store);
  const second = changes(b.store);
  const mark = {...stroke, nodeId: 'note'};
  assert.ok(a.store.add(mark));
  await Promise.resolve();
  assert.deepEqual(b.store.strokesFor('note'), [mark]);
  assert.ok(b.store.add(stroke));
  await Promise.resolve();
  assert.deepEqual(a.store.strokesFor(undefined), [stroke]);
  for (const batches of [first, second])
    assert.deepEqual(batches, [new Set(['note']), new Set([undefined])]);
  assert.deepEqual(other, []);
});

void test('destroy cancels pending work and stops watching the board', async t => {
  const {canvas, store} = fixture(t);
  const batches = changes(store);
  canvas.importData({nodes: [{id: 'pending'}]}, false);
  store.destroy();
  canvas.clear();
  await Promise.resolve();
  assert.deepEqual(batches, []);
});

void test('preserves a newer ink schema without requesting a save', t => {
  const data = {canvasLodInk: {version: 2, strokes: [stroke]}};
  const {store, canvas, saves} = fixture(t, data);
  assert.deepEqual(store.strokes(), []);
  assert.equal(store.add({...stroke, id: 'b'}), false);
  assert.equal(store.remove(stroke), false);
  assert.equal(canvas.data, data);
  assert.equal(saves(), 0);
});

void test('stores a new text anchor on its card and drops that reference with the stroke', t => {
  const {store, nodes} = fixture(t);
  let data: Data = {text: '圈住关键词之后', id: 'card'};
  nodes.set('card', {
    getData: () => data,
    setData: value => {
      data = value;
    },
  });
  const mark = {...stroke, nodeId: 'card', textAnchor};
  assert.equal(store.add(mark), true);
  assert.deepEqual(store.strokes(), [mark]);
  assert.deepEqual(data.canvasLodInk, {
    version: 1,
    strokes: [{...stroke, textAnchor}],
  });
  assert.equal(store.remove(mark), true);
  assert.deepEqual(data, {text: '圈住关键词之后', id: 'card'});
});

void test('binds legacy rings and underlines once, and preserves reviewed or unknown ink', t => {
  const file = {};
  const a = fixture(t, {}, file);
  const b = fixture(t, {}, file);
  const shapes = [
    {...stroke, id: 'old', custom: 'keep'},
    {...stroke, id: 'line', textAnchor: null},
    {...stroke, id: 'divider', textAnchor: null},
    {...stroke, id: 'free', textAnchor: null, underlineChecked: true},
    {...stroke, id: 'future', textAnchor: {version: 'other'}},
  ];
  function note() {
    let data: Data = {
      id: 'card',
      type: 'text',
      text: '圈住关键词之后',
      canvasLodInk: {version: 1, strokes: shapes, extra: 'keep'},
    };
    return {
      isEditing: false,
      getData: () => data,
      setData: (value: Data) => {
        data = value;
      },
    };
  }
  const first = note(),
    second = note();
  a.nodes.set('card', first);
  b.nodes.set('card', second);
  a.canvas.history.data.push('before', a.canvas.getData());
  const matches = new Map(
    shapes.map(s => [s.id, s.id === 'divider' ? null : textAnchor]),
  );
  second.isEditing = true;
  a.store.bindLegacy('card', matches);
  assert.equal(a.saves(), 0);
  second.isEditing = false;
  a.store.bindLegacy('card', matches);
  a.store.bindLegacy('card', matches);
  const expected = {
    version: 1,
    strokes: [
      {...shapes[0], textAnchor},
      {...shapes[1], textAnchor},
      {...shapes[2], underlineChecked: true},
      ...shapes.slice(3),
    ],
    extra: 'keep',
  };
  assert.deepEqual(first.getData().canvasLodInk, expected);
  assert.deepEqual(second.getData().canvasLodInk, expected);
  assert.equal(a.saves(), 1);
  assert.equal(b.saves(), 0);
  assert.deepEqual(a.canvas.history.data, ['before', a.canvas.getData()]);
  assert.deepEqual(
    a.store.strokes().map(s => s.textAnchor),
    [textAnchor, textAnchor, null, null, null],
  );
});

void test('a new free card stroke stays geometric across later legacy checks', t => {
  const {store, nodes, saves} = fixture(t);
  let data: Data = {id: 'card', text: '原文'};
  nodes.set('card', {
    getData: () => data,
    setData: next => {
      data = next;
    },
  });
  store.add({...stroke, nodeId: 'card', textAnchor: null});
  store.bindLegacy('card', new Map([[stroke.id, textAnchor]]));
  assert.equal(saves(), 1);
  assert.deepEqual(store.strokes()[0], {
    ...stroke,
    nodeId: 'card',
    textAnchor: null,
    underlineChecked: true,
  });
});

void test('keeps an upgraded ring on both sides of the current undo cursor', t => {
  const {canvas, nodes, store, saves} = fixture(t);
  const note = (text: string, ink: object) => ({id: 'note', text, ...ink});
  const drawn = {canvasLodInk: {version: 1, strokes: [stroke]}};
  const bound = {
    canvasLodInk: {version: 1, strokes: [{...stroke, textAnchor}]},
  };
  let data: Data = note('now', drawn);
  nodes.set('note', {
    getData: () => data,
    setData: value => {
      data = value;
    },
  });
  const board = (node: Data) => ({nodes: [node]});
  const noInk = board(note('without ring', {}));
  canvas.history.data = [
    noInk,
    board(note('old', drawn)),
    board(data),
    board(note('redo', drawn)),
  ];
  canvas.history.replace = snapshot => {
    canvas.history.data[2] = snapshot;
  };
  const matches = new Map([[stroke.id, textAnchor]]);
  canvas.readonly = true;
  store.bindLegacy('note', matches);
  assert.equal(saves(), 0);
  canvas.readonly = false;
  store.bindLegacy('note', matches);
  assert.deepEqual(canvas.history.data, [
    noInk,
    board(note('old', bound)),
    board(note('now', bound)),
    board(note('redo', bound)),
  ]);
});

void test('card ink round trips without dropping markdown, other fields, or the pre-stroke undo snapshot', t => {
  const {store, nodes, canvas, saves} = fixture(t, {color: 'red'});
  const note = {id: 'note', type: 'text', text: '## Original', custom: 3};
  let card: Data = note;
  nodes.set(note.id, {
    getData: () => card,
    setData(data) {
      card = data;
    },
  });
  const mark = {...stroke, nodeId: note.id};
  assert.equal(store.add(mark), true);
  assert.deepEqual(store.strokes(), [mark]);
  assert.deepEqual(card, {
    ...note,
    canvasLodInk: {version: 1, strokes: [stroke]},
  });
  assert.deepEqual(canvas.history.data[0], {color: 'red', nodes: [note]});
  assert.equal(store.add(mark), false);
  assert.equal(store.remove(mark), true);
  assert.deepEqual(card, note);
  assert.equal(saves(), 2);
});

void test('aborts a stroke if its card is gone, the board is locked, or its file is closed', t => {
  const {store, canvas, saves} = fixture(t);
  assert.equal(store.add({...stroke, nodeId: 'deleted'}), false);
  canvas.readonly = true;
  assert.equal(store.add(stroke), false);
  canvas.readonly = false;
  canvas.view.file = null;
  assert.equal(store.add(stroke), false);
  assert.deepEqual(canvas.history.data, []);
  assert.deepEqual(canvas.data, {});
  assert.equal(saves(), 0);
});

void test('updates ink in panes of the same file while preserving their unrelated edits', t => {
  const file = {};
  const origin = fixture(t, {}, file);
  const peer = fixture(t, {custom: 'pending edit'}, file);
  const other = fixture(t);
  assert.equal(origin.store.add(stroke), true);
  assert.deepEqual(peer.store.strokes(), [stroke]);
  assert.equal(peer.canvas.data.custom, 'pending edit');
  assert.deepEqual(other.store.strokes(), []);
  assert.equal(peer.store.remove(stroke), true);
  assert.deepEqual(origin.store.strokes(), []);
  assert.equal(origin.saves(), 1);
  assert.equal(peer.saves(), 1);
  assert.equal(other.saves(), 0);
});

void test('erasing ink on a duplicate preserves the original card and undo snapshot', t => {
  const {store, nodes, canvas} = fixture(t);
  const canvasLodInk = {version: 1, strokes: [{...stroke, textAnchor}]};
  for (const id of ['original', 'copy']) {
    let card: Data = {id, custom: 'keep', canvasLodInk};
    nodes.set(id, {
      getData: () => card,
      setData(data) {
        card = data;
      },
    });
  }
  const before = structuredClone([...nodes.values()].map(n => n.getData()));
  const copy = store.strokes().find(s => s.nodeId === 'copy');
  assert.ok(copy);
  assert.equal(store.remove(copy), true);
  assert.deepEqual(store.strokes(), [
    {...stroke, textAnchor, nodeId: 'original'},
  ]);
  assert.deepEqual(nodes.get('original')!.getData(), before[0]);
  assert.deepEqual(nodes.get('copy')!.getData(), {id: 'copy', custom: 'keep'});
  assert.deepEqual(canvas.history.data, [{nodes: before}]);
});

void test('ink requires both replacement hooks and restores the first on a partial failure', t => {
  const {canvas, store, saves} = fixture(t);
  store.destroy();
  const original = Object.getOwnPropertyDescriptor(canvas, 'importData');
  Object.defineProperty(canvas, 'clear', {configurable: false});
  assert.equal(supportsInkStore(canvas), false);
  assert.throws(() => new InkStore(canvas), /cannot watch clear/);
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(canvas, 'importData'),
    original,
  );
  assert.equal(saves(), 0);
});

void test('ink works without optional node, legacy history and unused host methods', async t => {
  const {canvas, store, saves} = fixture(t);
  store.destroy();
  delete canvas.addNode;
  delete canvas.removeNode;
  delete canvas.history.replace;
  assert.ok(supportsInkStore(canvas));
  const ink = new InkStore(canvas);
  t.after(() => ink.destroy());
  const batches = changes(ink);
  assert.ok(ink.add(stroke));
  canvas.importData({nodes: [{id: 'card'}]}, false);
  await Promise.resolve();
  assert.deepEqual(batches, [new Set([undefined, 'card'])]);
  assert.equal(saves(), 1);
});

void test('unloading ink leaves newer hooks intact and restores inherited methods', t => {
  const {canvas, store} = fixture(t);
  store.destroy();
  const fromPrototype = Object.create(canvas) as InkCanvas;
  const ink = new InkStore(fromPrototype);
  const external = () => undefined;
  fromPrototype.clear = external;
  assert.notEqual(fromPrototype.importData, canvas.importData);
  ink.destroy();
  ink.destroy();
  assert.equal(fromPrototype.clear, external);
  assert.equal(Object.hasOwnProperty.call(fromPrototype, 'importData'), false);
});

void test('unwritable cards do not prevent drawing on the board or get edited', t => {
  const {nodes, store, saves} = fixture(t);
  const card = {id: 'card', canvasLodInk: {version: 1, strokes: [stroke]}};
  const node = {getData: () => card, setData: () => undefined};
  Reflect.deleteProperty(node, 'setData');
  nodes.set('card', node);
  assert.deepEqual(store.strokesFor('card'), [{...stroke, nodeId: 'card'}]);
  assert.equal(store.remove({...stroke, nodeId: 'card'}), false);
  assert.equal(saves(), 0);
  assert.equal(store.add(stroke), true);
  assert.equal(saves(), 1);
});
