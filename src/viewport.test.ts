import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseScale} from './viewport';

// Transforms copied from probe reports on Obsidian 1.15.1.
const layer =
  'translate(245px, 291.5px) scale(0.252895) translate(-1902.71px, 170.846px)';

void test('reads the scale from the layer transform', () => {
  assert.equal(parseScale(layer), 0.252895);
  assert.equal(parseScale('translate(1px, 2px)'), null);
  assert.equal(parseScale('scale(0)'), null);
});
