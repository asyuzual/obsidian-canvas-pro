import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import fc from 'fast-check';
import {CanvasLines, type LineSelection} from './canvas-lines';
import {baseStyle, type CanvasLine, resolveLine} from './line-geometry';
import {LineScene} from './line-scene';
import {LineStore} from './line-store';
import {check} from './property';

function line(id: string, node?: string): CanvasLine {
  return {
    ...baseStyle,
    id,
    points: [
      [0, 0],
      [150, 30],
    ],
    from: node ? {node, u: 1, v: 0.5} : undefined,
  };
}

function card(x: number) {
  return {
    nodeEl: {},
    getBBox: () => ({minX: x, minY: 0, maxX: x + 100, maxY: 40}),
  };
}

// Use the real import, selection and storage paths. The SVG brush and
// native callbacks are the only parts that need a browser.
function fixture(t: TestContext) {
  const rendered = new Map<string, CanvasLine>();
  const paint = t.mock.method(
    LineScene.prototype,
    'paint',
    (shape: CanvasLine) => rendered.set(shape.id, shape),
  );
  t.mock.method(LineScene.prototype, 'remove', (id: string) =>
    rendered.delete(id),
  );
  t.mock.method(LineScene.prototype, 'handles', () => {});
  const watched = new Set<object>();
  let observations = 0;
  const pending: Array<{target: object}> = [];
  class Observer {
    observe(el: object) {
      if (el !== host) {
        watched.add(el);
        observations++;
      }
    }
    disconnect() {
      watched.clear();
    }
    takeRecords() {
      return pending.splice(0);
    }
  }
  const win = {
    AbortController,
    MutationObserver: Observer,
    addEventListener() {},
  };
  let focus = 'editor';
  const doc = {
    defaultView: win,
    createElementNS: () => ({
      ownerDocument: doc,
      setAttribute() {},
      appendChild() {},
      remove() {},
      getScreenCTM: () => ({a: 1}),
    }),
  };
  const host = {
    ownerDocument: doc,
    parentElement: {addEventListener() {}},
    appendChild() {},
    focus() {
      focus = 'canvas';
    },
    matches: () => false,
    classList: {toggle() {}},
  } as unknown as HTMLElement;
  const nodes = new Map([
    ['a', card(10)],
    ['b', card(20)],
  ]);
  const board = {
    data: {
      canvasProLines: {version: 1, lines: [line('one', 'a'), line('two', 'b')]},
    },
    view: {file: {}},
    nodes,
    readonly: false,
    history: {data: [{}]},
    wrapperEl: host,
    canvasEl: host,
    requestPushHistory: {run() {}},
    pushHistory() {},
    getData() {
      return this.data;
    },
    requestSave() {},
    importData(input: unknown, replace: boolean) {
      return {input, replace};
    },
  };
  const lines = new CanvasLines(board, msg => assert.fail(msg));
  t.after(() => lines.destroy());
  let toolbar: LineSelection | undefined;
  let renders = 0;
  lines.onSelection = state => {
    toolbar = state;
    renders++;
  };
  const select = () => lines['select'](board.data.canvasProLines.lines[0]);
  return {
    board,
    lines,
    select,
    rendered,
    watched,
    pending,
    paint,
    counts: () => ({renders, observations}),
    editor: () => {
      focus = 'editor';
    },
    focus: () => focus,
    toolbar: () => toolbar,
  };
}

void test('a peer changing a different line cannot divert input or rebuild the toolbar', t => {
  const view = fixture(t);
  view.select();
  const old = view.toolbar();
  view.editor();
  const peer = new LineStore({...view.board}, () => {});
  try {
    const other = peer.all()![1];
    assert.ok(peer.commit(other, {...other, width: 5}));
    assert.equal(view.rendered.get('two')?.width, 5);
    assert.equal(view.focus(), 'editor');
    assert.equal(view.toolbar(), old);
  } finally {
    peer.destroy();
  }
});

void test('passive updates preserve focus, stable controls and the newest geometry', async t => {
  const view = fixture(t);
  const {board} = view;
  view.select();
  view.editor();
  const bar = view.toolbar();
  const shape = {
    ...line('one', 'a'),
    points: [
      [8, 9],
      [320, 41],
    ],
  } satisfies CanvasLine;
  board.data.canvasProLines.lines[0] = shape;
  board.importData({}, true);
  await Promise.resolve();
  assert.equal(view.toolbar(), bar);
  assert.equal(view.focus(), 'editor');
  bar!.change({width: 8});
  assert.deepEqual(board.data.canvasProLines.lines[0], {...shape, width: 8});
  view.editor();
  const stale = view.toolbar();
  board.data.canvasProLines.lines[0] = {...shape, width: 5};
  board.importData({}, true);
  await Promise.resolve();
  assert.equal(view.toolbar()?.style.width, 5);
  assert.equal(view.focus(), 'editor');
  stale!.change({width: 2});
  assert.equal(board.data.canvasProLines.lines[0].width, 5);
  board.data.canvasProLines.lines.shift();
  board.importData({}, true);
  await Promise.resolve();
  assert.equal(view.toolbar(), undefined);
  assert.equal(view.focus(), 'editor');
});

void test('unrelated imports do no geometry, binding or toolbar work', async t => {
  const view = fixture(t);
  view.select();
  view.editor();
  const before = view.counts();
  const {board, paint} = view;
  await check(
    fc.asyncProperty(
      fc.array(fc.integer({min: 0, max: 999}), {minLength: 1, maxLength: 16}),
      async ids => {
        paint.mock.resetCalls();
        for (const id of ids)
          board.importData({nodes: [{id: String(id)}]}, false);
        await Promise.resolve();
        assert.equal(paint.mock.callCount(), 0);
        assert.deepEqual(view.counts(), before);
        assert.equal(view.focus(), 'editor');
      },
    ),
  );
});

