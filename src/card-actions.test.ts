import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  canUseCards,
  canCopyCards,
  canDuplicateCards,
  supportsCardCopy,
  supportsCardDuplicate,
  copyCards,
  duplicateCards,
} from './card-actions';
import type {CardCanvas} from './card-actions';

const shapes = fc.record({
  x: fc.integer({min: -50000, max: 50000}),
  width: fc.integer({min: 1, max: 2000}),
  height: fc.integer({min: 1, max: 2000}),
  stroke: fc.string(),
  hidden: fc.boolean(),
});
const fail = (): never => {
  throw Error('blocked');
};
const payload = 'obsidian/canvas';
const saved = ['flush', 'import', 'save', 'flush'];

function fixture(shape: fc.OneOfValue<[typeof shapes]>) {
  const {x, width, height, stroke, hidden} = shape;
  const dx = width + 40;
  const dy = height + 40;
  function card(id: string, left = x, type = 'text') {
    const data = {
      id,
      type,
      x: left,
      y: 0,
      width,
      height,
      canvasLodBorderless: hidden,
      canvasLodInk: {version: 1, strokes: [{id: stroke}]},
    };
    return {
      id,
      isEditing: false,
      getData: () => data,
      getBBox: () => ({minX: left, minY: 0, maxX: left + width, maxY: height}),
    };
  }
  const a = card('a');
  const b = card('b', x + dx);
  const group = card('g', x, 'group');
  const selection = new Set([a]);
  const nodes = new Map([a, b, group].map(n => [n.id, n]));
  const edges = new Map([['edge', {id: 'edge', fromNode: 'a', toNode: 'b'}]]);
  const calls: string[] = [];
  const clipboard = new Map<string, string>();
  let write: ((e: ClipboardEvent) => void) | undefined;
  const doc = {
    activeElement: null as unknown,
    addEventListener(type: string, handler: typeof write) {
      assert.equal(type, 'copy');
      write = handler;
    },
    removeEventListener(type: string, handler: typeof write) {
      assert.equal(type, 'copy');
      assert.equal(handler, write);
      write = undefined;
    },
    execCommand(cmd: string) {
      assert.equal(cmd, 'copy');
      write?.({
        clipboardData: {setData: clipboard.set.bind(clipboard)},
        preventDefault: () => calls.push('prevent'),
      } as unknown as ClipboardEvent);
      return true;
    },
  };
  const host = {
    ownerDocument: doc,
    isConnected: true,
    classList: {contains: () => false},
    focus: () => {
      doc.activeElement = host;
    },
  };
  const canvas: CardCanvas = {
    wrapperEl: host as unknown as HTMLElement,
    readonly: false,
    selection,
    nodes,
    edges,
    getContainingNodes: () => [group, a, b],
    getIntersectingNodes: () => [],
    getSelectionData: items => ({
      nodes: [...items].map(n => (n as typeof a).getData()),
      edges: [...edges.values()].filter(
        e =>
          items.has(nodes.get(e.fromNode)!) && items.has(nodes.get(e.toNode)!),
      ),
      center: {x: x + width / 2, y: height / 2},
    }),
    cloneData(data, offset) {
      for (const node of data.nodes) {
        node.id += '2';
        node.x += offset.x;
        node.y += offset.y;
      }
      for (const edge of data.edges) {
        edge.id += '2';
        edge.fromNode += '2';
        edge.toNode += '2';
      }
      return data;
    },
    importData(data, replace) {
      assert.equal(replace, false);
      calls.push('import');
      for (const node of data.nodes) nodes.set(node.id, card(node.id, node.x));
      for (const edge of data.edges) edges.set(edge.id, edge);
    },
    selectAll: items => calls.push([...items].map(n => n.id).join(',')),
    requestSave: () => calls.push('save'),
    requestPushHistory: {run: () => calls.push('flush')},
  };
  return {
    canvas,
    edges,
    selection,
    a,
    b,
    group,
    host,
    calls,
    clipboard,
    doc,
    x,
    dx,
    dy,
    listening: () => !!write,
  };
}

// Generate a fresh native canvas per case, including on shrink and replay.
function cardProperty<T>(
  name: string,
  input: fc.Arbitrary<T>,
  verify: (board: ReturnType<typeof fixture>, input: T) => void,
) {
  void test(name, t => {
    t.mock.method(console, 'warn', () => {});
    check(
      fc.property(shapes, input, (shape, sample) =>
        verify(fixture(shape), sample),
      ),
    );
  });
}

