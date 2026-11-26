import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canZoom, readingZoomDelta} from './readable-zoom';

void test('zooming the lecture overview makes 16px body text 12 screen pixels', () => {
  const prior = Math.log2(0.21);
  const delta = readingZoomDelta(prior, 16);
  assert.equal(readingZoomDelta(prior, 0), delta);
  assert.ok(Math.abs(2 ** (prior + delta) * 16 - 12) < 1e-9);
});

void test('repeating the command during animation does not add to its target', () => {
  assert.equal(readingZoomDelta(Math.log2(0.75), 16), 0);
  assert.equal(readingZoomDelta(Math.log2(1), 16), 0);
  assert.equal(readingZoomDelta(Math.log2(0.5), 48), 0);
});

void test('honours the native maximum zoom and rejects partial host APIs', () => {
  assert.equal(readingZoomDelta(0, 4), 1);
  assert.equal(canZoom({canvasEl: {}, zoomBy() {}}), false);
  assert.equal(canZoom(null), false);
});
