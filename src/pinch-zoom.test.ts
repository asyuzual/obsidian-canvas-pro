import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {check} from './property';
import {installPinchZoom, pinchDelta} from './pinch-zoom';

function tick(deltaY: number, options: Partial<WheelEventInit> = {}) {
  return Object.assign(new Event('wheel', {cancelable: true}), {
    ctrlKey: true,
    deltaMode: 0,
    deltaX: 0,
    deltaY,
    clientX: 20,
    clientY: 10,
    ...options,
  }) as WheelEvent;
}

void test('the same pinch split over different ticks has the same scale and inverse', () =>
  check(
    fc.property(
      fc.array(fc.integer({min: -2000, max: 2000}), {
        minLength: 1,
        maxLength: 50,
      }),
      samples => {
        const pixels = samples.reduce((a, b) => a + b, 0) / 100;
        const total = samples.reduce(
          (z, dy) => z + pinchDelta(tick(dy / 100)),
          0,
        );
        assert.ok(Math.abs(2 ** total / Math.exp(-pixels / 100) - 1) < 1e-12);
        assert.ok(Math.abs(total + pinchDelta(tick(-pixels))) < 1e-12);
      },
    ),
  ));

function surface() {
  return Object.assign(new EventTarget(), {
    ownerDocument: {defaultView: new EventTarget()},
  }) as unknown as HTMLElement;
}

function board() {
  return {
    isDragging: false,
    options: {defaultWheelBehavior: 'pan'},
    tZoom: 0,
    origins: [] as {x: number; y: number}[],
    domPosFromClient: ({x, y}: {x: number; y: number}) => ({
      x: x - 10,
      y: y - 20,
    }),
    zoomBy(delta: number, origin: {x: number; y: number}) {
      this.tZoom += delta;
      this.origins.push(origin);
    },
  };
}

void test('editor and outer events use the same pointer at arbitrary frame scales', () => {
  check(
    fc.property(
      fc.integer({min: 1, max: 300}),
      fc.integer({min: 1, max: 300}),
      (width, height) => {
        const canvas = board();
        const wrapper = surface();
        const root = surface();
        const pinch = installPinchZoom(canvas, wrapper)!;
        const frame = {
          offsetWidth: 100,
          offsetHeight: 100,
          clientLeft: 1,
          clientTop: 2,
          getBoundingClientRect: () => ({left: 28, top: 73, width, height}),
        } as HTMLIFrameElement;
        const stop = pinch.attach(root, frame);
        assert.equal(root.dispatchEvent(tick(1)), false);
        assert.equal(
          wrapper.dispatchEvent(
            tick(-1, {
              clientX: 28 + (21 * width) / 100,
              clientY: 73 + (12 * height) / 100,
            }),
          ),
          false,
        );
        assert.equal(canvas.origins.length, 2);
        assert.deepEqual(canvas.origins.pop(), canvas.origins.pop());
        assert.equal(canvas.tZoom, 0);
        stop();
        assert.ok(root.dispatchEvent(tick(1)));
        assert.equal(canvas.origins.length, 0);
        pinch.destroy();
        assert.ok(wrapper.dispatchEvent(tick(-0.1)));
        assert.equal(canvas.origins.length, 0);
      },
    ),
  );
});

void test('ordinary scrolling, modified wheels, smart zoom and unavailable hosts fall through', () => {
  const root = surface();
  const canvas = board();
  assert.equal(installPinchZoom({}, root), null);
  const pinch = installPinchZoom(canvas, root)!;
  for (const event of [
    tick(0),
    tick(NaN),
    tick(Infinity),
    tick(3, {ctrlKey: false}),
    tick(3, {deltaX: 2}),
    tick(4, {deltaMode: 1}),
    tick(4, {deltaMode: 2}),
    tick(1, {metaKey: true}),
    tick(1, {altKey: true}),
    tick(1, {shiftKey: true}),
    new Event('wheel'),
  ]) {
    assert.ok(root.dispatchEvent(event));
  }
  const taken = tick(2);
  taken.preventDefault();
  root.dispatchEvent(taken);
  canvas.options.defaultWheelBehavior = 'zoom';
  assert.ok(root.dispatchEvent(tick(-3)));
  canvas.options.defaultWheelBehavior = 'pan';
  canvas.isDragging = true;
  assert.ok(root.dispatchEvent(tick(3)));
  canvas.isDragging = false;
  const win = root.ownerDocument.defaultView!;
  win.dispatchEvent(Object.assign(new Event('keydown'), {ctrlKey: true}));
  assert.ok(root.dispatchEvent(tick(-2)));
  assert.equal(canvas.origins.length, 0);
  win.dispatchEvent(new Event('blur'));
  assert.equal(root.dispatchEvent(tick(-0.01)), false);
  assert.deepEqual(canvas.origins, [{x: 10, y: -10}]);
  pinch.destroy();
});
