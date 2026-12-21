import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {cardViewport, crossesCard, visibleInk} from './ink-boundary';
import {check} from './property';
import type {Point} from './text-anchor';

const card = {getBBox: () => ({minX: 10, maxX: 20, minY: 10, maxY: 20})};
const hits = (width: number, ...points: Point[]) =>
  crossesCard(points, width, () => [card]);

void test('one padded lookup finds sparse crossings between samples', () => {
  const points: Point[] = [
    [-30, 4],
    [5, 25],
    [25, 5],
  ];
  let queries = 0;
  assert.ok(
    crossesCard(points, 3, box => {
      queries++;
      assert.deepEqual(box, {minX: -31.5, maxX: 26.5, minY: 2.5, maxY: 26.5});
      return new Set([card]);
    }),
  );
  assert.equal(queries, 1);
  assert.ok(hits(3, ...points.reverse()));
});

void test('empty corners and extensions of a segment do not touch a card', () => {
  assert.ok(!hits(2, [0, 0], [25, 0], [25, 25]));
  assert.ok(!hits(2, [0, 17], [17, 0]));
  assert.ok(!hits(2, [0, 15], [8, 15]));
});

void test('half the pen width counts on either axis and for dots', () => {
  assert.ok(hits(2, [25, 9], [0, 9]));
  assert.ok(hits(2, [21, 0], [21, 25]));
  assert.ok(!hits(1, [21, 0], [21, 25]));
  assert.ok(hits(2, [9, 15]));
  assert.ok(!hits(1, [9, 15]));
  assert.ok(!crossesCard([], 2, () => assert.fail('unexpected lookup')));
});

void test('groups do not hide a crossing of an actual card', () => {
  const group = {
    nodeEl: {
      classList: {contains: (name: string) => name === 'canvas-node-group'},
    } as unknown as HTMLElement,
    getBBox: () => assert.fail('unexpected group measurement'),
  };
  const path: Point[] = [
    [0, 15],
    [25, 15],
  ];
  assert.ok(!crossesCard(path, 2, () => [group]));
  assert.ok(crossesCard(path, 2, () => [group, card]));
});

void test('a segment between adjacent blocks retains the full stroke radius', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 8}),
      fc.integer({min: 1, max: 20}),
      (blocks, radius) => {
        const y = 10 - radius;
        const path = Array.from({length: blocks * 32}, (): Point => [-20, y]);
        path.push([50, y]);
        assert.ok(hits(radius * 2, ...path));
        assert.ok(!hits(radius * 2 - 1, ...path));
      },
    ),
  ));

void test('padded segment clipping agrees with a separating-axis oracle in either direction', () => {
  const coordinate = fc.integer({min: -120, max: 120});
  return check(
    fc.property(
      fc.array(fc.tuple(coordinate, coordinate), {
        minLength: 1,
        maxLength: 120,
      }),
      fc.integer({min: 1, max: 40}),
      (points, width) => {
        // A segment and a square can only be separated on X, on Y, or
        // normal to the segment. Test projections without dividing by length.
        const half = 5 + width / 2;
        const expected = points.some(([x, y], i) => {
          const [a, b] = points[Math.max(0, i - 1)];
          const dx = x - a;
          const dy = y - b;
          return (
            Math.min(x, a) <= 15 + half &&
            Math.max(x, a) >= 15 - half &&
            Math.min(y, b) <= 15 + half &&
            Math.max(y, b) >= 15 - half &&
            Math.abs(dx * (15 - b) - dy * (15 - a)) <=
              half * (Math.abs(dx) + Math.abs(dy))
          );
        });
        assert.equal(hits(width, ...points), expected);
        assert.equal(hits(width, ...points.slice().reverse()), expected);
      },
    ),
  );
});

void test('a large circle skips segment checks on cards inside it', () => {
  let reads = 0;
  const circle = Array.from({length: 2000}, (_, i): Point => {
    const angle = (2 * Math.PI * i) / 1999;
    const x = 5000 * Math.cos(angle);
    const point: Point = [x, 5000 * Math.sin(angle)];
    Object.defineProperty(point, 0, {
      get() {
        reads++;
        return x;
      },
    });
    return point;
  });
  const cards = Array.from({length: 5000}, (_, i) => {
    const x = (i % 100) * 20;
    const y = Math.floor(i / 100) * 20;
    return {getBBox: () => ({minX: x, maxX: x + 10, minY: y, maxY: y + 10})};
  });
  assert.ok(!crossesCard(circle, 2, () => cards));
  assert.ok(reads < circle.length * 2);
});

void test('a stroke touching any card border stays visible until scrolled clear', () =>
  check(
    fc.property(
      fc.integer({min: 0, max: 12000}),
      fc.integer({min: 0, max: 12000}),
      fc.integer({min: 0, max: 8}),
      fc.integer({min: 0, max: 8}),
      fc.integer({min: 1, max: 80}),
      fc.integer({min: 0, max: 3}),
      (x, y, left, top, thickness, side) => {
        const card = {
          clientLeft: left,
          clientTop: top,
          offsetWidth: 300,
          offsetHeight: 160,
        };
        const view = cardViewport(card, x, y);
        const radius = thickness / 8;
        const [dx, dy] = [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ][side];
        const cx = x - left + 150 + dx * (150 + radius);
        const cy = y - top + 80 + dy * (80 + radius);
        const stroke = {
          minX: Math.min(cx, cx + dx * 75),
          maxX: Math.max(cx, cx + dx * 75),
          minY: Math.min(cy, cy + dy * 75),
          maxY: Math.max(cy, cy + dy * 75),
        };
        assert.ok(visibleInk(stroke, view, 2 * radius));
        assert.ok(
          !visibleInk(stroke, cardViewport(card, x - dx, y - dy), 2 * radius),
        );
      },
    ),
  ));
