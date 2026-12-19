type Rect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;
type Size = Pick<DOMRectReadOnly, 'width' | 'height'>;

// Project only visible lines out of the scaled editor iframe. A range can
// extend far past the bottom of a scrolling card or into a neighboring pane.
export function visibleSelection(
  rows: ArrayLike<Rect>,
  frame: Rect,
  viewport: Rect,
  scaleX: number,
  scaleY: number,
) {
  const x = frame.left;
  const y = frame.top;
  const minX = Math.max(x, viewport.left);
  const minY = Math.max(y, viewport.top);
  const maxX = Math.min(frame.right, viewport.right);
  const maxY = Math.min(frame.bottom, viewport.bottom);
  if (maxX <= minX || maxY <= minY) return;
  const text = {
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity,
  };
  for (let i = 0, n = rows.length; i < n; i++) {
    const r = rows[i];
    const top = Math.max(minY, y + r.top * scaleY);
    const bottom = Math.min(maxY, y + r.bottom * scaleY);
    if (!(bottom > top)) continue;
    const left = Math.max(minX, x + r.left * scaleX);
    const right = Math.min(maxX, x + r.right * scaleX);
    if (!(right > left)) continue;
    text.left = Math.min(text.left, left);
    text.right = Math.max(text.right, right);
    text.top = Math.min(text.top, top);
    text.bottom = Math.max(text.bottom, bottom);
  }
  return text.left < text.right ? text : undefined;
}

const gap = 8;
function clamp(value: number, start: number, end: number) {
  const inset = Math.max(0, Math.min(6, (end - start) / 2));
  return Math.max(start + inset, Math.min(value, end - inset));
}

function overlaps(left: number, top: number, {width, height}: Size, r: Rect) {
  return (
    left < r.right + gap &&
    left + width + gap > r.left &&
    top < r.bottom + gap &&
    top + height + gap > r.top
  );
}

/** Try above, then below the visible selection. In a tight pane, also
 * consider the edges of nearby controls. Never move the native menu. */
export function selectionPosition(
  viewport: Rect,
  size: Size,
  text: Rect,
  controls: readonly Rect[],
) {
  const {width, height} = size;
  const xs = [
    (text.left + text.right - width) / 2,
    text.left - width - gap,
    text.right + gap,
  ];
  const above = text.top - height - gap;
  const below = text.bottom + gap;
  const edges: number[] = [];
  for (const rect of controls) {
    xs.push(rect.left - width - gap, rect.right + gap);
    edges.push(rect.top - height - gap, rect.bottom + gap);
  }
  // A distant sidebar must not pull the toolbar away from the card.
  const distance = (y: number) =>
    Math.min(Math.abs(y - above), Math.abs(y - below));
  const ys = [above, below, ...edges.sort((a, b) => distance(a) - distance(b))];

  let fallback: {left: number; top: number} | undefined;
  for (const x of xs) {
    const left = clamp(x, viewport.left, viewport.right - width);
    for (const y of ys) {
      const top = clamp(y, viewport.top, viewport.bottom - height);
      if (controls.some(r => overlaps(left, top, size, r))) continue;
      // A selection can fill the pane. Prefer covering part of the text
      // to covering the card's Delete button.
      const pos = {left: left - viewport.left, top: top - viewport.top};
      if (!overlaps(left, top, size, text)) return pos;
      fallback ??= pos;
    }
  }
  return fallback;
}
