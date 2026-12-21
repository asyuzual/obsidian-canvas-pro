import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  baseStyle,
  add,
  delta,
  distance,
  segments,
  midpoint,
  pathData,
  headPath,
  constrain,
  nearestAnchor,
  resolveLine,
  translated,
  maxPoints,
  type CanvasLine,
} from './line-geometry';
import type {InkCanvas} from './ink-store';
import {editLines, readLines, validLine, LineStore} from './line-store';
import type {Point} from './text-anchor';

const coordinate = fc.integer({min: -10000, max: 10000});
const point = fc.tuple(coordinate, coordinate);
const knots = fc.array(point, {minLength: 2, maxLength: 12});
const line = (points: Point[]): CanvasLine => ({
  ...baseStyle,
  id: 'a',
  points,
  end: 'arrow',
});
function near(a: Point, b: Point) {
  assert.ok(distance(a, b) < 1e-7);
}

void test('smooth segments pass through every knot and share a tangent on both sides', () =>
  check(
    fc.property(knots, points => {
      const parts = segments(line(points));
      assert.equal(parts.length, points.length - 1);
      for (const [i, part] of parts.entries()) {
        near(part.a, points[i]);
        near(part.d, points[i + 1]);
        if (i) near(delta(part.b, part.a), delta(part.a, parts[i - 1].c));
        const half = (a: Point, b: Point): Point => [
          (a[0] + b[0]) / 2,
          (a[1] + b[1]) / 2,
        ];
        const ab = half(part.a, part.b);
        const bc = half(part.b, part.c);
        const cd = half(part.c, part.d);
        near(midpoint(part), half(half(ab, bc), half(bc, cd)));
      }
    }),
  ));

void test('swapping endpoints and their manual handles reverses the same path', () =>
  check(
    fc.property(
      knots,
      point,
      point,
      fc.boolean(),
      (points, tail, tip, smooth) => {
        const parts = segments({...line(points), tail, tip, smooth});
        const reverse = segments({
          ...line([...points].reverse()),
          tail: tip,
          tip: tail,
          smooth,
        }).reverse();
        for (const [i, p] of parts.entries()) {
          near(p.a, reverse[i].d);
          near(p.b, reverse[i].c);
          near(p.c, reverse[i].b);
          near(midpoint(p), midpoint(reverse[i]));
        }
        if (smooth) {
          near(parts[0].b, add(points[0], tail));
          near(parts[parts.length - 1].c, add(points[points.length - 1], tip));
        }
      },
    ),
  ));

void test('coincident bends and zero-length handles never generate invalid SVG coordinates', () =>
  check(
    fc.property(point, point, (a, b) => {
      const parts = segments({...line([a, a, b, b, a]), tip: [0, 0]});
      for (const k of ['arrow', 'triangle', 'bar', 'dot', 'none'] as const) {
        assert.doesNotMatch(headPath(k, a, a, b, 3), /NaN|Infinity/);
      }
      assert.doesNotMatch(pathData(parts, 2), /NaN|Infinity/);
      const p = constrain(a, b);
      assert.ok(p[0] === a[0] || p[1] === a[1]);
      near(p, constrain(a, p));
    }),
  ));

void test('snaps stay on the same edge after resizing, while moving a whole line frees both ends', () =>
  check(
    fc.property(
      point,
      point,
      fc.integer({min: 5, max: 500}),
      ([x, y], shift, w) => {
        const box = {minX: x, minY: y, maxX: x + w, maxY: y + 100};
        const card = {id: 'card', getBBox: () => box};
        assert.equal(nearestAnchor([x - 17, y], 16, [card]), undefined);
        const hit = nearestAnchor([x - 4, y + 25], 16, [card]);
        assert.ok(hit);
        near(hit.point, [x, y + 25]);
        const bound = {
          ...line([hit.point, [x + 5, y], hit.point]),
          from: hit.anchor,
          to: hit.anchor,
        };
        const moved = resolveLine(bound, () => ({
          ...box,
          minX: x - 70,
          maxY: y + 200,
        }));
        near(moved.points[0], [x - 70, y + 50]);
        near(moved.points[1], [x - 65, y + 25]);
        assert.deepEqual(
          resolveLine(bound, () => undefined),
          bound,
        );
        const free = translated(moved, shift);
        assert.ok(!free.from && !free.to);
        assert.equal(
          resolveLine(free, () => box),
          free,
        );
        near(free.points[0], add(moved.points[0], shift));
        near(bound.points[0], hit.point);
      },
    ),
  ));

