import type {Point, TextAnchor} from './text-anchor';
import type {InkBounds} from './ink-boundary';

export type End = 'none' | 'arrow' | 'triangle' | 'dot' | 'bar';
export type LineTool = 'arrow' | 'line';
export interface LineStyle {
  color: string;
  width: number;
  dash: 'solid' | 'dash' | 'dot';
  smooth: boolean;
  sketch: boolean;
  start: End;
  end: End;
}
export interface Anchor {
  node: string;
  u: number;
  v: number;
}
export interface LineTextAnchor {
  node: string;
  start: TextAnchor;
  // A single phrase describes an underline. An arrow has two independent ends.
  end?: TextAnchor;
}
export interface CanvasLine extends LineStyle {
  id: string;
  points: Point[];
  arc?: true;
  // Absent on 0.1.6 lines. Retain their original brush and tangents on load.
  sketchSeed?: number;
  from?: Anchor;
  to?: Anchor;
  textAnchor?: LineTextAnchor | null;
  // Bézier handles are relative to their endpoint, so moving the endpoint
  // doesn't change a user-defined tangent.
  tail?: Point;
  tip?: Point;
}
export const baseStyle: LineStyle = {
  color: 'auto',
  width: 3,
  dash: 'solid',
  smooth: true,
  sketch: false,
  start: 'none',
  end: 'none',
};
export const maxPoints = 256;
export function add(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1]];
}
export function delta(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1]];
}
export function mul(a: Point, t: number): Point {
  return [a[0] * t, a[1] * t];
}
export function length(a: Point) {
  return Math.hypot(...a);
}
export function distance(a: Point, b: Point) {
  return length(delta(a, b));
}
export function constrain(origin: Point, p: Point): Point {
  return Math.abs(p[0] - origin[0]) >= Math.abs(p[1] - origin[1])
    ? [p[0], origin[1]]
    : [origin[0], p[1]];
}

function project(box: InkBounds, a: Anchor): Point {
  return [
    box.minX + (box.maxX - box.minX) * a.u,
    box.minY + (box.maxY - box.minY) * a.v,
  ];
}

// A snap stores the exact position on a side, not a screen pixel or the
// nearest corner. Both resizing and moving the underlying card are supported.
export function nearestAnchor(
  at: Point,
  radius: number,
  cards: Iterable<{id?: string; getBBox(): InkBounds}>,
) {
  let best: {point: Point; anchor: Anchor; box: InkBounds} | undefined;
  for (const node of cards) {
    if (typeof node.id !== 'string' || !node.id) continue;
    const box = node.getBBox();
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    if (!(w > 0 && h > 0)) continue;
    const u = Math.min(1, Math.max(0, (at[0] - box.minX) / w));
    const v = Math.min(1, Math.max(0, (at[1] - box.minY) / h));
    for (const [x, y] of [
      [0, v],
      [1, v],
      [u, 0],
      [u, 1],
    ]) {
      const anchor = {node: node.id, u: x, v: y};
      const point = project(box, anchor);
      const d = distance(point, at);
      if (d <= radius) {
        best = {point, anchor, box};
        radius = d;
      }
    }
  }
  return best;
}

export function resolveLine(
  line: CanvasLine,
  box: (node: string) => InkBounds | undefined,
): CanvasLine {
  if (!line.from && !line.to) return line;
  const last = line.points.length - 1;
  const offset = (anchor: Anchor | undefined, p: Point): Point => {
    const bounds = anchor && box(anchor.node);
    return bounds ? delta(project(bounds, anchor), p) : [0, 0];
  };
  const a = offset(line.from, line.points[0]);
  const b = offset(line.to, line.points[last]);
  return shiftEndpoints(line, a, b);
}

/** Distribute endpoint motion over the bends without changing the stroke. */
export function shiftEndpoints(
  line: CanvasLine,
  a: Point,
  b: Point,
): CanvasLine {
  const last = line.points.length - 1;
  const points = line.points.map((p, i) =>
    add(p, add(mul(a, 1 - i / last), mul(b, i / last))),
  );
  return {...line, points};
}

export function translated(line: CanvasLine, by: Point): CanvasLine {
  const moved = {...line, points: line.points.map(p => add(p, by))};
  delete moved.from;
  delete moved.to;
  delete moved.textAnchor;
  return moved;
}

