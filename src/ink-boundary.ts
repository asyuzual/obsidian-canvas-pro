import type {Point} from './text-anchor';

export interface InkBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

type Card = {getBBox(): InkBounds; nodeEl?: HTMLElement};
const axes = [0, 1] as const;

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

/** Query the board index once, then test the actual path between samples. */
export function crossesCard(
  points: readonly Point[],
  width: number,
  lookup: (box: InkBounds) => Iterable<Card>,
): boolean {
  if (!points.length) return false;
  const radius = width / 2;
  let [minX, minY] = points[0];
  let [maxX, maxY] = points[0];
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const nodes = lookup({
    minX: minX - radius,
    maxX: maxX + radius,
    minY: minY - radius,
    maxY: maxY + radius,
  });
  for (const node of nodes) {
    if (node.nodeEl?.classList.contains('canvas-node-group')) continue;
    const box = node.getBBox();
    let previous = points[0];
    for (const point of points) {
      if (intersects(previous, point, box, radius)) return true;
      previous = point;
    }
  }
  return false;
}
