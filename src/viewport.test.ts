import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseScale, parseTranslate, rectKey} from './viewport';

// Transforms copied from probe reports on Obsidian 1.15.1.
const layer =
  'translate(245px, 291.5px) scale(0.252895) translate(-1902.71px, 170.846px)';

void test('reads the scale from the layer transform', () => {
  assert.equal(parseScale(layer), 0.252895);
  assert.equal(parseScale('translate(1px, 2px)'), null);
  assert.equal(parseScale('scale(0)'), null);
});

void test('reads a node position', () => {
  assert.deepEqual(parseTranslate('translate(400px, -640px)'), {
    x: 400,
    y: -640,
  });
  assert.deepEqual(parseTranslate(layer), {x: 245, y: 291.5});
  assert.equal(parseTranslate('none'), null);
});

void test('matches DOM and file rects despite float noise', () => {
  assert.equal(
    rectKey({x: 400, y: -640, width: 2300, height: 230}),
    rectKey({x: 400.0001, y: -639.9999, width: 2300, height: 230}),
  );
});
