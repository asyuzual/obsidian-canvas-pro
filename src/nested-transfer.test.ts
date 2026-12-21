import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {TFile} from 'obsidian';
import type {CanvasData, CanvasFileData} from 'obsidian/canvas';
import fc from 'fast-check';
import type {NestedBoard} from './nested-board';
import {captureSelection, commitEdit, moveSnapshot} from './nested-transfer';
import {check} from './property';

const box = {x: 0, y: 0, width: 100, height: 100};
const entry: CanvasFileData = {
  ...box,
  id: 'door',
  type: 'file',
  file: 'child.canvas',
  canvasLodChild: true,
};

function graph(): CanvasData {
  return {
    nodes: [
      {...box, type: 'group', id: 'g'},
      {...box, type: 'text', text: 'A', id: 'a', extra: {note: 'ink'}},
      {...box, type: 'text', text: 'B', id: 'b', x: 300},
      {...entry},
    ],
    edges: [
      {id: 'outer', fromNode: 'a', toNode: 'b'},
      {id: 'inner', fromNode: 'g', toNode: 'a'},
    ],
    extra: {version: 1},
  };
}

void test('only a permutation of intact nodes can update the pre-write snapshot', () =>
  check(
    fc.property(
      fc.shuffledSubarray([0, 1, 2, 3], {minLength: 4}),
      fc.constantFrom(
        'ok',
        'position',
        'text',
        'edge order',
        'edge',
        'metadata',
        'note',
        'duplicate',
        'removed',
      ),
      (indices, change) => {
        const before = graph();
        const live = graph();
        const a = live.nodes[1];
        live.nodes = indices.map(i => live.nodes[i]);
        if (change === 'position') a.x++;
        if (change === 'text') Object.assign(a, {text: 'edited'});
        if (change === 'edge order') live.edges.reverse();
        if (change === 'edge') live.edges[0].toNode = 'door';
        if (change === 'metadata') delete live.extra;
        if (change === 'note') a.extra = {note: 'changed'};
        if (change === 'duplicate') live.nodes[0] = live.nodes[1];
        if (change === 'removed') live.nodes.pop();
        if (change !== 'ok') {
          assert.throws(() => moveSnapshot(before, live), /Source changed/);
          return;
        }
        const result = moveSnapshot(before, live);
        assert.deepEqual(result, live);
        a.x++;
        assert.equal(result.nodes.find(node => node.id === 'a')?.x, 0);
        assert.deepEqual(before, graph());
      },
    ),
  ));

// A synthetic host with separate live and disk graphs. Inject conflicts at
// observable I/O boundaries; the transaction itself runs unmodified.
function fixture(create: boolean, fault: string) {
  const parent = {path: 'source.canvas', stat: {mtime: 1, size: 100}} as TFile;
  const child = {path: entry.file} as TFile;
  let indexed = child;
  const before = graph();
  if (create) before.nodes.pop();
  let live = structuredClone(before);
  let disk = JSON.stringify(live);
  const initial = '{"nodes":[],"edges":[]}';
  let destination = initial;
  let expansions = 0;
  let imports = 0;
  let saves = 0;
  let writes = 0;
  let childReads = 0;
  const cards = before.nodes.map(n => ({
    id: n.id,
    getData: () => n,
    getBBox: () => box,
  }));
  const selection = new Set([cards[0]]);
  const nodes = new Map(cards.map(card => [card.id, card]));
  const members = cards.slice(0, 2);
  const board = {
    readonly: false,
    selection,
    nodes,
    wrapperEl: {isConnected: true, classList: {contains: () => false}},
    getContainingNodes: () => {
      expansions++;
      return members;
    },
    requestPushHistory: {
      run() {
        if (fault === 'history') selection.clear();
      },
    },
    requestSave() {},
    getData: () => live,
    importData(data: CanvasData) {
      imports++;
      live = data;
    },
    view: {
      file: parent,
      data: disk,
      async save() {
        if (++saves === 1 && fault === 'save') throw Error('save failure');
        disk = JSON.stringify(live);
      },
    },
  } as unknown as NestedBoard;
  function store(data: string) {
    destination = data;
    if (++writes !== 1) return;
    if (fault === 'replace') indexed = {...child};
    if (fault === 'after') live.nodes.reverse();
    if (fault === 'active' || fault === 'rollback') selection.clear();
  }
  const host = {
    file: parent,
    board,
    safe: () => true,
    recover: async () => assert.fail('unexpected recovery'),
    vault: {
      getAbstractFileByPath: (path: string) =>
        path === parent.path ? parent : indexed,
      async read(file: TFile) {
        if (file === parent) {
          if (fault === 'order' && !writes) live.nodes.reverse();
          if (fault === 'edit' && !writes) live.nodes[0].x++;
          return disk;
        }
        childReads++;
        return destination;
      },
      async create(_: string, raw: string) {
        store(raw);
        return child;
      },
      async process(_: TFile, fn: (text: string) => string) {
        if (!writes && fault === 'membership') members.pop();
        if (writes && fault === 'rollback') indexed = {...child};
        store(fn(destination));
        return destination;
      },
    },
  };
  const captured = captureSelection(board);
  const run = () =>
    commitEdit(host, before, {
      entry,
      selection: captured,
      origin: parent.path,
      destination: create
        ? undefined
        : {file: child, card: board.nodes.get(entry.id)!, open: () => false},
    });
  return {
    run,
    result: () => ({
      parent: JSON.parse(disk) as CanvasData,
      child: JSON.parse(destination) as CanvasData,
      live,
      expansions,
      imports,
      writes,
      childReads,
    }),
  };
}

void test('both destinations persist the latest stacking order with two group expansions', async () => {
  for (const create of [false, true]) {
    const sample = fixture(create, 'order');
    const moved = await sample.run();
    const {parent, child, expansions, imports, writes, childReads} =
      sample.result();
    assert.equal(expansions, 2);
    assert.equal(imports, 1);
    assert.equal(writes, 1);
    assert.equal(childReads, create ? 2 : 3);
    assert.deepEqual(
      moved.map(n => n.id),
      ['a', 'g'],
    );
    assert.deepEqual(
      child.nodes.map(n => n.id),
      ['a', 'g'],
    );
    assert.deepEqual(
      parent.nodes.map(n => n.id),
      create ? ['b', 'door'] : ['door', 'b'],
    );
    assert.equal(parent.edges[0].fromNode, 'door');
    assert.equal(child.edges[0].id, 'inner');
  }
});

void test('failed moves preserve originals and never roll back a replacement or a new child', () =>
  check(
    fc.asyncProperty(
      fc.boolean(),
      fc.constantFrom(
        'edit',
        'replace',
        'after',
        'active',
        'history',
        'save',
        'membership',
        'rollback',
      ),
      async (fresh, fault) => {
        const create = fresh && fault !== 'membership' && fault !== 'rollback';
        const sample = fixture(create, fault);
        await assert.rejects(sample.run());
        const {parent, child, live, imports, writes} = sample.result();
        assert.ok(parent.nodes.some(n => n.id === 'a'));
        const untouched = fault === 'edit' || fault === 'membership';
        const retained =
          !untouched &&
          (create || ['replace', 'after', 'rollback'].includes(fault));
        assert.equal(writes, untouched ? 0 : retained ? 1 : 2);
        assert.equal(child.nodes.length, retained ? 2 : 0);
        assert.equal(imports, fault === 'save' ? 2 : 0);
        if (fault === 'after') assert.equal(live.nodes.at(-1)?.id, 'g');
        if (fault === 'edit') assert.equal(live.nodes[0].x, 1);
      },
    ),
  ));
