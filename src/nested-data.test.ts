import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import type {AllCanvasNodeData, CanvasData} from 'obsidian/canvas';
import {
  checkParentSource,
  childPath,
  createCheckedCanvas,
  isEntry,
  pinned,
  replaceParent,
  sameData,
  sameGraph,
} from './nested-data';
import {parentHistory} from './parent-history';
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

void test('preflight accepts native defaults and unsaved edits already tracked by Canvas', () => {
  const raw = JSON.stringify(before);
  const edited = structuredClone(before);
  Object.assign(edited.nodes[1], {x: 77, text: 'New answer'});
  Object.assign(edited.edges[0], {fromSide: 'top', toEnd: 'arrow'});
  checkParentSource(raw, raw, edited);
  // A pin can be removed and a card deleted before the debounced disk write.
  delete edited.nodes[1].canvasLodPreview;
  edited.nodes.shift();
  edited.edges = [];
  checkParentSource(raw, raw, edited, structuredClone(edited));
  checkParentSource('', '', edited);
  assert.throws(
    () => checkParentSource(raw, 'external', edited),
    /External edit/,
  );
});

void test('matching cached text cannot conceal records skipped or merged on load', () => {
  const node = before.nodes[0];
  const edge = before.edges[0];
  for (const invalid of [
    null,
    [],
    {nodes: null},
    {edges: false},
    {nodes: [...before.nodes, {...node, id: 'other', type: 'unknown'}]},
    {nodes: [...before.nodes, node]},
    {edges: [edge, edge]},
    {edges: [{...edge, id: node.id}]},
    {edges: [{...edge, toNode: 'missing'}]},
    {edges: [edge, {...edge, id: 'edge2', fromNode: edge.id}]},
  ]) {
    const raw = JSON.stringify(
      invalid && !Array.isArray(invalid) ? {...before, ...invalid} : invalid,
    );
    assert.throws(() => checkParentSource(raw, raw, before, before));
  }
});

