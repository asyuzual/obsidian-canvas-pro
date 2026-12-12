import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {isNativeCanvas, keepNativeContent} from './native-zoom';
import {check} from './property';

const key = 'zoomBreakpoint';
const style = 'canvas-lod-proportional';
const threshold = fc.double({min: -20, max: 20, noNaN: true});
const scale = fc.double({
  min: Number.MIN_VALUE,
  noNaN: true,
  noDefaultInfinity: true,
});

function fixture(value = -1.7, fail = false) {
  const frames: number[] = [];
  const classes = new Set<string>();
  const classList = {
    add: classes.add.bind(classes),
    remove: classes.delete.bind(classes),
  };
  const host = {
    threshold: value,
    get zoomBreakpoint() {
      return this.threshold;
    },
    canvasEl: {classList} as unknown as HTMLElement,
    requestFrame() {
      frames.push(this.zoomBreakpoint);
      if (fail && frames.length === 1) throw Error('not ready');
    },
  };
  const canvas = Object.create(host) as typeof host;
  const descriptor = () => Object.getOwnPropertyDescriptor(canvas, key);
  return {canvas, frames, classes, descriptor};
}

void test('positive scales retain content and stale cleanup leaves a newer session intact', () => {
  check(
    fc.property(scale, threshold, fc.nat(8), (ratio, next, repeats) => {
      const {canvas, classes, frames} = fixture();
      const other = fixture();
      const old = keepNativeContent(canvas)!;
      assert.ok(classes.has(style));
      assert.ok(Math.log2(ratio) > canvas.zoomBreakpoint);
      assert.equal(other.canvas.zoomBreakpoint, -1.7);
      canvas.threshold = next;
      old();
      assert.deepEqual(frames, [-Infinity, next]);
      assert.equal(classes.size, 0);
      const stop = keepNativeContent(canvas)!;
      for (let i = 0; i <= repeats; i++) old();
      assert.equal(canvas.zoomBreakpoint, -Infinity);
      assert.ok(classes.has(style));
      stop();
      assert.deepEqual(frames, [-Infinity, next, -Infinity, next]);
    }),
  );
});

void test('restore the original instance descriptor unless a later patch owns it', () => {
  const options = fc.record({
    enumerable: fc.boolean(),
    writable: fc.boolean(),
    value: threshold,
  });
  check(
    fc.property(options, fc.boolean(), threshold, (flags, getter, next) => {
      const {canvas, descriptor} = fixture();
      const original = {...flags, configurable: true};
      Object.defineProperty(canvas, key, original);
      keepNativeContent(canvas)!();
      assert.deepEqual(descriptor(), original);
      const restore = keepNativeContent(canvas)!;
      const patch = getter ? {get: () => next} : {value: next};
      Object.defineProperty(canvas, key, patch);
      const latest = descriptor();
      restore();
      assert.deepEqual(descriptor(), latest);
      assert.equal(canvas.zoomBreakpoint, next);
    }),
  );
});

void test('missing fields and immutable canvases are unsupported without side effects', () => {
  const fields = ['zoomBreakpoint', 'canvasEl', 'requestFrame'];
  const omissions = fc.subarray(fields, {minLength: 1});
  check(
    fc.property(omissions, fc.boolean(), threshold, (missing, own, value) => {
      const {canvas, frames, classes} = fixture(value);
      assert.ok(isNativeCanvas(canvas));
      const partial = Object.create(canvas) as typeof canvas;
      for (const name of missing)
        Object.defineProperty(partial, name, {value: undefined});
      assert.equal(isNativeCanvas(partial), false);
      if (own) Object.defineProperty(canvas, key, {value});
      else Object.preventExtensions(canvas);
      assert.equal(keepNativeContent(canvas), null);
      assert.equal(canvas.zoomBreakpoint, value);
      assert.equal(frames.length + classes.size, 0);
    }),
  );
});

void test('failed first repaint rolls back class and descriptor before repainting', () => {
  check(
    fc.property(threshold, fc.boolean(), (value, own) => {
      const {canvas, frames, classes, descriptor} = fixture(value, true);
      if (own) Object.defineProperty(canvas, key, {value, configurable: true});
      const original = descriptor();
      assert.throws(() => keepNativeContent(canvas), /not ready/);
      assert.deepEqual(descriptor(), original);
      assert.deepEqual(frames, [-Infinity, value]);
      assert.equal(classes.size, 0);
    }),
  );
});