cardProperty(
  'a group is copied once with all internal edges, positions and ink',
  fc.tuple(fc.boolean(), fc.integer({min: 0, max: 6})),
  (
    {canvas, selection, group, a, b, calls, dx, edges},
    [includeChild, count],
  ) => {
    for (let i = 0; i < count; i++)
      edges.set(String(i), {
        id: String(i),
        fromNode: 'b',
        toNode: i % 2 ? 'b' : 'a',
      });
    if (!includeChild) selection.clear();
    selection.add(group);
    const cards = new Set([...selection, a, b]);
    const original = structuredClone(canvas.getSelectionData(cards));
    const insert = canvas.importData.bind(canvas);
    canvas.importData = (data, replace) => {
      assert.deepEqual(
        data.nodes,
        original.nodes.map(n => ({...n, id: n.id + '2', x: n.x + 2 * dx})),
      );
      assert.deepEqual(
        data.edges,
        original.edges.map(e => ({
          id: e.id + '2',
          fromNode: e.fromNode + '2',
          toNode: e.toNode + '2',
        })),
      );
      return insert(data, replace);
    };
    assert.equal(duplicateCards(canvas), true);
    assert.deepEqual(calls, [
      ...saved,
      [...cards].map(n => n.id + '2').join(','),
    ]);
    assert.deepEqual(canvas.getSelectionData(cards), original);
  },
);

cardProperty(
  'the first vacant neighbor wins, then the far end of the intersecting row',
  fc.integer({min: 0, max: 4}),
  ({x, canvas, b, dx, dy}, blocked) => {
    let visited = 0;
    canvas.getIntersectingNodes = () => (visited++ < blocked ? [b] : []);
    let position: number[] = [];
    canvas.panIntoView = box => {
      position = [box.minX - x, box.minY];
    };
    assert.ok(duplicateCards(canvas));
    assert.deepEqual(
      position,
      [
        [dx, 0],
        [0, dy],
        [-dx, 0],
        [0, -dy],
        [2 * dx, 0],
      ][blocked],
    );
  },
);

cardProperty(
  'capability probes and blocked selections never mutate cards or clipboard',
  fc.subarray(['editing', 'pen', 'locked', 'detached', 'edge', 'empty'], {
    minLength: 1,
  }),
  ({canvas, a, host, selection, calls, clipboard}, flags) => {
    a.isEditing = flags.includes('editing');
    host.classList.contains = () => flags.includes('pen');
    canvas.readonly = flags.includes('locked');
    host.isConnected = !flags.includes('detached');
    if (flags.includes('empty') || flags.includes('edge')) selection.clear();
    if (flags.includes('edge')) selection.add({...a, id: 'edge'});
    assert.ok(supportsCardCopy(canvas) && supportsCardDuplicate(canvas));
    for (const fn of [
      canCopyCards,
      canDuplicateCards,
      copyCards,
      duplicateCards,
    ])
      assert.equal(fn(canvas), false);
    assert.equal(canUseCards({}), false);
    assert.deepEqual(calls, []);
    assert.equal(clipboard.size, 0);
  },
);

cardProperty(
  'availability checks do not serialize healthy selections and fail closed on broken getters',
  fc.constantFrom('selection', 'nodes', 'wrapperEl', 'readonly'),
  ({canvas, a, b, selection}, key) => {
    selection.add(b);
    a.getData = b.getData = fail;
    assert.ok(canCopyCards(canvas) && canDuplicateCards(canvas));
    Object.defineProperty(canvas, key, {get: fail});
    assert.equal(canCopyCards(canvas), false);
    assert.equal(canDuplicateCards(canvas), false);
  },
);

cardProperty(
  'only groups require containment and no editing child may be copied',
  fc.constantFrom('missing', 'broken', 'editing'),
  ({canvas, selection, b, group, calls}, kind) => {
    if (kind === 'editing') b.isEditing = true;
    else
      Object.defineProperty(
        canvas,
        'getContainingNodes',
        kind === 'broken' ? {get: fail} : {value: undefined},
      );
    assert.ok(copyCards(canvas) && duplicateCards(canvas));
    const before = [...calls];
    selection.add(group);
    assert.equal(copyCards(canvas), false);
    assert.equal(duplicateCards(canvas), false);
    assert.deepEqual(calls, before);
  },
);

