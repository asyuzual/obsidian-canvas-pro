import {cardPreview} from './native-zoom';

/** Native zoomBy adds to the pending log2 zoom, rather than the scale
 * currently shown halfway through an animation. Its default origin is
 * the viewport centre, matching the + button in Canvas. */
interface ZoomableCanvas {
  canvasEl: HTMLElement;
  tZoom: number;
  zoomBy(delta: number): void;
}

export function canZoom(value: unknown): value is ZoomableCanvas {
  const canvas = value as Partial<ZoomableCanvas> | null;
  return (
    !!canvas?.canvasEl &&
    Number.isFinite(canvas.tZoom) &&
    typeof canvas.zoomBy === 'function'
  );
}

export function readingZoomDelta(targetZoom: number, bodyPx: number): number {
  const readablePx = 12;
  const scale = Math.min(
    2,
    readablePx / (Number.isFinite(bodyPx) && bodyPx > 0 ? bodyPx : 16),
  );
  return Math.max(0, Math.log2(scale) - targetZoom);
}

/** Read the visible body size so the zoom target follows the note font
 * preference and the canvas typography. */
export function zoomToReadableText(canvas: ZoomableCanvas, fallbackPx: number) {
  const layer = canvas.canvasEl;
  let smallest = Infinity;
  for (const node of Array.from(layer.children)) {
    if (!node.classList.contains('canvas-node')) continue;
    const preview = cardPreview(node);
    if (!preview?.clientWidth) continue;
    const body = preview.querySelector('p, li') ?? preview;
    const px = parseFloat(
      layer.ownerDocument.defaultView!.getComputedStyle(body).fontSize,
    );
    if (px > 0) smallest = Math.min(smallest, px);
  }
  const delta = readingZoomDelta(
    canvas.tZoom,
    Number.isFinite(smallest) ? smallest : fallbackPx,
  );
  if (delta > 0.001) canvas.zoomBy(delta);
}
