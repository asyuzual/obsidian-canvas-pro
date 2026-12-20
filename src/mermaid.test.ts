import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {edgeTone, pastelTone, roundedDiamond} from './mermaid';

void test('pastel class colors keep their roles across different shapes', () => {
  assert.equal(pastelTone('rgb(220, 235, 255)'), 'blue');
  assert.equal(pastelTone('rgb(255, 240, 194)'), 'honey');
  assert.equal(pastelTone('rgb(201, 244, 216)'), 'mint');
  assert.equal(pastelTone('rgb(255, 209, 204)'), 'rose');
  for (const raw of [
    '',
    'none',
    'var(--ink)',
    'rgba(200, 240, 255, 0.5)',
    'url(#a)',
    'rgb(51, 102, 0)',
    'rgb(255, 255, 255)',
  ])
    assert.equal(pastelTone(raw), undefined);
});

void test('never remap dark, saturated, or nearly neutral colors', () => {
  const channel = fc.integer({min: 0, max: 255});
  check(
    fc.property(channel, channel, channel, (r, g, b) => {
      const hi = Math.max(r, g, b);
      const lo = Math.min(r, g, b);
      if (lo < 145 || hi < 200 || hi - lo < 12)
        assert.equal(
          pastelTone('rgb(' + [r, g, b].join(', ') + ')'),
          undefined,
        );
    }),
  );
});

void test('edge and label colors use only an unambiguous target', () => {
  const ids = new Map([
    ['a', 'mint'],
    ['b_c', 'blue'],
    ['c', 'honey'],
  ]);
  assert.equal(edgeTone('L_a_b_c_0', ids), 'blue');
  ids.set('a_b', 'violet');
  assert.equal(edgeTone('L_a_b_c_0', ids), undefined);
  ids.set('b_c', '');
  assert.equal(edgeTone('L_a_b_c_0', ids), undefined);
  assert.equal(edgeTone('L_missing_c_0', ids), undefined);
  assert.equal(edgeTone('author-edge', ids), undefined);
});

void test('underscores and parallel edge indices do not change the endpoint', () => {
  check(
    fc.property(fc.nat(), fc.nat(), fc.nat(), (a, b, i) => {
      const from = 'from_' + a;
      const to = 'to_' + b;
      const ids = new Map([
        [from, 'honey'],
        [to, 'mint'],
      ]);
      assert.equal(edgeTone('L_' + from + '_' + to + '_' + i, ids), 'mint');
    }),
  );
});

void test('rounded decisions retain all four connection points and bounds', () => {
  const size = fc.integer({min: 1, max: 5000});
  check(
    fc.property(size, size, fc.integer(), fc.integer(), (w, h, x, y) => {
      const corners = [
        {x, y: y - h},
        {x: x + w, y},
        {x, y: y + h},
        {x: x - w, y},
      ];
      const points = roundedDiamond(corners)
        ?.split(' ')
        .map(p => p.split(',').map(Number));
      assert.ok(points);
      for (const tip of corners)
        assert.ok(points.some(([x, y]) => x === tip.x && y === tip.y));
      for (const [px, py] of points)
        assert.ok(Math.abs(px - x) <= w && Math.abs(py - y) <= h);
    }),
  );
  assert.equal(roundedDiamond([]), undefined);
});