const mutations = [
  'cloneData',
  'importData',
  'selectAll',
  'requestSave',
  'requestPushHistory',
  'getIntersectingNodes',
];
cardProperty(
  'a missing mutation API still allows a scoped copy with the exact native payload',
  fc.subarray(mutations, {minLength: 1}),
  ({canvas, selection, b, doc, clipboard, calls, listening, host}, missing) => {
    selection.add(b);
    for (const key of missing) Object.defineProperty(canvas, key, {get: fail});
    assert.equal(canDuplicateCards(canvas), false);
    assert.equal(duplicateCards(canvas), false);
    assert.ok(copyCards(canvas));
    assert.deepEqual([...clipboard.keys()], [payload]);
    assert.deepEqual(
      JSON.parse(clipboard.get(payload)!),
      canvas.getSelectionData(selection),
    );
    assert.deepEqual(calls, ['prevent']);
    assert.equal(listening(), false);
    host.focus = () => {};
    doc.activeElement = null;
    assert.equal(copyCards(canvas), false);
    doc.activeElement = host;
    doc.execCommand = fail;
    assert.throws(() => copyCards(canvas), /blocked/);
    assert.equal(listening(), false);
  },
);

const bridges = fc.constantFrom(
  'native',
  'getter',
  'method',
  'denied',
  'incomplete',
  'absent',
);
cardProperty(
  'desktop copy expands groups and restricted bridges fall back only to a complete browser API',
  fc.tuple(bridges, fc.boolean(), fc.boolean()),
  (
    {canvas, doc, selection, group, calls, clipboard, listening},
    [kind, grouped, browser],
  ) => {
    const copy = kind === 'native' ? () => calls.push('native') : fail;
    const remote = {
      getCurrentWebContents: () => (kind === 'incomplete' ? {} : {copy}),
    };
    if (kind === 'getter')
      Object.defineProperty(remote, 'getCurrentWebContents', {get: fail});
    if (kind === 'method') remote.getCurrentWebContents = fail;
    if (kind !== 'absent')
      Object.assign(doc, {defaultView: {electron: {remote}}});
    if (!browser) Reflect.deleteProperty(doc, 'execCommand');
    if (kind === 'native' && browser) doc.execCommand = fail;
    if (grouped) {
      selection.clear();
      selection.add(group);
    }
    const available = kind === 'native' || kind === 'denied' || browser;
    assert.equal(canCopyCards(canvas), available);
    assert.equal(copyCards(canvas), kind === 'native' || browser);
    assert.equal(clipboard.has(payload), kind !== 'native' && browser);
    assert.equal(listening(), false);
    if (kind === 'native')
      assert.deepEqual(calls, grouped ? ['g,a,b', 'native'] : ['native']);
    if (!available) {
      assert.ok(duplicateCards(canvas));
      assert.deepEqual(calls, [...saved, grouped ? 'g2,a2,b2' : 'a2']);
    }
  },
);

const faults = fc.constantFrom(
  'node',
  'missing',
  'twin',
  'lost',
  'duplicate',
  'from',
  'to',
  'loop',
  'inverted',
  'geometry',
  'unrepresentable',
  'nonpositive',
  'coercion',
  'snapshot',
  'edge',
);
const collision = fc.constantFrom('edge', 'occupied', 'g', 'a2', '', '  ');
cardProperty(
  'rejects corrupted snapshots and clones before history, import or save',
  fc.tuple(faults, collision),
  ({canvas, selection, b, calls, edges}, [fault, id]) => {
    selection.add(b);
    edges.set('occupied', {id: 'occupied', fromNode: 'b', toNode: 'g'});
    if (fault === 'duplicate')
      edges.set('another', {...edges.get('edge')!, id: 'another'});
    const clone = canvas.cloneData.bind(canvas);
    const read = canvas.getSelectionData.bind(canvas);
    if (fault === 'snapshot')
      canvas.getSelectionData = items => ({...read(items), nodes: []});
    canvas.cloneData = (source, offset) => {
      const data = clone(source, offset);
      const [first, second] = data.nodes;
      const [edge] = data.edges;
      if (fault === 'node') first.id = 'a';
      if (fault === 'missing') data.nodes.pop();
      if (fault === 'twin') first.id = second.id;
      if (fault === 'geometry') first.x = Infinity;
      if (fault === 'unrepresentable') first.x = 2 ** 70;
      if (fault === 'nonpositive') first.height = -first.height;
      if (fault === 'coercion')
        Object.assign(first, {width: String(first.width)});
      if (fault === 'lost') data.edges.length = 0;
      if (fault === 'duplicate') data.edges[1].id = edge.id;
      if (fault === 'from') edge.fromNode = 'a';
      if (fault === 'to') edge.toNode = 'not-found';
      if (fault === 'loop') edge.toNode = first.id;
      if (fault === 'inverted')
        [edge.fromNode, edge.toNode] = [second.id, first.id];
      if (fault === 'edge') edge.id = id;
      return data;
    };
    assert.equal(duplicateCards(canvas), false);
    assert.deepEqual(calls, []);
  },
);

