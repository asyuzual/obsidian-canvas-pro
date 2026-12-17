import assert from 'node:assert/strict';
import {test} from 'node:test';
import {crossesCard} from './ink-boundary';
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
