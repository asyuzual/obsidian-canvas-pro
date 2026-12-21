import type {Point} from './text-anchor';
import {
  add,
  constrain,
  delta,
  translated,
  type CanvasLine,
  type nearestAnchor,
} from './line-geometry';

type Snap = ReturnType<typeof nearestAnchor>;

export interface LineDrag {
  base: CanvasLine;
  kind: 'new' | 'move' | 'point' | 'insert' | 'tail' | 'tip';
  index: number;
  origin: Point;
  offset: Point;
  precision: boolean;
}

// Rebuild from the pointer-down snapshot. Skipping intermediate frames must
// never accumulate points, change the brush seed or detach an opposite end.
export function dragLine(
  drag: LineDrag,
  pointer: Point,
  shift: boolean,
  snap?: (p: Point) => Snap,
): {draft: CanvasLine; target?: Snap} {
  const {base, origin, kind, index} = drag;
  if (kind === 'move') {
    const by = delta(shift ? constrain(origin, pointer) : pointer, origin);
    return {draft: translated(base, by)};
  }
  const at = add(pointer, drag.offset);
  const points = base.points.slice();
  const draft = {...base, points};
  const last = points.length - 1;
  if (kind === 'new' || (kind === 'point' && (index === 0 || index === last))) {
    const i = kind === 'new' ? last : index;
    const source = kind === 'new' && snap?.(origin);
    if (source) {
      points[0] = source.point;
      draft.from = source.anchor;
    }
    const dest = shift ? constrain(points[i === 0 ? 1 : last - 1], at) : at;
    const target = snap?.(dest);
    const key = i === 0 ? 'from' : 'to';
    points[i] = target?.point ?? dest;
    if (target) draft[key] = target.anchor;
    else delete draft[key];
    return {draft, target};
  }
  if (kind === 'tail' || kind === 'tip') {
    draft[kind] = delta(at, points[kind === 'tail' ? 0 : last]);
  } else if (kind === 'insert') {
    if (
      !base.sketchSeed &&
      points.length === 2 &&
      !drag.precision &&
      !base.tip &&
      !base.tail
    )
      draft.arc = true;
    points.splice(index, 0, at);
  } else points[index] = at;
  return {draft};
}