cardProperty(
  'stale child references and ambiguous edge IDs cannot reach the clipboard or import',
  fc.constantFrom('stale', 'node', 'duplicate', 'empty'),
  ({canvas, selection, group, b, edges, calls, clipboard}, fault) => {
    selection.add(group);
    if (fault === 'stale') canvas.getContainingNodes = () => [{...b}];
    else {
      const id = {node: 'a', duplicate: 'edge', empty: ' '}[fault];
      edges.set('bad', {id, fromNode: 'a', toNode: 'b'});
    }
    assert.equal(copyCards(canvas), false);
    assert.equal(duplicateCards(canvas), false);
    assert.equal(clipboard.size, 0);
    assert.deepEqual(calls, []);
  },
);

cardProperty(
  'a stale import index never selects an original card or skips the save',
  fc.boolean(),
  ({canvas, a, b, calls}, other) => {
    const nodes = new Map(canvas.nodes);
    canvas.nodes = nodes;
    canvas.importData = () => {
      calls.push('import');
      nodes.set('a2', other ? b : a);
    };
    assert.equal(duplicateCards(canvas), 'unconfirmed');
    assert.deepEqual(calls, saved);
  },
);

const outcome = fc.constantFrom(
  'none',
  'one',
  'no-edge',
  'rewired',
  'complete',
);
const result = fc.constantFrom('throw', 'empty', 'void', 'claimed');
const access = fc.constantFrom('map', 'models', 'selection');
cardProperty(
  'import success depends on stored nodes and directed edges, never the host return value',
  fc.tuple(outcome, result, access),
  ({canvas, selection, a, b, calls, edges}, [stored, reply, route]) => {
    selection.add(b);
    const insert = canvas.importData.bind(canvas);
    if (route === 'selection') delete canvas.edges;
    canvas.importData = (data, replace) => {
      if (stored !== 'none') {
        if (stored === 'one') data.nodes.pop();
        if (stored === 'one' || stored === 'no-edge') data.edges.length = 0;
        if (stored === 'rewired') data.edges[0].toNode = 'a2';
        insert(data, replace);
        if (route === 'models')
          canvas.edges = new Map(
            [...edges].map(([id, e]) => [id, {getData: () => e}]),
          );
      }
      if (reply === 'throw') fail();
      if (reply === 'claimed') return new Set([{...a, id: 'a2'}]);
      if (reply === 'empty') return new Set();
      return undefined;
    };
    const expected =
      stored === 'none' ? false : stored === 'complete' ? true : 'partial';
    assert.equal(duplicateCards(canvas), expected);
    assert.deepEqual(
      calls,
      stored === 'none'
        ? ['flush']
        : [...saved, stored === 'one' ? 'a2' : 'a2,b2'],
    );
  },
);

cardProperty(
  'a failed save or history update never retries the insertion or suppresses the other step',
  fc.boolean(),
  ({canvas, calls}, save) => {
    if (save) canvas.requestSave = fail;
    else
      canvas.requestPushHistory.run = () =>
        calls.length ? fail() : calls.push('flush');
    assert.equal(duplicateCards(canvas), 'unconfirmed');
    assert.deepEqual(calls, ['flush', 'import', save ? 'flush' : 'save', 'a2']);
  },
);
