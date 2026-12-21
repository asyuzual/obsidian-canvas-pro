import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import type {Point} from './text-anchor';
import assert from 'node:assert/strict';
import {CanvasInk} from './canvas-ink';
import {InkLayer} from './ink-layer';
import type {InkStroke} from './ink-store';

function fixture(scale = 1) {
  let target: HTMLElement | undefined;
  const children: HTMLElement[] = [];
  let probes = 0;
  let reads = 0;
  let scaleReads = 0;
  let changed: (nodes: HTMLElement[]) => void;
  // Preserve SVG parenting so a path can move between the two surfaces.
  class Svg {
    readonly children = new Set<Svg>();
    readonly dataset: {inkId?: string} = {};
    readonly points = {appendItem() {}};
    parentNode?: Svg;
    ownerSVGElement?: Svg;
    className = '';
    constructor(readonly tag: string) {}
    get ownerDocument(): unknown {
      return doc;
    }
    get firstChild(): Svg | null {
      return this.children.values().next().value ?? null;
    }
    getAttribute() {
      return null;
    }
    getScreenCTM() {
      if (this.tag === 'svg') scaleReads++;
      return {
        a: scale,
        d: 1,
        inverse() {
          return this;
        },
      };
    }
    createSVGPoint() {
      return {
        matrixTransform() {
          return this;
        },
      };
    }
    setAttribute(name: string, value: string) {
      if (name === 'class') this.className = value;
    }
    appendChild(child: Svg) {
      child.remove();
      this.children.add(child);
      child.parentNode = this;
      child.ownerSVGElement = this.tag === 'svg' ? this : this.ownerSVGElement;
      return child;
    }
    remove() {
      this.parentNode?.children.delete(this);
      this.parentNode = undefined;
    }
  }
  const root = new Svg('canvas');
  const doc = {
    defaultView: Object.assign(new EventTarget(), {
      AbortController,
      MutationObserver: class {
        constructor(callback: MutationCallback) {
          changed = nodes =>
            callback(
              [
                {
                  addedNodes: nodes,
                  removedNodes: [],
                } as unknown as MutationRecord,
              ],
              this as unknown as MutationObserver,
            );
        }
        observe() {}
        disconnect() {}
      },
    }),
    elementsFromPoint: () => {
      probes++;
      return target ? [target] : [];
    },
    createRange: () => ({
      selectNode() {},
      getBoundingClientRect: () => ({
        left: -100,
        right: 100,
        top: -100,
        bottom: 100,
      }),
    }),
    createElementNS: (_ns: string, tag: string) => new Svg(tag),
  };
  const canvasEl = {
    ownerDocument: doc,
    children,
    prepend: (svg: Svg) => root.appendChild(svg),
    appendChild: (svg: Svg) => root.appendChild(svg),
  } as unknown as HTMLElement;
  const nodes = new Map<string, {nodeEl: HTMLElement}>();
  const layer = new InkLayer(
    {
      canvasEl,
      nodes,
      getIntersectingNodes: () =>
        children.map(nodeEl => ({
          nodeEl,
          getBBox: () => ({minX: -100, minY: -100, maxX: 100, maxY: 100}),
        })),
    },
    () => {},
  );

  const add = (
    id: string,
    node = {
      parentElement: canvasEl,
      classList: {contains: (name: string) => name === 'canvas-node'},
      getElementsByTagName: () => ({item: () => null}),
      closest() {
        return this;
      },
      querySelector() {
        return null;
      },
    } as unknown as HTMLElement,
  ) => {
    children.push(node);
    nodes.set(id, {
      get nodeEl() {
        reads++;
        return node;
      },
    });
    return node;
  };
  return {
    add,
    canvasEl,
    layer,
    nodes,
    surfaces: root.children,
    ink(surface: 'world' | 'front') {
      return [...root.children]
        .filter(svg => svg.className === 'canvas-lod-ink-' + surface)
        .flatMap(svg =>
          [...svg.children].flatMap(group => [...group.children]),
        );
    },
    [Symbol.dispose]: () => layer.destroy(),
    aim(node: HTMLElement) {
      target = node;
    },
    notify(node: HTMLElement) {
      changed([node]);
    },
    probes: () => probes,
    reads: () => reads,
    scaleReads: () => scaleReads,
  };
}

function boardStroke(): InkStroke {
  return {
    id: 'line',
    width: 2,
    points: [
      [-150, 0],
      [150, 0],
    ],
  };
}

