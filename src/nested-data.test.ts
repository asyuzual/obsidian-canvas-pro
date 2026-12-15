import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import type {AllCanvasNodeData, CanvasData} from 'obsidian/canvas';
import {
  childPath,
  isEntry,
  pinned,
  replaceParent,
  sameData,
  sameGraph,
} from './nested-data';
import type {BoardEdit} from './nested-data';
import {
  entryFor,
  nestedHost,
  pinSelection,
  selected,
  unpinCard,
  writable,
} from './nested-board';
import type {NativeCard, NestedBoard} from './nested-board';

const box = {x: 10, y: 20, width: 300, height: 180};
const portal = {
  ...box,
  id: 'entry',
  type: 'file' as const,
  file: '教材/文法.canvas',
  canvasLodChild: true,
};
const before: CanvasData = {
  nodes: [
    {...box, type: 'group', id: 'g', label: 'Leçon 1'},
    {
      ...box,
      type: 'text',
      id: 't',
      text: '==文法==',
      canvasLodPreview: true,
      canvasLodMarginNotes: [{quote: '文法', text: 'grammaire'}],
    },
  ],
  edges: [{id: 'edge', fromNode: 'g', toNode: 't'}],
  annotations: {version: 2},
};
const after: CanvasData = {
  ...before,
  nodes: [before.nodes[0], portal],
  edges: [{...before.edges[0], toNode: 'entry', canvasLodToNodes: ['t']}],
};

void test('child names stay beside the parent, preserve Unicode and reject paths and ambiguous filenames', () => {
  assert.equal(childPath('教材/目次.canvas', ' 文法.CANVAS '), portal.file);
  assert.equal(childPath('Cours.canvas', ' Leçon 2.1 '), 'Leçon 2.1.canvas');
  for (const name of [
    ' ',
    '.canvas',
    '..',
    '.hidden',
    'trailing.',
    '../other',
    'a\\b',
    'a/b',
    'a\nb',
    'a\u0000b',
    'a:b',
    'a*',
    'a?',
    'a#b',
    'a^b',
    '[a]',
  ])
    assert.equal(childPath('A.canvas', name), undefined, name);
});

void test('ordinary file cards and unmarked canvas embeds keep native behavior', () => {
  assert.ok(isEntry(portal));
  assert.ok(isEntry({...portal, file: 'A.CANVAS'}));
  for (const data of [
    {...portal, canvasLodChild: undefined},
    {...portal, canvasLodChild: 'true'},
    {...portal, file: '文法.canvas.md'},
    {...before.nodes[1], canvasLodChild: true},
  ])
    assert.ok(!isEntry(data));
});

void test('language samples reach the same practice source as course material grows', () => {
  const files = new Map<string, CanvasData>();
  function visit(path: string) {
    if (files.has(path)) return;
    const graph = JSON.parse(
      readFileSync('docs/examples/languages/' + path, 'utf8'),
    ) as CanvasData;
    files.set(path, graph);
    const ids = new Set(graph.nodes.map(n => n.id));
    assert.equal(ids.size, graph.nodes.length);
    for (const edge of graph.edges)
      assert.ok(ids.has(edge.fromNode) && ids.has(edge.toNode));
    for (const entry of graph.nodes.filter(isEntry)) visit(entry.file);
  }
  visit('Language.canvas');
  assert.equal(files.size, 6);
  const reference = '双语复习.canvas';
  const parents = [...files.values()].filter(data =>
    data.nodes.filter(isEntry).some(n => n.file === reference),
  );
  assert.equal(parents.length, 2);
  const source = files.get(reference)!;
  const expected = pinned(JSON.stringify(source));
  assert.equal(expected.length, 2);
  for (let i = 0; i < 1000; i++)
    source.nodes.push({
      ...box,
      type: 'text',
      id: 'exercise-' + i,
      text: 'Practice ' + i,
    });
  assert.deepEqual(pinned(JSON.stringify(source)), expected);
  const item = source.nodes.find(n => n.id === expected[0].id);
  assert.ok(item?.type === 'text');
  item.text = 'Une nouvelle rencontre';
  const current = pinned(JSON.stringify(source));
  assert.deepEqual(current, [item, expected[1]]);
  for (const data of parents)
    assert.ok(!JSON.stringify(data).includes(item.text));
});

