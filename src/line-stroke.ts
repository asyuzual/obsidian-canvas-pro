import {RoughGenerator, type Options} from '@excalidraw/sloppy';
import {
  curve,
  curvePointAtLength,
  pointFrom,
  randomSeed,
} from '@excalidraw/math';
import type {Point} from './text-anchor';
import {
  distance,
  headPath,
  markerCorners,
  midpoint,
  pathData,
  type CanvasLine,
  type End,
  type Segment,
} from './line-geometry';

const generator = new RoughGenerator();

// Sloppy treats zero as unseeded and increments the seed for its second pass.
export function newSketchSeed() {
  return 1 + (randomSeed() % 0x7ffffffe);
}

// Only used for visible insertion grips. A cubic's t=0.5 isn't necessarily
// halfway along the path, especially after moving a single tangent.
export function insertionPoint(part: Segment): Point {
  const {a, b, c, d} = part;
  if (a[0] - b[0] === c[0] - d[0] && a[1] - b[1] === c[1] - d[1])
    return midpoint(part);
  const path = curve(
    pointFrom(...a),
    pointFrom(...b),
    pointFrom(...c),
    pointFrom(...d),
  );
  const p = curvePointAtLength(path, 0.5);
  return [p[0], p[1]];
}

function sketchBody(line: CanvasLine, parts: Segment[], seed: number) {
  const points = line.points;
  const span = points.length === 2 ? distance(points[0], points[1]) : 50;
  const options: Options = {
    seed,
    strokeWidth: line.width,
    // Two passes should remain visible at Canvas Pro's wider pen sizes.
    roughness: Math.min(1.75, 0.7 + line.width / 4) * Math.min(1, span / 50),
    disableMultiStroke: line.dash !== 'solid',
    preserveVertices: true,
  };
  if (!line.smooth) {
    return generator.opsToPath(generator.linearPath(points, options).sets[0]);
  }
  // The library's curve brush jitters the end knots even with preserveVertices.
  // Pin both passes to the actual anchors. Offset its controls only by the
  // difference between our edited tangent and the default spline tangent.
  const stroke = generator.curve(points, options).sets[0];
  let index = 0;
  for (const op of stroke.ops) {
    const data = op.data;
    if (op.op === 'move') {
      index = 0;
      data[0] = points[0][0];
      data[1] = points[0][1];
      continue;
    }
    const {a, b, c, d} = parts[index];
    const prev = points[index - 1] ?? a;
    const next = points[index + 2] ?? d;
    for (let axis = 0; axis < 2; axis++) {
      data[axis] += b[axis] - a[axis] - (d[axis] - prev[axis]) / 6;
      data[axis + 2] += c[axis] - d[axis] - (a[axis] - next[axis]) / 6;
    }
    if (++index === parts.length) {
      data[4] = d[0];
      data[5] = d[1];
    }
  }
  return generator.opsToPath(stroke);
}

function marker(
  line: CanvasLine,
  kind: End,
  p: Point,
  control: Point,
  other: Point,
) {
  if (kind === 'none') return '';
  if (!line.sketch || !line.sketchSeed || kind === 'dot') {
    return headPath(kind, p, control, other, line.width, line.sketch);
  }
  const corners = markerCorners(
    p,
    control,
    other,
    line.width,
    kind === 'bar',
    true,
  );
  if (!corners) return '';
  const {a, b} = corners;
  const points = kind === 'bar' ? [a, b] : [a, p, b];
  if (kind === 'triangle') points.push(a);
  const outline = generator.linearPath(points, {
    seed: line.sketchSeed,
    roughness: 0.9,
    preserveVertices: true,
    disableMultiStroke: kind !== 'arrow' || line.dash !== 'solid',
  });
  const path = outline.sets[0];
  // linearPath starts each edge with a move. A filled triangle needs one
  // continuous contour. Vertices are exact and it uses only a single pass.
  if (kind === 'triangle') {
    path.ops = path.ops.filter((op, i) => i === 0 || op.op !== 'move');
    return generator.opsToPath(path) + ' Z';
  }
  return generator.opsToPath(path);
}

export function strokePaths(line: CanvasLine, parts: Segment[]) {
  const {dash, width, sketch, sketchSeed} = line;
  const first = parts[0];
  const last = parts[parts.length - 1];
  const start = marker(line, line.start, first.a, first.b, first.d);
  const end = marker(line, line.end, last.d, last.c, last.a);
  const markers = ' ' + start + ' ' + end;
  if (sketch && sketchSeed) {
    const d = sketchBody(line, parts, sketchSeed);
    return {
      hit: d + markers,
      start,
      end,
      bodies: [{d, width: dash === 'solid' ? width : width + 0.5}],
    };
  }
  const center = pathData(parts);
  const hit = center + markers;
  if (!sketch || dash === 'dot')
    return {hit, start, end, bodies: [{d: center, width}]};

  // Preserve the two original pen passes for legacy drawings.
  const rough = Math.max(2.2, width * 1.15);
  return {
    hit,
    start,
    end,
    bodies: [
      {d: pathData(parts, rough), width: width * 0.82},
      {d: pathData(parts, -rough * 0.8), width: width * 0.55},
    ],
  };
}
