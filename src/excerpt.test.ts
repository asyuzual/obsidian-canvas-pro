import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {addExcerpt} from './excerpt';
import {check} from './property';

type Box = {minX: number; minY: number; maxX: number; maxY: number};
type Data = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
};
type Edge = {
  id: string;
  fromNode: string;
  toNode: string;
  fromEnd: string;
  toEnd: string;
};

const axis = fc.integer({min: -2000, max: 2000}).map(n => n / 2);
const size = fc.integer({min: 60, max: 800});
const rect = fc.record({x: axis, y: axis, width: size, height: size});
const source = {
  id: 'source',
  type: 'text',
  x: 0,
  y: 0,
  width: 280,
  height: 180,
  text: '原文',
};

function fixture(original: Data[], insert = 'all') {
  const calls: string[] = [];
  const card = (data: Data) => ({
    getData: () => data,
    getBBox: () => ({
      minX: data.x,
      minY: data.y,
      maxX: data.x + data.width,
      maxY: data.y + data.height,
    }),
  });
  const nodes = new Map(original.map(n => [n.id, card(n)]));
  const edges = new Map<string, Edge>();
  const board = {
    readonly: false,
    wrapperEl: {
      isConnected: true,
      classList: {contains: () => false},
      focus: () => {},
    },
    nodes,
    edges,
    getIntersectingNodes(box: Box) {
      return [...nodes.values()].filter(item => {
        const b = item.getBBox();
        return (
          b.minX <= box.maxX &&
          box.minX <= b.maxX &&
          b.minY <= box.maxY &&
          box.minY <= b.maxY
        );
      });
    },
    requestSave: () => calls.push('save'),
    requestPushHistory: {run: () => calls.push('flush')},
    importData(data: {nodes: Data[]; edges: Edge[]}, replace: boolean) {
      calls.push(replace ? 'replace' : 'append');
      if (insert === 'none') return;
      for (const n of data.nodes) nodes.set(n.id, card(n));
      if (insert === 'all') for (const e of data.edges) edges.set(e.id, e);
    },
    selectOnly: (item: ReturnType<typeof card>) =>
      calls.push('select ' + item.getData().id),
  };
  return {board, calls};
}

void test('an excerpt adds one distinct card and one two-way edge without overlapping or rewriting originals', () =>
  check(
    fc.property(
      rect,
      fc.array(rect),
      fc.boolean(),
      fc.array(fc.string()),
      (position, others, file, lines) => {
        const originals = [
          {...source, ...position, type: file ? 'file' : 'text'},
          ...others.map((r, i) => ({
            ...source,
            ...r,
            id: String(i),
            type: 'group',
          })),
        ];
        const {board, calls} = fixture(structuredClone(originals));
        const text = ['保留这一句', ...lines].join('\r\n');
        assert.ok(addExcerpt(board, source.id, text));
        assert.deepEqual(
          [...board.nodes.values()].slice(0, -1).map(n => n.getData()),
          originals,
        );
        assert.equal(board.edges.size, 1);
        const [edge] = board.edges.values();
        assert.equal(edge.fromNode, source.id);
        assert.equal(edge.fromEnd, 'arrow');
        assert.equal(edge.toEnd, 'arrow');
        assert.ok(!board.nodes.has(edge.id));
        const quote = board.nodes.get(edge.toNode)!;
        const data = quote.getData();
        assert.equal(data.type, 'text');
        assert.equal(
          data.text
            .split('\n')
            .map(s => s.slice(2))
            .join('\n'),
          text.replace(/\r\n?/g, '\n'),
        );
        assert.ok(data.text.split('\n').every(s => s.startsWith('> ')));
        assert.deepEqual(board.getIntersectingNodes(quote.getBBox()), [quote]);
        assert.deepEqual(calls, [
          'flush',
          'append',
          'save',
          'flush',
          'select ' + data.id,
        ]);
      },
    ),
  ));

void test('stale, empty and non-writable excerpt actions make no changes', () => {
  for (const failure of [
    'missing',
    'blank',
    'locked',
    'detached',
    'ink',
    'group',
    'bounds',
  ]) {
    const {board, calls} = fixture([
      {
        ...source,
        type: failure === 'group' ? 'group' : 'text',
        x: failure === 'bounds' ? NaN : 0,
      },
    ]);
    board.readonly = failure === 'locked';
    board.wrapperEl.isConnected = failure !== 'detached';
    board.wrapperEl.classList.contains = () => failure === 'ink';
    assert.equal(
      addExcerpt(
        board,
        failure === 'missing' ? 'gone' : source.id,
        failure === 'blank' ? ' \n ' : 'text',
      ),
      false,
    );
    assert.deepEqual(calls, []);
  }
});

void test('missing or partial imports are never retried or reported as success', () => {
  for (const insert of ['none', 'partial']) {
    const {board, calls} = fixture([source], insert);
    assert.equal(addExcerpt(board, source.id, 'text'), false);
    assert.deepEqual(
      calls,
      insert === 'none'
        ? ['flush', 'append']
        : ['flush', 'append', 'save', 'flush'],
    );
  }
});