void test('two parents read current pins in source order, including a terminal link back to a parent', () => {
  const sources = [
    before.nodes[1],
    {...box, id: 'md', type: 'file', file: 'français.md', subpath: '#Un'},
    {...box, id: 'url', type: 'link', url: 'https://example.org'},
    before.nodes[0],
    {...box, id: 'image', type: 'group', background: '語彙.png'},
    portal,
  ].map(node => ({...node, canvasLodPreview: true}));
  const read = () =>
    pinned(
      JSON.stringify({
        nodes: [
          ...sources,
          null,
          {...portal, canvasLodPreview: 'true'},
          {...before.nodes[1], text: null},
          {...before.nodes[1], type: 'future'},
          {...before.nodes[1], id: 4},
          {...before.nodes[1], canvasLodPreview: false},
        ],
      }),
    );
  const initial = read();
  assert.deepEqual(initial, sources);
  assert.deepEqual(read(), initial);
  sources.splice(1, 1);
  Object.assign(sources[0], {text: '改訂'});
  assert.deepEqual(read(), sources);
  assert.notDeepEqual(initial, read());
  for (const raw of ['', '  ', '{}', '{"edges":[]}'])
    assert.deepEqual(pinned(raw), []);
  for (const raw of ['{', 'null', '[]', '{"nodes":3}', '{"edges":{}}'])
    assert.throws(() => pinned(raw));
});

function transaction() {
  let board = structuredClone(before);
  const writes: CanvasData[] = [];
  const saves: CanvasData[] = [];
  const edit: BoardEdit = {
    current: () => true,
    read: () => board,
    replace(data) {
      writes.push(structuredClone(data));
      board = data;
    },
    async save() {
      saves.push(structuredClone(board));
      return structuredClone(board);
    },
  };
  return {edit, writes, saves};
}

void test('source checks retain stacking order but imported graph checks tolerate host reordering', async () => {
  const shuffled = {...after, nodes: [...after.nodes].reverse()};
  assert.ok(sameData({b: 2, a: 1, x: undefined}, {a: 1, b: 2}));
  assert.ok(!sameData(shuffled, after));
  assert.ok(sameGraph(shuffled, after));
  const {edit, writes, saves} = transaction();
  const apply = edit.replace;
  edit.replace = data => {
    data.nodes.reverse();
    apply(data);
  };
  await replaceParent(edit, before, after);
  assert.deepEqual(writes, [shuffled]);
  assert.deepEqual(saves, [shuffled]);
  assert.deepEqual(
    after.nodes.map(n => n.id),
    ['g', 'entry'],
  );
});

void test('a changed canvas or inactive view prevents any write', async () => {
  for (const changed of ['stack', 'metadata', 'view']) {
    const {edit, writes, saves} = transaction();
    if (changed === 'stack') edit.read().nodes.reverse();
    if (changed === 'metadata') edit.read().annotations = {version: 3};
    if (changed === 'view') edit.current = () => false;
    await assert.rejects(replaceParent(edit, before, after), /Canvas changed/);
    assert.deepEqual([writes, saves], [[], []]);
  }
});

void test('partial imports, thrown imports and lost edge attributes restore the original before saving', async () => {
  for (const failure of ['missing', 'throw', 'metadata']) {
    const {edit, writes, saves} = transaction();
    const apply = edit.replace;
    edit.replace = data => {
      apply(data);
      if (writes.length !== 1) return;
      if (failure === 'metadata') delete data.edges[0].canvasLodToNodes;
      else data.nodes.pop();
      if (failure === 'throw') throw new Error('Partial import');
    };
    await assert.rejects(replaceParent(edit, before, after), /import/);
    assert.deepEqual(edit.read(), before);
    assert.deepEqual(writes, [after, before]);
    assert.deepEqual(saves, [before]);
  }
});