export interface Segment {
  a: Point;
  b: Point;
  c: Point;
  d: Point;
}
// Tangents follow the adjacent knots, with length limited by the shorter
// chord. This prevents large loops when two bends are very close together.
export function segments(line: CanvasLine) {
  const {points, tail, tip, smooth} = line;
  const last = points.length - 1;
  // A single bend is the point the user dragged, not an off-curve handle.
  // Split a quadratic through it at t=1/2, then express the halves as cubics.
  const arc =
    line.arc &&
    last === 2 &&
    Math.min(distance(points[0], points[1]), distance(points[1], points[2])) >
      distance(points[0], points[2]) / 4
      ? delta(mul(points[1], 2), mul(add(points[0], points[2]), 0.5))
      : undefined;
  // Excalidraw repeats the end knots of a smooth stroke.
  const factor = line.sketchSeed && !arc ? 1 / 6 : 1 / 3;
  const tangent = (i: number): Point => {
    const p = points[i];
    if (i === 0) return mul(delta(arc ?? points[1], p), factor);
    if (i === last) return mul(delta(p, arc ?? points[i - 1]), factor);
    const v = delta(points[i + 1], points[i - 1]);
    if (arc) return mul(v, 1 / 6);
    const bound =
      Math.min(distance(p, points[i - 1]), distance(p, points[i + 1])) / 2;
    return mul(v, Math.min(1 / 6, bound / (length(v) || 1)));
  };
  const result: Segment[] = [];
  for (let i = 0; i < last; i++) {
    const a = points[i];
    const d = points[i + 1];
    const b = smooth ? add(a, i === 0 && tail ? tail : tangent(i)) : a;
    const c = smooth
      ? i + 1 === last && tip
        ? add(d, tip)
        : delta(d, tangent(i + 1))
      : d;
    result.push({a, b, c, d});
  }
  return result;
}
export function midpoint({a, b, c, d}: Segment) {
  return mul(add(add(a, d), mul(add(b, c), 3)), 1 / 8);
}

export function pathData(parts: Segment[], rough = 0) {
  let path = 'M' + parts[0].a.join(' ');
  for (const [index, {a, b, c, d}] of parts.entries()) {
    if (!rough) {
      path += ' C' + [...b, ...c, ...d].join(' ');
      continue;
    }
    const chord = delta(d, a);
    const size = length(chord);
    // Vary the two pen passes by segment, never by frame or viewport.
    const jitter = rough * Math.min(1, size / 64) * (index % 2 ? -0.86 : 1);
    const nx = mul([-chord[1], chord[0]], jitter / (size || 1));
    const left = rough > 0 ? 1.15 : 0.38;
    const right = rough > 0 ? -0.52 : 0.93;
    path +=
      ' C' +
      [...add(b, mul(nx, left)), ...add(c, mul(nx, right)), ...d].join(' ');
  }
  return path;
}

export function markerCorners(
  p: Point,
  handle: Point,
  other: Point,
  width: number,
  bar: boolean,
  sketch = false,
) {
  const v = distance(p, handle) > 0.001 ? delta(handle, p) : delta(other, p);
  const amount = length(v);
  if (!amount) return;
  const size = Math.min(
    sketch ? 18 + width * 1.4 : 8 + width * 2.4,
    distance(p, other) * 0.48,
  );
  const along = mul(v, size / amount);
  const side = mul([-along[1], along[0]], sketch ? 0.39 : 0.45);
  const base = bar ? p : add(p, along);
  return {a: add(base, side), b: delta(base, side), along, side};
}

export function headPath(
  kind: End,
  p: Point,
  handle: Point,
  other: Point,
  width: number,
  sketch = false,
) {
  if (kind === 'none') return '';
  const corners = markerCorners(p, handle, other, width, kind === 'bar');
  if (!corners) return '';
  const {a, b, along, side} = corners;
  if (kind === 'arrow' && sketch) {
    const wing = add(a, mul(along, 0.07));
    const join = add(p, mul(along, 0.45));
    const left = add(join, mul(side, 0.62));
    const right = delta(join, mul(side, 0.38));
    return (
      'M' +
      wing.join(' ') +
      ' Q' +
      [...left, ...p].join(' ') +
      ' Q' +
      [...right, ...b].join(' ')
    );
  }
  if (kind === 'dot') {
    const r = width * 1.45;
    return (
      'M' +
      [p[0] - r, p[1]].join(' ') +
      'a' +
      r +
      ',' +
      r +
      ' 0 1,0 ' +
      2 * r +
      ',0a' +
      r +
      ',' +
      r +
      ' 0 1,0 ' +
      -2 * r +
      ',0Z'
    );
  }
  return (
    'M' +
    a.join(' ') +
    ' L' +
    p.join(' ') +
    ' L' +
    b.join(' ') +
    (kind === 'triangle' ? ' Z' : '')
  );
}
