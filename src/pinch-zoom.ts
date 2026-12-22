import {attempt} from './lifecycle';

interface Point {
  x: number;
  y: number;
}

interface PinchCanvas {
  options?: {defaultWheelBehavior?: string};
  isDragging?: boolean;
  tZoom: number;
  domPosFromClient(point: Point): Point;
  zoomBy(delta: number, center: Point): void;
  pauseAnimation?: number;
  finishViewportAnimation?: boolean;
}

// Chromium's macOS pinch ticks encode scale as exp(-deltaY / 100).
// Canvas adds log2(scale). Keep fractional ticks, including the first one.
export function pinchDelta(event: WheelEvent) {
  if (
    !event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    event.defaultPrevented ||
    !event.cancelable ||
    event.deltaMode !== 0 ||
    event.deltaX !== 0 ||
    !Number.isFinite(event.deltaY)
  )
    return 0;
  return -event.deltaY / (100 * Math.LN2);
}

function clientPoint(event: WheelEvent, frame?: HTMLIFrameElement) {
  const {clientX: x, clientY: y} = event;
  if (!frame) return {x, y};
  const rect = frame.getBoundingClientRect();
  if (!rect.width || !rect.height || !frame.offsetWidth || !frame.offsetHeight)
    return;
  return {
    x: rect.left + ((x + frame.clientLeft) * rect.width) / frame.offsetWidth,
    y: rect.top + ((y + frame.clientTop) * rect.height) / frame.offsetHeight,
  };
}

const controls =
  '.canvas-card-menu,.canvas-controls,.canvas-menu,.canvas-lod-crumbs,.canvas-lod-margin-panel,.cp-line-bar';

function listen(
  canvas: PinchCanvas,
  root: HTMLElement,
  frame?: HTMLIFrameElement,
) {
  // Pinch sets ctrlKey without pressing Control. Leave actual Ctrl+wheel
  // shortcuts to Obsidian, even when focus is outside the card.
  const win = root.ownerDocument.defaultView!;
  let control = false;
  const key = (event: KeyboardEvent) => {
    control = event.ctrlKey;
  };
  const blur = () => {
    control = false;
  };
  const wheel = (event: WheelEvent) => {
    const delta = pinchDelta(event);
    if (!delta || control) return;
    attempt('pinch zoom', () => {
      if (canvas.isDragging || canvas.options?.defaultWheelBehavior === 'zoom')
        return;
      if (!frame && (event.target as Element | null)?.closest?.(controls))
        return;
      const point = clientPoint(event, frame);
      if (!point || !Number.isFinite(canvas.tZoom)) return;
      const origin = canvas.domPosFromClient(point);
      if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return;
      canvas.zoomBy(delta, origin);
      event.preventDefault();
      // Reuse the host's frame scheduling and zoom limits.
      if ('finishViewportAnimation' in canvas)
        canvas.finishViewportAnimation = true;
      if ('pauseAnimation' in canvas) canvas.pauseAnimation = Date.now() + 200;
    });
  };
  const capture = {capture: true};
  win.addEventListener('keydown', key, capture);
  win.addEventListener('keyup', key, capture);
  win.addEventListener('blur', blur);
  root.addEventListener('wheel', wheel, {capture: true, passive: false});
  return () => {
    root.removeEventListener('wheel', wheel, capture);
    win.removeEventListener('keydown', key, capture);
    win.removeEventListener('keyup', key, capture);
    win.removeEventListener('blur', blur);
  };
}

export function installPinchZoom(value: unknown, wrapper: HTMLElement) {
  const canvas = value as PinchCanvas | undefined;
  if (
    typeof canvas?.zoomBy !== 'function' ||
    typeof canvas.domPosFromClient !== 'function'
  )
    return null;
  return {
    destroy: listen(canvas, wrapper),
    attach: (root: HTMLElement, frame: HTMLIFrameElement) =>
      listen(canvas, root, frame),
  };
}