void test('a sparse crossing stays in front during preview and after saving', () => {
  const f = fixture();
  f.add('card');
  const stroke = boardStroke();
  f.layer.preview(stroke);
  assert.equal(f.ink('front')[0].tag, 'polyline');
  f.layer.finish(stroke);
  assert.equal(stroke.crossing, true);
  assert.equal(stroke.nodeId, undefined);
  f.layer.preview(null);
  assert.equal(f.surfaces.size, 1);
  f.layer.update(undefined, [stroke]);
  assert.deepEqual(
    f.ink('front').map(el => el.dataset.inkId),
    ['line'],
  );
  assert.equal(f.ink('world').length, 0);
  f.layer.destroy();
  assert.equal(f.surfaces.size, 0);
});

void test('the eraser reaches front ink over a card but never hidden board ink', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 72}),
      fc.integer({min: -100, max: 100}),
      (count, x) => {
        using f = fixture();
        f.aim(f.add('card'));
        const front = boardStroke();
        f.layer.finish(front);
        const hidden = Array.from({length: count}, (_, i) => ({
          ...boardStroke(),
          id: String(i),
        }));
        f.layer.show([front, ...hidden]);
        assert.equal(f.layer.hit(x, 0), front);
        f.layer.update(undefined, hidden);
        assert.equal(f.layer.hit(x, 0), undefined);
        assert.equal(f.ink('world').length, count);
        assert.equal(f.surfaces.size, 1);
      },
    ),
  ));

void test('unrelated updates reuse contour bounds, but changed points invalidate them', () =>
  check(
    fc.property(
      fc.integer({min: 32, max: 64}),
      fc.integer({min: 12, max: 60}),
      (count, y) => {
        using f = fixture();
        let reads = 0;
        const point: Point = [0, 0];
        Object.defineProperty(point, 1, {
          get() {
            reads++;
            return 0;
          },
        });
        const strokes: InkStroke[] = Array.from({length: count}, (_, i) => ({
          id: String(i),
          width: 2,
          points: [point, [50, 0]],
        }));
        f.layer.show(strokes);
        assert.equal(f.layer.hit(25, y), undefined);
        reads = 0;
        const moved: InkStroke = {
          ...strokes[0],
          points: [
            [0, y],
            [50, y],
          ],
        };
        f.layer.update(undefined, [moved, ...strokes.slice(1)]);
        assert.equal(f.layer.hit(25, y), moved);
        assert.equal(f.layer.hit(25, y + 12), undefined);
        assert.equal(reads, 0);
      },
    ),
  ));

void test('undo moves the same path back to the ordinary board layer', () => {
  using f = fixture();
  f.aim(f.add('card'));
  const original = boardStroke();
  const crossing = {...original, crossing: true as const};
  f.layer.show([crossing]);
  const path = f.ink('front')[0];
  assert.ok(path);
  f.layer.show([original]);
  assert.equal(f.ink('world')[0], path);
  assert.equal(f.surfaces.size, 1);
  assert.equal(f.layer.hit(0, 0), undefined);
  f.layer.show([crossing]);
  assert.equal(f.ink('front')[0], path);
  assert.equal(f.layer.hit(0, 0), crossing);
});

void test('one eraser tap removes only the top stroke, but dragging and a new tap still work', () =>
  check(
    fc.property(
      fc.integer({min: -199, max: 199}),
      fc.integer({min: 2, max: 30}),
      (jitter, distance) => {
        using f = fixture();
        const base = boardStroke();
        const top: InkStroke = {
          id: 'top',
          points: [
            [0, -30],
            [0, 30],
          ],
          width: 2,
          crossing: true,
        };
        f.layer.show([base, top]);
        const tap = f.layer.startEraser();
        assert.equal(tap(0, 0), top);
        f.layer.update(undefined, [base]);
        assert.equal(tap(jitter / 100, 0), undefined);
        assert.equal(tap(0, 0), undefined);
        const drag = f.layer.startEraser();
        assert.equal(drag(0, 0), base);
        f.layer.update(undefined, [top]);
        assert.equal(drag(0, distance), top);
        assert.equal(drag(0, distance), undefined);
      },
    ),
  ));

void test('a large crossing keeps regular paths indexed and both layers in draw order', () => {
  using f = fixture();
  let reads = 0;
  const small = Array.from({length: 2000}, (_, i) => ({
    ...boardStroke(),
    get id() {
      reads++;
      return String(i);
    },
  }));
  const diagonal: InkStroke = {
    id: 'large',
    points: [
      [-600, -600],
      [600, 600],
    ],
    width: 2,
    crossing: true,
  };
  f.layer.show([diagonal, ...small]);
  assert.equal(f.layer.hit(0, 0), diagonal);
  reads = 0;
  for (let i = 0; i < 100; i++)
    assert.equal(f.layer.hit(2000 + i, 2000), undefined);
  assert.equal(reads, 0);
  assert.equal(f.layer.hit(510, 510), diagonal);
  const newer = {...boardStroke(), crossing: true as const};
  f.layer.show([diagonal, newer, ...small]);
  assert.equal(f.layer.hit(0, 0), newer);
  f.layer.show([newer, diagonal, ...small]);
  assert.equal(f.layer.hit(0, 0), diagonal);
});

