import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type {DrawingStoreHost} from './drawing-host';
import {
  baseStyle,
  translated,
  type CanvasLine,
  type LineTextAnchor,
} from './line-geometry';
import {LineStore} from './line-store';
import {LineText, projectLine, textCard} from './line-text';
import {check} from './property';
import {CardTextLayout, type Point} from './text-anchor';

// Two lines of text with a bend in the margin. Moving only the second
// paragraph must leave the underline and the arrow's tail where they were.
function layout(x = 0, y = 0, gap = 0) {
  const nodes = [{data: '输入和输出共用同一张位图'}, {data: 'poll'}];
  const iter = nodes.values();
  let row = 0;
  let start = 0;
  let end = 0;
  function rect() {
    const left = 20 + 10 * start;
    const top = row ? 180 + gap : 20;
    const width = (end - start) * 10;
    return {
      left,
      top,
      width,
      height: 20,
      right: left + width,
      bottom: top + 20,
    };
  }
  const root = {
    ownerDocument: {
      createRange: () => ({
        setStart(node: (typeof nodes)[number], i: number) {
          row = nodes.indexOf(node);
          start = i;
        },
        setEnd(_node: unknown, i: number) {
          end = i;
        },
        getBoundingClientRect: rect,
        getClientRects: () => [rect()],
      }),
      createTreeWalker: () => ({nextNode: () => iter.next().value}),
    },
  } as unknown as HTMLElement;
  return new CardTextLayout(root, (u, v) => [x + u, y + v]);
}
const arrow: CanvasLine = {
  ...baseStyle,
  id: 'purple',
  points: [
    [15, 30],
    [-32, 110],
    [12, 190],
  ],
  end: 'arrow',
};
const pink: CanvasLine = {
  ...baseStyle,
  id: 'pink',
  points: [
    [141, 45],
    [18, 43],
  ],
};
const text = layout();
const underline = {node: 'card', start: text.captureUnderline(pink.points)!};
const ends: LineTextAnchor = {
  node: 'card',
  start: text.captureEndpoint(arrow.points[0])!,
  end: text.captureEndpoint(arrow.points[2])!,
};
const shift = fc.integer({min: -8192, max: 8192});

void test('editor reflow, scrolling and card movement preserve offsets and split endpoint displacement across bends', () => {
  assert.equal(underline.start.quote, '输入和输出共用同一张位图');
  assert.ok(ends.start && ends.end);
  check(
    fc.property(
      shift,
      shift,
      fc.integer({min: -100, max: 1024}),
      (x, y, gap) => {
        const next = layout(x, y, gap);
        const offset = ([a, b]: Point, index: number) => [
          a + x,
          b + y + (index * gap) / 2,
        ];
        assert.deepEqual(projectLine(next, arrow, ends), [
          arrow.points.map(offset),
        ]);
        assert.deepEqual(projectLine(next, pink, underline), [
          pink.points.map(p => offset(p, 0)),
        ]);
        assert.deepEqual(projectLine(text, arrow, ends), [arrow.points]);
        assert.equal(
          translated({...arrow, textAnchor: ends}, [x, y]).textAnchor,
          undefined,
        );
      },
    ),
  );
});

void test('only unpinned paths with both ends on a single card qualify; no full board scan', () => {
  check(
    fc.property(shift, shift, (x, y) => {
      const card = {
        id: 'target',
        getBBox: () => ({minX: x, maxX: x + 300, minY: y, maxY: y + 205}),
      };
      const nearby = [card];
      const host = {
        nodes: {get: () => assert.fail('read unrelated card')},
        getIntersectingNodes: () => nearby,
      };
      const line = translated(arrow, [x, y]);
      assert.equal(textCard(host, line), 'target');
      assert.equal(
        textCard(host, {...line, from: {node: 'other', u: 1, v: 0}}),
        undefined,
      );
      assert.equal(textCard(host, translated(line, [0, 17])), undefined);
      assert.equal(
        textCard(host, translated({...arrow, end: 'none'}, [x, y])),
        undefined,
      );
      nearby.push({...card, id: 'overlapping'});
      assert.equal(textCard(host, line), undefined);
    }),
  );
});

