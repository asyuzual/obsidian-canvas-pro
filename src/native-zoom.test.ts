import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isNativeCanvas, keepNativeContent} from './native-zoom';

class Canvas {
  threshold = -1.7;
  frames = 0;
  classes = new Set<string>();
  canvasEl = {
    classList: {
      add: (name: string) => this.classes.add(name),
      remove: (name: string) => this.classes.delete(name),
    },
  } as unknown as HTMLElement;

  get zoomBreakpoint() {
    return this.threshold;
  }

  requestFrame() {
    this.frames++;
  }
}

void test('keeps visible native content at every zoom and restores the live host setting', () => {
  const canvas = new Canvas();
  const other = new Canvas();
  const restore = keepNativeContent(canvas);
  assert.ok(restore);
  assert.ok(canvas.classes.has('canvas-lod-proportional'));
  for (const scale of [0.0625, 0.15, 0.16, 0.4, 0.78, 0.99]) {
    assert.ok(Math.log2(scale) > canvas.zoomBreakpoint);
  }
  assert.equal(other.zoomBreakpoint, -1.7);
  canvas.threshold = -2;
  restore();
  assert.equal(canvas.zoomBreakpoint, -2);
  assert.equal(canvas.classes.size, 0);
  assert.equal(canvas.frames, 2);
});

void test('restores a previous instance override, and respects a later override', () => {
  const canvas = new Canvas();
  const original = {value: -3, writable: true, configurable: true};
  Object.defineProperty(canvas, 'zoomBreakpoint', original);
  keepNativeContent(canvas)?.();
  assert.deepEqual(Object.getOwnPropertyDescriptor(canvas, 'zoomBreakpoint'), {
    ...original,
    enumerable: false,
  });
  const restore = keepNativeContent(canvas);
  Object.defineProperty(canvas, 'zoomBreakpoint', {value: -4});
  restore?.();
  assert.equal(canvas.zoomBreakpoint, -4);
});

void test('leaves unsupported canvases alone', () => {
  assert.equal(isNativeCanvas({}), false);
  const canvas = new Canvas();
  assert.equal(isNativeCanvas(canvas), true);
  Object.defineProperty(canvas, 'zoomBreakpoint', {
    value: -2,
    configurable: false,
  });
  assert.equal(keepNativeContent(canvas), null);
  assert.equal(canvas.frames, 0);
});

void test('a failed first repaint rolls back zoom and its CSS class', () => {
  const canvas = new Canvas();
  canvas.requestFrame = () => {
    if (++canvas.frames === 1) throw new Error('not ready');
  };
  assert.throws(() => keepNativeContent(canvas), /not ready/);
  assert.equal(canvas.zoomBreakpoint, -1.7);
  assert.equal(
    Object.prototype.hasOwnProperty.call(canvas, 'zoomBreakpoint'),
    false,
  );
  assert.equal(canvas.classes.size, 0);
});

void test('repeated cleanup does not remove a newer session’s zoom', () => {
  const canvas = new Canvas();
  const stop = keepNativeContent(canvas)!;
  stop();
  const next = keepNativeContent(canvas)!;
  stop();
  assert.equal(canvas.zoomBreakpoint, -Infinity);
  assert.ok(canvas.classes.has('canvas-lod-proportional'));
  next();
});