void test('a sweep across unmarked cards has linear owner lookups and no scale reads', () =>
  check(
    fc.property(fc.integer({min: 2, max: 512}), fc.nat(128), (n, repeats) => {
      using f = fixture();
      const nodes = Array.from({length: n}, (_, i) => f.add(String(i)));
      for (const [i, node] of nodes.entries()) {
        f.aim(node);
        assert.equal(f.layer.anchor(1, 2), String(i));
      }
      for (let i = 0; i < repeats; i++)
        assert.equal(f.layer.hit(1, 2), undefined);
      assert.ok(f.reads() <= 2 * n + repeats);
      assert.equal(f.scaleReads(), 0);
    }),
  ));

void test('recycled and replaced elements lose stale identities, only marked cards remount', () =>
  check(
    fc.property(
      fc.uniqueArray(fc.string(), {minLength: 3, maxLength: 12}),
      ids => {
        using f = fixture();
        let node = f.add(ids[0]);
        for (const id of ids) {
          f.nodes.clear();
          f.add(id, node);
          f.aim(node);
          assert.equal(f.layer.anchor(0, 0), id);
          const old = node;
          node = f.add(id);
          assert.equal(f.layer.anchor(0, 0), undefined);
          f.aim(node);
          assert.equal(f.layer.anchor(0, 0), id);
          const mark: InkStroke = {
            nodeId: id,
            id: 'mark',
            width: 2,
            points: [[0, 0]],
          };
          f.layer.update(id, [mark]);
          const before = f.reads();
          f.notify(node);
          assert.ok(f.reads() > before);
          f.layer.update(id, []);
          const erased = f.reads();
          f.notify(node);
          f.notify(old);
          assert.equal(f.reads(), erased);
          f.layer.show([]);
          assert.equal(f.layer.anchor(0, 0), id);
        }
      },
    ),
  ));

// Independent distance oracle using the dot product to select an endpoint
// and the cross product for a projection in the interior of the segment.
function touches({width, points}: InkStroke, [x, y]: Point, tolerance: number) {
  const radius = width / 2 + tolerance;
  return points.some(([bx, by], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const u = bx - ax;
    const v = by - ay;
    const dot = u * (x - ax) + v * (y - ay);
    if (dot <= 0) return Math.hypot(x - ax, y - ay) <= radius;
    if (dot >= u * u + v * v) return Math.hypot(x - bx, y - by) <= radius;
    return Math.abs(u * (y - ay) - v * (x - ax)) <= radius * Math.hypot(u, v);
  });
}

void test('spatial filtering agrees with a reverse scan across zoom, grid edges, reordering and erasure', () => {
  const offset = fc.integer({min: -250, max: 250});
  const geometry = fc.array(fc.tuple(offset, offset), {
    minLength: 1,
    maxLength: 6,
  });
  return check(
    fc.property(
      fc.array(geometry, {minLength: 32, maxLength: 70}),
      fc.constantFrom(0.05, 0.125, 0.5, 1, 2),
      fc.integer({min: -50, max: 50}),
      fc.boolean(),
      (paths, scale, cell, overflow) => {
        using f = fixture(scale);
        const base = cell * 192;
        const strokes: InkStroke[] = paths.map((path, i) => ({
          id: String(i),
          width: 1 + (i % 12),
          points: path.map(([x, y]) => [x + base, y]),
        }));
        if (overflow) strokes[0].points.push([1e7, 0]);
        strokes.push({...strokes[1], id: 'overlap'});
        let reads = 0;
        const sample = (p: Point, px = 7) => {
          const expected = strokes
            .slice()
            .reverse()
            .find(s => touches(s, p, px / scale));
          assert.equal(f.layer.hit(p[0], p[1], px), expected);
          assert.equal(f.scaleReads(), ++reads);
        };
        f.layer.show(strokes);
        sample(strokes[1].points[0]);
        sample([base, 0], 64 * scale);
        sample([base - 1, -192]);
        sample([base + 512, 512]);
        strokes.pop();
        strokes.reverse();
        f.layer.update(undefined, strokes);
        sample(strokes.at(-1)!.points[0]);
        f.layer.show([]);
        assert.equal(f.layer.hit(base, 0), undefined);
      },
    ),
  );
});