void test('loaded records, endpoints and extensions must survive live serialization', () => {
  const model = structuredClone(before);
  model.edges[0].custom = {type: 'extension'};
  const raw = JSON.stringify(model);
  for (const lose of [
    (d: CanvasData) => d.nodes.pop(),
    (d: CanvasData) => d.edges.pop(),
    (d: CanvasData) => Object.assign(d.nodes[0], {type: 'text'}),
    (d: CanvasData) => Object.assign(d.edges[0], {fromNode: 't'}),
    (d: CanvasData) => delete d.nodes[1].canvasLodMarginNotes,
    (d: CanvasData) => delete d.edges[0].custom,
    (d: CanvasData) => delete d.annotations,
  ]) {
    const live = structuredClone(model);
    lose(live);
    assert.throws(() => checkParentSource(raw, raw, live, model), /Missing/);
  }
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
  const apply = edit.replace.bind(edit);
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
    const apply = edit.replace.bind(edit);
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
    const save = edit.save.bind(edit);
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

// Exercise both failure points and perturb each side of the rollback
// guard before or during the asynchronous disk check.
const conflicts = fc.record({
  failure: fc.constantFrom('save', 'child'),
  disk: fc.constantFrom('same', 'changed', 'unreadable'),
  live: fc.constantFrom('same', 'file', 'stack', 'extension', 'position'),
  duringRead: fc.boolean(),
  reorder: fc.boolean(),
  position: fc.integer().filter(x => x !== box.x && x !== box.y),
  extra: fc.jsonValue(),
});

void test('rollback requires the same disk revision, active file, order and complete live graph', () =>
  check(
    fc.asyncProperty(conflicts, async scenario => {
      const {failure, disk, live, duringRead, reorder} = scenario;
      const {edit, writes, saves} = transaction();
      const expected = structuredClone(after);
      if (reorder) expected.nodes.reverse();
      const apply = edit.replace.bind(edit);
      edit.replace = data => {
        if (reorder && !writes.length) data.nodes.reverse();
        apply(data);
      };
      function intervene() {
        const model = edit.read();
        if (live === 'file') edit.current = () => false;
        if (live === 'stack') model.nodes.reverse();
        if (live === 'position') model.nodes[0].x = scenario.position;
        if (live === 'extension')
          (model.edges[0].canvasLodToNodes as unknown[]).push(scenario.extra);
      }
      const fail = async () => {
        await Promise.resolve();
        if (!duringRead) intervene();
        throw new Error('Conflict');
      };
      const save = edit.save.bind(edit);
      if (failure === 'child') edit.verifyChild = fail;
      else edit.save = restoring => (restoring ? save() : fail());
      edit.mayRestore = async written => {
        assert.deepEqual(written, expected);
        await Promise.resolve();
        if (duringRead) intervene();
        if (disk === 'unreadable') throw new Error('Disk unavailable');
        return disk === 'same';
      };
      const copies: CanvasData[] = [];
      edit.recover = async snapshot => {
        copies.push(snapshot);
      };
      let begins = 0;
      edit.begin = () => begins++;
      await assert.rejects(
        replaceParent(edit, before, after),
        /Conflict|Disk unavailable/,
      );
      const rollback = live === 'same' && disk === 'same';
      assert.equal(begins, 1);
      assert.deepEqual(writes, rollback ? [expected, before] : [expected]);
      const saved = failure === 'child' ? [expected] : [];
      if (rollback) saved.push(before);
      assert.deepEqual(saves, saved);
      assert.deepEqual(copies, rollback ? [] : [before]);
      if (live === 'position')
        assert.equal(edit.read().nodes[0].x, scenario.position);
      assert.deepEqual(after.edges[0].canvasLodToNodes, ['t']);
    }),
  ));

void test('an incomplete rollback never writes a second partial graph to disk', async () => {
  const {edit, saves} = transaction();
  const replace = edit.replace.bind(edit);
  edit.replace = data => {
    data.nodes.shift();
    replace(data);
  };
  const copies: CanvasData[] = [];
  edit.recover = async snapshot => {
    copies.push(snapshot);
  };
  await assert.rejects(
    replaceParent(edit, before, after),
    /Check original canvas/,
  );
  assert.deepEqual(saves, []);
  assert.deepEqual(copies, [before]);
});

void test('the child content, path and identity are checked again after saving the parent', async () => {
  for (const change of ['none', 'deleted', 'replaced', 'renamed', 'modified']) {
    const {edit, saves} = transaction();
    const path = 'child.canvas';
    const child = {path};
    let indexed: {path: string} | null = child;
    let data = 'original';
    let reads = 0;
    const vault = {
      create: async () => child,
      read: async () => {
        reads++;
        return data;
      },
      getAbstractFileByPath: () => indexed,
    } as unknown as Parameters<typeof createCheckedCanvas>[0];
    edit.verifyChild = await createCheckedCanvas(vault, path, data);
    const save = edit.save.bind(edit);
    edit.save = async () => {
      const saved = await save();
      if (change === 'deleted') indexed = null;
      if (change === 'replaced') indexed = {path};
      if (change === 'renamed') child.path = 'moved.canvas';
      if (change === 'modified') data = 'new edit';
      return saved;
    };
    if (change === 'none') {
      await replaceParent(edit, before, after);
      assert.deepEqual(saves, [after]);
    } else {
      await assert.rejects(replaceParent(edit, before, after), /Child changed/);
      assert.deepEqual(saves, [after, before]);
      assert.deepEqual(edit.read(), before);
    }
    assert.equal(reads, 2);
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
  const classes = new Set<string>();
  const wrapper = {
    ownerDocument: {defaultView: {MutationObserver: class {}}},
    classList: {contains: (token: string) => classes.has(token)},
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
  return {board, steps, selection, wrapper, classes, group, text, entry};
}

void test('a selected group expands only for extraction, and detached, locked or editing cards cannot be pinned', () => {
  const {board, wrapper, classes, group, text, entry} = host();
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
  classes.add('canvas-lod-inking');
  assert.equal(pinSelection(board), undefined);
});

void test('an open comments panel blocks pinning only during editing', () => {
  const {board, wrapper, classes} = host();
  wrapper.querySelector = () => ({});
  assert.ok(pinSelection(board));
  classes.add('canvas-lod-comment-editing');
  assert.equal(pinSelection(board), undefined);
});

void test('a mixed selection pins together and unpins in a second undo step without replacing the source', () => {
  const {board, selection, group, text, steps} = host();
  selection.add(text);
  const set = text.setData.bind(text);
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
  const {board, selection, text, classes, steps} = host();
  selection.clear();
  assert.equal(unpinCard(board, {...text}), undefined);
  assert.equal(unpinCard({...board, readonly: true}, text), undefined);
  text.isEditing = true;
  assert.equal(unpinCard(board, text), undefined);
  text.isEditing = false;
  classes.add('canvas-lod-inking');
  assert.equal(unpinCard(board, text), undefined);
  classes.clear();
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
  const set = entry.setData.bind(entry);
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

void test('graph checks compare nested extensions and reject duplicate records', () => {
  assert.ok(sameData([{a: undefined, b: [1, undefined]}], [{b: [1, null]}]));
  assert.ok(!sameData([{a: 2}], [{a: 2, b: null}]));
  assert.ok(!sameData({x: {a: 1}}, {x: {a: 2}}));
  const duplicate = {...before, nodes: [before.nodes[1], before.nodes[1]]};
  assert.ok(!sameGraph(duplicate, before));
  assert.ok(!sameGraph(before, duplicate));
  const edges = [before.edges[0], {...before.edges[0], id: 'second'}];
  const reordered = {...before, edges: [...edges].reverse()};
  assert.ok(sameGraph(reordered, {...before, edges}));
  assert.ok(!sameGraph({...before, edges: [edges[0], edges[0]]}, reordered));
  assert.ok(!sameGraph({...before, annotations: {version: 1}}, before));
});

function withHistory(current: number, capacity = 3) {
  const {edit} = transaction();
  const entries = Array.from({length: capacity}, (_, cursor) => ({
    ...before,
    cursor,
  }));
  const history = {data: [...entries] as CanvasData[], current};
  const host = {
    data: before,
    history,
    requestSave(push = true) {
      this.data = structuredClone(edit.read());
      if (push) pending = this.data;
    },
    requestPushHistory: {
      run() {
        if (!pending) return;
        history.data.length = history.current + 1;
        history.data.push(pending);
        if (history.data.length > capacity) history.data.shift();
        history.current = history.data.length - 1;
        pending = undefined;
      },
    },
  };
  let pending: CanvasData | undefined;
  const save = parentHistory(host);
  edit.begin = () => host.requestPushHistory.run();
  edit.save = async restoring => {
    save(restoring);
    return structuredClone(edit.read());
  };
  return {host, edit, history, entries};
}

void test('a rolled-back parent save preserves redo and entries evicted at capacity', () =>
  check(
    fc.asyncProperty(fc.nat(32), fc.nat(32), async (cursor, redo) => {
      const {edit, history, entries, host} = withHistory(
        cursor,
        cursor + 1 + redo,
      );
      edit.verifyChild = async () => {
        await Promise.resolve();
        host.requestPushHistory.run();
        assert.deepEqual(history.data[history.current], after);
        throw new Error('Missing child');
      };
      await assert.rejects(replaceParent(edit, before, after), /Missing child/);
      host.requestPushHistory.run();
      assert.equal(history.current, cursor);
      assert.deepEqual(history.data, entries);
      assert.deepEqual(host.data, before);
    }),
  ));

void test('input while saving gets its own undo step and later history is never overwritten', async () => {
  for (const changed of [false, true]) {
    const {host, edit, history} = withHistory(0);
    const save = edit.save.bind(edit);
    edit.save = async restoring => {
      const saved = await save(restoring);
      if (!restoring) {
        const next = {...edit.read(), annotations: {version: 3}};
        edit.replace(next);
        host.requestSave();
        if (changed) throw new Error('Failure with live edits');
      }
      return saved;
    };
    const transaction = replaceParent(edit, before, after);
    if (changed) await assert.rejects(transaction, /Failure with live edits/);
    else await transaction;
    host.requestPushHistory.run();
    assert.equal(history.current, 2);
    assert.deepEqual(history.data[1], after);
    assert.deepEqual(history.data[2].annotations, {version: 3});
  }
});

void test('replacing a history entry during verification disarms history rollback', async () => {
  const {edit, history} = withHistory(0);
  const peer = {...before, annotations: {peer: 1}};
  edit.verifyChild = async () => {
    history.data[0] = peer;
    throw new Error('Missing child');
  };
  await assert.rejects(replaceParent(edit, before, after), /Missing child/);
  assert.equal(history.data[0], peer);
});

void test('pin actions merge fresh metadata and abort on a lock or selection change during flush', () =>
  check(
    fc.property(
      fc.string(),
      fc.constantFrom('label', 'lock', 'selection'),
      (suffix, action) => {
        const {board, group, selection, steps} = host();
        const command = pinSelection(board)!;
        const data = group.getData();
        if (data.type !== 'group') assert.fail('expected group');
        const fresh = {...data, label: 'Group ' + suffix};
        board.requestPushHistory.run = () => {
          if (steps.length) return;
          steps.push('flush');
          group.setData(fresh);
          if (action === 'lock') board.readonly = true;
          if (action === 'selection') selection.clear();
        };
        command.run();
        assert.deepEqual(
          group.getData(),
          action === 'label' ? {...fresh, canvasLodPreview: true} : fresh,
        );
        assert.equal(steps.includes('save'), action === 'label');
      },
    ),
  ));

void test('a child title cannot inject a path, heading or block reference', () =>
  check(
    fc.property(
      fc.nat(),
      fc.constantFrom('/', '\\', ':', '#', '^', '[', ']', '\n', '\0'),
      fc.nat(),
      (a, separator, b) => {
        const name = '笔记' + a;
        assert.equal(
          childPath('目录/A.canvas', name),
          '目录/' + name + '.canvas',
        );
        assert.equal(
          childPath('目录/A.canvas', name + separator + b),
          undefined,
        );
      },
    ),
  ));