void test('disk errors or a wrong read-back trigger one verified rollback, including a failed recovery', async () => {
  for (const failure of ['reject', 'mismatch', 'recovery'] as const) {
    const {edit, writes, saves} = transaction();
    const save = edit.save;
    edit.save = async () => {
      const saved = await save();
      if (saves.length === 1 && failure === 'reject') throw new Error('I/O');
      if (saves.length === 1 || failure === 'recovery') saved.edges = [];
      return saved;
    };
    await assert.rejects(
      replaceParent(edit, before, after),
      {
        reject: /I\/O/,
        mismatch: /Save did not match/,
        recovery: /Check original canvas/,
      }[failure],
    );
    assert.deepEqual(writes, [after, before]);
    assert.deepEqual(saves, [after, before]);
  }
});

void test('a failed pending save cannot roll back over a newer edit or another file', async () => {
  for (const changed of ['edit', 'file']) {
    const {edit, writes} = transaction();
    edit.save = async () => {
      await Promise.resolve();
      throw new Error('Write failed');
    };
    const pending = replaceParent(edit, before, after);
    if (changed === 'file') edit.current = () => false;
    else edit.read().nodes[0].x = 999;
    await assert.rejects(pending, /Write failed/);
    assert.deepEqual(writes, [after]);
    if (changed === 'edit') assert.equal(edit.read().nodes[0].x, 999);
  }
});

void test('an external disk revision or a later edit during the rollback check stops recovery', async () => {
  for (const changed of ['disk', 'view', 'neither']) {
    const {edit, writes} = transaction();
    let begins = 0;
    edit.begin = () => {
      begins++;
    };
    const save = edit.save;
    edit.save = async () => {
      if (writes.length === 1) throw new Error('Save failed');
      return save();
    };
    edit.mayRestore = async written => {
      assert.deepEqual(written, after);
      await Promise.resolve();
      if (changed === 'view') edit.read().nodes[0].x = 42;
      return changed !== 'disk';
    };
    await assert.rejects(replaceParent(edit, before, after), /Save failed/);
    assert.deepEqual(writes, changed === 'neither' ? [after, before] : [after]);
    assert.equal(begins, 1);
  }
});

function host() {
  const steps: string[] = [];
  const nodes = new Map<string, NativeCard>();
  for (let data of structuredClone([...before.nodes, portal]))
    nodes.set(data.id, {
      id: data.id,
      nodeEl: {} as HTMLElement,
      getData: () => data,
      setData: (next: AllCanvasNodeData) => {
        data = next;
      },
      getBBox: () => ({minX: 0, minY: 0, maxX: 1, maxY: 1}),
    });
  const [group, text, entry] = nodes.values();
  const selection = new Set([group]);
  const wrapper = {
    ownerDocument: {defaultView: {MutationObserver: class {}}},
    classList: {contains: () => false},
    querySelector: (): object | null => null,
    isConnected: true,
  };
  const board = {
    view: {file: {path: 'A.canvas'}},
    canvasEl: {classList: {}},
    wrapperEl: wrapper,
    nodes,
    selection,
    readonly: false,
    getData: () => before,
    getContainingNodes: () => [group, text],
    importData: () => {},
    requestPushHistory: {run: () => steps.push('history')},
    requestSave: () => steps.push('save'),
  } as unknown as NestedBoard;
  return {board, steps, selection, wrapper, group, text, entry};
}

void test('a selected group expands only for extraction, and detached, locked or editing cards cannot be pinned', () => {
  const {board, wrapper, group, text, entry} = host();
  assert.ok(nestedHost(board, board.view));
  assert.ok(!nestedHost({...board, nodes: null}, board.view));
  assert.ok(writable(board));
  assert.deepEqual(entryFor(entry), portal);
  assert.equal(entryFor(text), undefined);
  assert.deepEqual(selected(board), [group]);
  assert.deepEqual(selected(board, true), [group, text]);
  text.isEditing = true;
  assert.deepEqual(selected(board, true), []);
  group.isEditing = true;
  assert.equal(pinSelection(board), undefined);
  group.isEditing = false;
  assert.equal(pinSelection({...board, readonly: true}), undefined);
  wrapper.isConnected = false;
  assert.equal(pinSelection(board), undefined);
  wrapper.isConnected = true;
  wrapper.classList.contains = () => true;
  assert.equal(pinSelection(board), undefined);
  wrapper.classList.contains = () => false;
  wrapper.querySelector = () => ({});
  assert.equal(pinSelection(board), undefined);
});

