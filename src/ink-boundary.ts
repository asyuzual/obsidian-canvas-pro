import type {Point} from './text-anchor';

export interface InkBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** The SVG origin is inside the border. Include the whole card and the
 * painted stroke radius, in the same unscaled coordinates as the ink. */
export function cardViewport(
  card: Pick<
    HTMLElement,
    'clientLeft' | 'clientTop' | 'offsetWidth' | 'offsetHeight'
  >,
  scrollX: number,
  scrollY: number,
): InkBounds {
  const minX = scrollX - card.clientLeft;
  const minY = scrollY - card.clientTop;
  return {
    minX,
    minY,
    maxX: minX + card.offsetWidth,
    maxY: minY + card.offsetHeight,
  };
}

export function visibleInk(box: InkBounds, viewport: InkBounds, width: number) {
  const radius = width / 2;
  return (
    box.maxX + radius >= viewport.minX &&
    box.maxY + radius >= viewport.minY &&
    box.minX - radius <= viewport.maxX &&
    box.minY - radius <= viewport.maxY
  );
}

type Card = {getBBox(): InkBounds; nodeEl?: HTMLElement};
const axes = [0, 1] as const;
const BLOCK = 32;

// Clip the segment's parameter interval to the card on both axes. Parallel
// segments (including single dots) must already lie inside that axis's span.
function intersects(a: Point, b: Point, box: InkBounds, radius: number) {
  let enter = 0;
  let exit = 1;
  for (const axis of axes) {
    const min = (axis === 0 ? box.minX : box.minY) - radius;
    const max = (axis === 0 ? box.maxX : box.maxY) + radius;
    const start = a[axis];
    const delta = b[axis] - start;
    if (!delta) {
      if (start < min || start > max) return false;
      continue;
    }
    const t1 = (min - start) / delta;
    const t2 = (max - start) / delta;
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
    if (enter > exit) return false;
  }
  return true;
}

// The first segment in each block starts at the previous block's last point.
// Include it in both the padded bounds and the exact intersection test.
function blockBounds(points: readonly Point[], start: number, radius: number) {
  const end = Math.min(start + BLOCK, points.length);
  let [minX, minY] = points[Math.max(0, start - 1)];
  let maxX = minX;
  let maxY = minY;
  for (let i = start; i < end; i++) {
    const [x, y] = points[i];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return {
    start,
    end,
    minX: minX - radius,
    maxX: maxX + radius,
    minY: minY - radius,
    maxY: maxY + radius,
  };
}

/** Query the board index once. A card inside a large circle can usually
 * be ruled out by the block bounds without testing a single segment. */
export function crossesCard(
  points: readonly Point[],
  width: number,
  lookup: (box: InkBounds) => Iterable<Card>,
): boolean {
  if (!points.length) return false;
  const radius = width / 2;
  const blocks = [blockBounds(points, 0, radius)];
  let {minX, maxX, minY, maxY} = blocks[0];
  for (let start = BLOCK; start < points.length; start += BLOCK) {
    const block = blockBounds(points, start, radius);
    blocks.push(block);
    minX = Math.min(minX, block.minX);
    maxX = Math.max(maxX, block.maxX);
    minY = Math.min(minY, block.minY);
    maxY = Math.max(maxY, block.maxY);
  }
  for (const node of lookup({minX, maxX, minY, maxY})) {
    if (node.nodeEl?.classList.contains('canvas-node-group')) continue;
    const box = node.getBBox();
    for (const block of blocks) {
      if (
        box.maxX < block.minX ||
        box.minX > block.maxX ||
        box.maxY < block.minY ||
        box.minY > block.maxY
      )
        continue;
      let previous = points[Math.max(0, block.start - 1)];
      for (let i = block.start; i < block.end; i++) {
        if (intersects(previous, points[i], box, radius)) return true;
        previous = points[i];
      }
    }
  }
  return false;
}