function pane(file: object, save: () => void): DrawingStoreHost {
  return {
    data: {
      canvasProLines: {version: 1, lines: [pink, arrow], extra: 'preserve'},
    },
    view: {file},
    nodes: new Map([['card', {}]]),
    history: {data: [{}]},
    readonly: false,
    requestPushHistory: {run() {}},
    pushHistory() {},
    importData() {},
    getData() {
      return this.data;
    },
    requestSave() {
      save();
      this.data = {...this.data};
    },
  };
}

void test('legacy recognition is read-only until a real save, retries failures and mirrors only unchanged lines', () => {
  const file = {};
  let fail = true;
  const a = pane(file, () => {
    if (fail) throw new Error('save failed');
  });
  const b = pane(file, () => assert.fail('unexpected peer save'));
  const source = new LineStore(a, () => {});
  const peer = new LineStore(b, () => {});
  try {
    const original = a.data;
    const save = a.requestSave;
    source.remember(arrow, ends);
    source.remember(pink, underline);
    assert.equal(a.data, original);
    assert.throws(
      () => source.commit(undefined, {...pink, id: 'extra'}),
      /save failed/,
    );
    assert.equal(a.data, original);
    assert.deepEqual(peer.all(), [pink, arrow]);
    fail = false;
    const changed = {...arrow, width: 6};
    b.data = {canvasProLines: {version: 1, lines: [pink, changed]}};
    a.requestSave();
    assert.deepEqual(source.all(), [
      {...pink, textAnchor: underline},
      {...arrow, textAnchor: ends},
    ]);
    assert.deepEqual(peer.all(), [{...pink, textAnchor: underline}, changed]);
    assert.equal((a.data.canvasProLines as {extra: string}).extra, 'preserve');
    assert.equal(a.requestSave, save);
  } finally {
    source.destroy();
    peer.destroy();
  }
});

void test('no pending annotation may cross files, attach to a replaced line or write to a locked view', () => {
  for (const change of ['file', 'edit', 'lock', 'missing']) {
    const a = pane({}, () => {});
    const store = new LineStore(a, () => {});
    try {
      store.remember(arrow, ends);
      if (change === 'file') a.view.file = {};
      if (change === 'edit')
        a.data = {canvasProLines: {version: 1, lines: [{...arrow, width: 7}]}};
      if (change === 'lock') a.readonly = true;
      if (change === 'missing') a.nodes = new Map();
      a.requestSave();
      assert.ok(store.all()?.every(line => !line.textAnchor));
    } finally {
      store.destroy();
    }
  }
});

void test('pending imports share one frame and can be cancelled before the index exists', () => {
  let lookups = 0;
  let ready = false;
  const frames = new Map<number, () => void>();
  let count = 0;
  const win = {
    requestAnimationFrame(fn: () => void) {
      frames.set(++count, fn);
      return count;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
  };
  const board = {
    nodes: new Map(),
    getIntersectingNodes() {
      assert.ok(ready);
      lookups++;
      return [];
    },
  };
  const svg = {ownerDocument: {defaultView: win}} as unknown as SVGSVGElement;
  const tracker = new LineText(
    board,
    svg,
    () => {},
    () => {},
  );
  tracker.update(undefined, pink);
  tracker.update(undefined, arrow);
  tracker.update(pink);
  assert.equal(count, 1);
  assert.equal(lookups, 0);
  ready = true;
  frames.get(1)!();
  frames.clear();
  assert.equal(lookups, 1);
  tracker.update(undefined, pink);
  tracker.destroy();
  assert.equal(frames.size, 0);
});

void test('embedded files and intentionally detached copies never supply quotes', () => {
  const embedded = {
    id: 'file',
    getData: () => ({type: 'file'}),
    getBBox: () => ({minX: 0, minY: 0, maxX: 300, maxY: 220}),
  };
  let calls = 0;
  const board = {
    nodes: new Map(),
    getIntersectingNodes: () => {
      calls++;
      return [embedded];
    },
  };
  assert.equal(textCard(board, pink), undefined);
  const tracker = new LineText(
    board,
    {} as SVGSVGElement,
    () => {},
    () => {},
  );
  const copy = {...arrow, textAnchor: null};
  assert.equal(tracker.prepare(undefined, copy), copy);
  tracker.update(undefined, copy);
  assert.equal(calls, 1);
  tracker.destroy();
});