void test('a mixed selection pins together and unpins in a second undo step without replacing the source', () => {
  const {board, selection, group, text, steps} = host();
  selection.add(text);
  const set = text.setData;
  text.setData = () => assert.fail('Already pinned card must be left alone');
  const pin = pinSelection(board);
  assert.ok(pin?.pin);
  pin.run();
  text.setData = set;
  const read = () =>
    pinned(JSON.stringify({nodes: [group.getData(), text.getData()]}));
  assert.deepEqual(read(), [
    {...before.nodes[0], canvasLodPreview: true},
    before.nodes[1],
  ]);
  const unpin = pinSelection(board);
  assert.ok(unpin && !unpin.pin);
  unpin.run();
  assert.deepEqual(read(), []);
  const original = structuredClone(before.nodes[1]);
  delete original.canvasLodPreview;
  assert.deepEqual(text.getData(), original);
  const step = ['history', 'save', 'history'];
  assert.deepEqual(steps, [...step, ...step]);
});

void test('clicking a badge unpins only its own card and leaves selection, notes and history intact', () => {
  const {board, selection, group, text, steps} = host();
  pinSelection(board)?.run();
  steps.length = 0;
  const saved = group.getData();
  assert.equal(saved.canvasLodPreview, true);
  assert.deepEqual([...selection], [group]);
  unpinCard(board, text)?.run();
  assert.equal(text.getData().canvasLodPreview, undefined);
  assert.deepEqual(
    text.getData().canvasLodMarginNotes,
    before.nodes[1].canvasLodMarginNotes,
  );
  assert.deepEqual(group.getData(), saved);
  assert.deepEqual([...selection], [group]);
  assert.equal(unpinCard(board, text), undefined);
  assert.deepEqual(steps, ['history', 'save', 'history']);
  selection.add(text);
  unpinCard(board, group)?.run();
  assert.equal(group.getData().canvasLodPreview, undefined);
  assert.deepEqual([...selection], [group, text]);
});

void test('stale, locked and editing badges are inert even when no card is selected', () => {
  const {board, selection, text, wrapper, steps} = host();
  selection.clear();
  assert.equal(unpinCard(board, {...text}), undefined);
  assert.equal(unpinCard({...board, readonly: true}, text), undefined);
  text.isEditing = true;
  assert.equal(unpinCard(board, text), undefined);
  text.isEditing = false;
  wrapper.classList.contains = () => true;
  assert.equal(unpinCard(board, text), undefined);
  wrapper.classList.contains = () => false;
  assert.deepEqual(steps, []);
  unpinCard(board, text)?.run();
  assert.equal(text.getData().canvasLodPreview, undefined);
  assert.equal(selection.size, 0);
});

void test('pinning rejects unknown metadata, unnamed groups and restores earlier cards after a setter fails', () => {
  const {board, selection, group, entry, steps} = host();
  group.setData({...box, type: 'group', id: 'g'});
  assert.equal(pinSelection(board), undefined);
  group.setData({...group.getData(), canvasLodPreview: true});
  assert.equal(pinSelection(board)?.pin, false);
  group.setData({...before.nodes[0], canvasLodPreview: 'future'});
  assert.equal(pinSelection(board), undefined);
  group.setData(before.nodes[0]);
  selection.add(entry);
  const set = entry.setData;
  entry.setData = next => {
    set(next);
    entry.setData = set;
    throw new Error('Card changed');
  };
  assert.throws(() => pinSelection(board)?.run(), /Card changed/);
  assert.deepEqual(
    [group.getData(), entry.getData()],
    [before.nodes[0], portal],
  );
  assert.deepEqual(steps, ['history']);
});

void test('a card that rejects both writes cannot prevent rollback on other cards', t => {
  const {board, selection, group, entry, steps} = host();
  const warn = t.mock.method(console, 'warn', () => {});
  selection.add(entry);
  let writes = 0;
  entry.setData = () => {
    throw new Error(++writes === 1 ? 'Write failed' : 'Rollback failed');
  };
  assert.throws(() => pinSelection(board)?.run(), /Write failed/);
  assert.equal(writes, 2);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(group.getData(), before.nodes[0]);
  assert.deepEqual(entry.getData(), portal);
  assert.deepEqual(steps, ['history']);
});