void test('line edits preserve unrelated data, reject stale writes and leave undo snapshots intact', () =>
  check(
    fc.property(knots, point, (points, by) => {
      const data = {nodes: [{id: 'b'}], canvasLodInk: {version: 1}, z: by};
      const first = line(points);
      const next = {...translated(first, by), width: 5};
      const added = editLines(data, undefined, first);
      assert.ok(added);
      assert.equal(editLines(added, undefined, first), undefined);
      const edited = editLines(added, structuredClone(first), next);
      assert.ok(edited);
      assert.equal(edited.nodes, data.nodes);
      assert.deepEqual(readLines(added), [first]);
      assert.deepEqual(readLines(edited), [next]);
      assert.equal(editLines(edited, first), undefined);
      assert.deepEqual(editLines(edited, next), data);
      assert.equal(editLines(data, first, next), undefined);
    }),
  ));

void test('unknown line formats, duplicate identifiers and invalid points are never overwritten', () =>
  check(
    fc.property(knots, points => {
      const shape = line(points);
      for (const block of [
        {version: 2, lines: [shape]},
        {version: 1, lines: [shape, shape]},
        {version: 1, lines: [{...shape, points: [points[0], [NaN, 1]]}]},
      ]) {
        assert.equal(
          editLines({canvasProLines: block}, undefined, {
            ...shape,
            id: 'other',
          }),
          undefined,
        );
      }
      assert.ok(!validLine({...shape, from: {node: 'b', u: 0.2, v: 0.3}}));
      assert.ok(
        !validLine({
          ...shape,
          points: Array<Point>(maxPoints + 1).fill(points[0]),
        }),
      );
    }),
  ));

void test('a failed save leaves the original data and sibling panes intact', () =>
  check(
    fc.property(knots, points => {
      const file = {};
      const board = (): InkCanvas => ({
        view: {file},
        data: {other: 'preserve'},
        readonly: false,
        nodes: new Map(),
        history: {data: []},
        pushHistory(snapshot) {
          this.history.data.push(snapshot);
        },
        getData() {
          return this.data;
        },
        requestPushHistory: {run() {}},
        requestSave() {},
        importData() {},
        clear() {},
      });
      const a = board();
      const b = board();
      const source = new LineStore(a, () => {});
      let changes = 0;
      const peer = new LineStore(b, () => {
        changes++;
      });
      try {
        const shape = line(points);
        const previous = a.data;
        a.requestSave = () => {
          throw new Error('test save failure');
        };
        assert.throws(
          () => source.commit(undefined, shape),
          /test save failure/,
        );
        assert.equal(a.data, previous);
        assert.deepEqual(peer.all(), []);
        assert.equal(changes, 0);
        a.requestSave = () => {};
        assert.ok(source.commit(undefined, shape));
        assert.deepEqual(peer.all(), [shape]);
        assert.equal(changes, 1);
        b.view.file = {};
        assert.ok(source.commit(shape));
        assert.deepEqual(peer.all(), [shape]);
        assert.equal(changes, 1);
      } finally {
        source.destroy();
        peer.destroy();
      }
    }),
  ));

void test('a single drag creates a continuous arc through the pointer and keeps exact endpoints', () =>
  check(
    fc.property(point, point, point, (a, b, c) => {
      const shape = {...line([a, b, c]), arc: true as const};
      const [first, last] = segments(shape);
      near(first.a, a);
      near(first.d, b);
      near(last.a, b);
      near(last.d, c);
      near(delta(b, first.c), delta(last.b, b));
      for (const offset of [-3, 0, 3]) {
        const path = pathData([first, last], offset);
        assert.equal(path, pathData(segments(structuredClone(shape)), offset));
        assert.ok(path.startsWith('M' + a.join(' ') + ' C'));
        assert.ok(path.endsWith(' ' + c.join(' ')));
        assert.doesNotMatch(path, /NaN|Infinity/);
      }
    }),
  ));
