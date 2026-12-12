import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {check} from './property';
import {canZoom, readingZoomDelta} from './readable-zoom';

void test('readable zoom never shrinks, stops at the target and respects native limits', () =>
  check(
    fc.property(
      fc.double({min: -16, max: 1, noNaN: true}),
      fc.double({min: 0.25, max: 256, noNaN: true}),
      (z, px) => {
        const next = z + readingZoomDelta(z, px);
        assert.ok(next >= z && next <= 1 + 1e-12);
        assert.ok(
          Math.abs(2 ** next - Math.max(2 ** z, Math.min(2, 12 / px))) < 1e-12,
        );
        assert.ok(readingZoomDelta(next, px) < 1e-12);
        for (const bad of [0, -px, NaN, Infinity, -Infinity]) {
          assert.equal(readingZoomDelta(z, bad), readingZoomDelta(z, 16));
        }
        const canvas = {canvasEl: {}, zoomBy() {}, tZoom: z};
        assert.equal(canZoom(canvas), true);
        for (const missing of [
          null,
          {...canvas, zoomBy: undefined},
          {...canvas, tZoom: NaN},
          {...canvas, canvasEl: null},
        ])
          assert.equal(canZoom(missing), false);
      },
    ),
  ));