void test('batched card imports match full geometry and update only the affected lines', async t => {
  const view = fixture(t);
  const {board, paint} = view;
  const {nodes} = board;
  const rows = board.data.canvasProLines.lines;
  rows.push({...line('both', 'a'), to: {node: 'b', u: 0, v: 1}}, line('free'));
  board.importData({}, true);
  await Promise.resolve();
  const change = fc.record({
    id: fc.constantFrom('a', 'b', 'c'),
    x: fc.integer({min: -900, max: 900}),
    kind: fc.constantFrom('move', 'swap', 'remove', 'replace', 'unknown'),
  });
  await check(
    fc.asyncProperty(
      fc.array(change, {minLength: 1, maxLength: 12}),
      async edits => {
        paint.mock.resetCalls();
        let full = false;
        const touched = new Set<string>();
        for (const {id, x, kind} of edits) {
          touched.add(id);
          const old = nodes.get(id);
          if (kind === 'remove') nodes.delete(id);
          else if (kind === 'move' && old) old.getBBox = card(x).getBBox;
          else nodes.set(id, card(x));
          if (kind === 'replace' || kind === 'unknown') full = true;
          board.importData(
            kind === 'unknown' ? {nodes: [{}]} : {nodes: [{id}]},
            kind === 'replace',
          );
        }
        await Promise.resolve();
        const expected = new Set<object>();
        let affected = 0;
        for (const row of rows) {
          const anchors = [row.from, row.to];
          if (anchors.some(a => a && (full || touched.has(a.node)))) affected++;
          for (const a of anchors) {
            const el = a && nodes.get(a.node)?.nodeEl;
            if (el) expected.add(el);
          }
          assert.deepEqual(
            view.rendered.get(row.id),
            resolveLine(row, id => nodes.get(id)?.getBBox()),
          );
        }
        assert.equal(paint.mock.callCount(), affected);
        assert.equal(view.watched.size, expected.size);
        for (const el of expected) assert.ok(view.watched.has(el));
      },
    ),
  );
});

void test('line edits, rebinding and deletion keep passive selection and target identities consistent', async t => {
  const view = fixture(t);
  const {board} = view;
  const nodes = board.nodes;
  const anchor = fc.constantFrom('a', 'b', undefined);
  const action = fc.record({
    from: anchor,
    to: anchor,
    width: fc.integer({min: 1, max: 8}),
    x: fc.integer({min: -50, max: 50}),
    remove: fc.boolean(),
  });
  await check(
    fc.asyncProperty(
      fc.array(action, {minLength: 1, maxLength: 12}),
      async actions => {
        board.data.canvasProLines.lines = [line('one', 'a')];
        board.importData({}, true);
        await Promise.resolve();
        view.select();
        view.editor();
        let selected = true;
        for (const {from, to, width, x, remove} of actions) {
          const old = view.toolbar();
          const next = line('one', from);
          next.width = width;
          next.points[0][0] = x;
          if (to) next.to = {node: to, u: 0, v: 1};
          board.data.canvasProLines.lines = remove ? [] : [next];
          board.importData({nodes: []}, false);
          await Promise.resolve();
          if (remove) selected = false;
          assert.equal(view.focus(), 'editor');
          assert.equal(
            view.toolbar()?.style.width,
            selected ? width : undefined,
          );
          if (selected && old?.style.width === width)
            assert.equal(view.toolbar(), old);
          for (const [id, node] of nodes)
            assert.equal(
              view.watched.has(node.nodeEl),
              !remove && (from === id || to === id),
            );
          assert.deepEqual(
            view.rendered.get('one'),
            remove
              ? undefined
              : resolveLine(next, id => nodes.get(id)?.getBBox()),
          );
        }
      },
    ),
  );
});

void test('disconnect preserves queued moves and a same-size replacement drops the old selection', async t => {
  const view = fixture(t);
  const {board} = view;
  view.select();
  view.editor();
  const b = board.nodes.get('b')!;
  b.getBBox = card(320).getBBox;
  view.pending.push({target: b.nodeEl});
  board.data.canvasProLines.lines[0] = line('replacement');
  board.importData({nodes: []}, false);
  await Promise.resolve();
  assert.equal(view.rendered.get('two')?.points[0][0], 420);
  assert.equal(view.rendered.has('one'), false);
  assert.equal(view.rendered.has('replacement'), true);
  assert.equal(view.toolbar(), undefined);
  assert.equal(view.focus(), 'editor');
});

void test('a burst produces one refresh with all changed IDs, or a full refresh if uncertain', async () => {
  const board = {
    view: {file: {}},
    data: {},
    nodes: new Map<string, never>(),
    readonly: false,
    history: {data: []},
    getData() {
      return this.data;
    },
    requestSave() {},
    pushHistory() {},
    requestPushHistory: {run() {}},
    importData(data: unknown, replace: boolean) {
      return {data, replace};
    },
  };
  await check(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          fc.string({minLength: 1, maxLength: 4}),
          fc.constant(null),
          fc.constant(undefined),
        ),
        {minLength: 1, maxLength: 15},
      ),
      fc.boolean(),
      async (changes, close) => {
        const seen: Array<ReadonlySet<string> | undefined> = [];
        const store = new LineStore(board, ids => seen.push(ids));
        try {
          for (const id of changes)
            board.importData(
              id === null ? {} : {nodes: [{id}]},
              id === undefined,
            );
          if (close) store.destroy();
          await Promise.resolve();
          const expected = changes.some(x => typeof x !== 'string')
            ? undefined
            : new Set(changes);
          assert.deepEqual(seen, close ? [] : [expected]);
        } finally {
          store.destroy();
        }
      },
    ),
  );
});