void test('a card shields world ink, while distant cards do not force a DOM hit test', () =>
  check(
    fc.property(
      fc.integer({min: -100, max: 100}),
      fc.integer({min: 1, max: 15}),
      (v, n) => {
        using f = fixture();
        const strokes: InkStroke[] = Array.from({length: 32}, (_, i) => ({
          id: String(i),
          points: [
            [v, v],
            [v + 384, v],
          ],
          width: 2,
        }));
        f.layer.show(strokes);
        const card = f.add('first');
        for (let i = 1; i < n; i++) f.add(String(i));
        assert.equal(f.layer.hit(v + 384, v), strokes[31]);
        assert.equal(f.probes(), n > 10 ? 1 : 0);
        f.aim(card);
        assert.equal(f.layer.hit(v, v), undefined);
        assert.equal(f.probes(), n > 10 ? 2 : 1);
      },
    ),
  ));

// Drive the same listeners as a real board, including the capture loss
// generated when the host releases the pointer during finalization.
function drawingFixture() {
  const f = fixture();
  f.layer.destroy();
  const win = f.canvasEl.ownerDocument.defaultView!;
  const host = Object.assign(new EventTarget(), {
    ownerDocument: f.canvasEl.ownerDocument,
    focus() {},
    contains: () => true,
    closest: () => null,
    classList: {toggle() {}, remove() {}},
    setPointerCapture() {},
    hasPointerCapture: () => true,
    releasePointerCapture() {
      send('lostpointercapture');
    },
  });
  // Node's EventTarget has no DOM tree. Dispatch straight to the listener.
  const wrapperEl = Object.assign(host, {
    parentElement: host,
  }) as unknown as HTMLElement;
  let saves = 0;
  const board = {
    canvasEl: f.canvasEl,
    getIntersectingNodes: () => [],
    wrapperEl,
    nodes: new Map<string, never>(),
    data: {} as Record<string, unknown>,
    view: {file: {}},
    readonly: false,
    history: {data: [{}]},
    requestPushHistory: {run() {}},
    pushHistory() {},
    getData() {
      return this.data;
    },
    requestSave() {
      saves++;
    },
    clear() {},
    importData() {},
  };
  function send(type: string, x = 0, id = 1) {
    const target = type === 'blur' ? win : host;
    target.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: id,
        clientX: x,
        clientY: x,
        button: 0,
        buttons: 1,
        isPrimary: true,
        key: 'Escape',
      }),
    );
  }
  const ink = new CanvasInk(board, message => assert.fail(message));
  ink.setTool('pen');
  return {
    board,
    send,
    saves: () => saves,
    paths: (surface: 'front' | 'world') => f.ink(surface),
    [Symbol.dispose]: () => ink.destroy(),
  };
}

void test('any order of pointer termination saves the last real samples exactly once', () =>
  check(
    fc.asyncProperty(
      fc.array(
        fc.constantFrom(
          'pointerup',
          'pointercancel',
          'lostpointercapture',
          'blur',
        ),
        {minLength: 1, maxLength: 9},
      ),
      async events => {
        using f = drawingFixture();
        f.send('pointerdown', 10);
        f.send('pointermove', 30);
        f.send('pointercancel', 0, 2);
        for (const type of events) f.send(type, type === 'pointerup' ? 50 : 0);
        assert.equal(f.saves(), 1);
        const block = f.board.data.canvasLodInk as {strokes: InkStroke[]};
        assert.equal(block.strokes.length, 1);
        const expected = events[0] === 'pointerup' ? [10, 30, 50] : [10, 30];
        assert.deepEqual(
          block.strokes[0].points,
          expected.map(x => [x, x]),
        );
        assert.equal(f.paths('front').length, 1);
        await Promise.resolve();
        assert.equal(f.paths('front').length, 0);
        assert.equal(f.paths('world')[0].dataset.inkId, block.strokes[0].id);
      },
    ),
  ));

void test('Escape, locking and switching files discard the draft even if capture is lost', () =>
  check(
    fc.property(
      fc.constantFrom('escape', 'lock', 'switch'),
      fc.constantFrom(
        'blur',
        'pointercancel',
        'lostpointercapture',
        'pointerup',
      ),
      (reason, event) => {
        using f = drawingFixture();
        f.send('pointerdown', 10);
        f.send('pointermove', 20);
        if (reason === 'escape') f.send('keydown');
        if (reason === 'lock') f.board.readonly = true;
        if (reason === 'switch') f.board.view.file = {};
        f.send(event);
        assert.equal(f.saves(), 0);
        assert.equal(f.paths('front').length, 0);
      },
    ),
  ));

void test('painting a saved stroke cannot clear the next in-progress preview', async () => {
  using f = drawingFixture();
  f.send('pointerdown', 10);
  f.send('pointerup', 20);
  f.send('pointerdown', 30, 2);
  f.send('pointermove', 40, 2);
  await Promise.resolve();
  assert.equal(f.paths('world').length, 1);
  assert.equal(f.paths('front').length, 1);
  f.send('pointerup', 50, 2);
  await Promise.resolve();
  assert.equal(f.paths('world').length, 2);
  assert.equal(f.paths('front').length, 0);
});
