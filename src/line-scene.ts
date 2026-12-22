import type {InkBounds} from './ink-boundary';
import type {Point} from './text-anchor';
import {distance, segments, maxPoints, type CanvasLine} from './line-geometry';
import {insertionPoint, strokePaths} from './line-stroke';
import {sameData} from './json-data';
import {isPreset} from './recent-colors';

function svg<K extends keyof SVGElementTagNameMap>(
  parent: Element,
  name: K,
  cls: string,
) {
  const el = parent.ownerDocument.createElementNS(
    'http://www.w3.org/2000/svg',
    name,
  );
  el.setAttribute('class', cls);
  parent.appendChild(el);
  return el;
}
export function color(el: SVGElement | HTMLElement, value: string) {
  if (isPreset(value)) el.classList.add('mod-canvas-color-' + value);
  el.style.setProperty(
    '--cp-line-color',
    isPreset(value)
      ? 'var(--canvas-color)'
      : value === 'auto'
        ? 'var(--text-normal)'
        : value,
  );
}

// Keep the same SVG nodes while dragging. Only a style or marker change
// can change the number of paths.
function draw(group: SVGGElement, line: CanvasLine, contours?: Point[][]) {
  const parts = segments(line);
  const paths = strokePaths(line, parts);
  // Wrapped underlines keep one selection, hit target, and undo entry.
  for (let i = 1; contours && i < contours.length; i++) {
    const fragment = {...line, points: contours[i]};
    const next = strokePaths(fragment, segments(fragment));
    paths.bodies.push(...next.bodies);
    paths.hit += ' ' + next.hit;
  }
  const {width, dash} = line;
  const dashes =
    dash === 'solid'
      ? 'none'
      : dash === 'dash'
        ? [width * 3.8, width * 2.8].join(' ')
        : '0.01 ' + width * 2.5;
  if (group.dataset.color !== line.color) {
    group.setAttribute('class', 'cp-line');
    color(group, line.color);
    group.dataset.color = line.color;
  }
  group.setAttribute('stroke-width', String(width));
  let index = 0;
  const path = (cls: string, d: string) => {
    let el = group.children[index++] as SVGPathElement | undefined;
    if (!el) el = svg(group, 'path', cls);
    else if (!el.classList.contains(cls)) {
      el.setAttribute('class', cls);
      el.removeAttribute('stroke-width');
      el.removeAttribute('stroke-dasharray');
      el.removeAttribute('fill');
    }
    el.setAttribute('d', d);
    return el;
  };
  for (const body of paths.bodies) {
    const el = path('cp-line-body', body.d);
    el.setAttribute('stroke-dasharray', dashes);
    el.setAttribute('stroke-width', String(body.width));
  }
  const marker = (d: string, kind: string) => {
    if (!d) return;
    path('cp-line-marker', d).setAttribute(
      'fill',
      kind === 'dot' || kind === 'triangle' ? 'var(--cp-line-color)' : 'none',
    );
  };
  marker(paths.start, line.start);
  marker(paths.end, line.end);
  path('cp-line-hit', paths.hit);
  while (group.children.length > index) group.lastElementChild?.remove();
}

export class LineScene {
  precision = false;
  editPoints = false;
  readonly root: SVGSVGElement;
  private readonly lines: SVGGElement;
  private readonly controls: SVGGElement;
  private readonly snap: SVGGElement;
  private readonly positions = new WeakMap<SVGGElement, Point>();
  gripPosition(el: SVGGElement) {
    return this.positions.get(el);
  }
  private readonly entries = new Map<
    string,
    {group: SVGGElement; shape: CanvasLine; contours?: Point[][]}
  >();
  constructor(parent: HTMLElement) {
    this.root = svg(parent, 'svg', 'cp-lines');
    this.lines = svg(this.root, 'g', 'cp-line-items');
    this.snap = svg(this.root, 'g', 'cp-line-snap');
    this.controls = svg(this.root, 'g', 'cp-line-controls');
  }
  get scale() {
    return Math.abs(this.root.getScreenCTM()?.a ?? 1) || 1;
  }
  point(event: MouseEvent): Point | undefined {
    const m = this.root.getScreenCTM();
    if (!m?.a || !m.d) return;
    const at = this.root.createSVGPoint();
    at.x = event.clientX;
    at.y = event.clientY;
    const p = at.matrixTransform(m.inverse());
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return [p.x, p.y];
    return;
  }
  remove(id: string) {
    this.entries.get(id)?.group.remove();
    this.entries.delete(id);
  }
  paint(line: CanvasLine, contours?: Point[][]) {
    const entry = this.entries.get(line.id);
    // Bound lines may be invalidated by unrelated card style or selection
    // changes. Compare the resolved geometry before invoking the brush.
    if (
      entry &&
      sameData(entry.shape, line) &&
      sameData(entry.contours, contours)
    )
      return;
    const group = entry?.group ?? svg(this.lines, 'g', 'cp-line');
    if (!entry) group.dataset.cpLine = line.id;
    draw(group, line, contours);
    this.entries.set(line.id, {group, shape: line, contours});
  }
  highlight(match?: {point: Point; box: InkBounds}, scale = 1) {
    if (!match) {
      if (this.snap.firstChild) this.snap.replaceChildren();
      return;
    }
    const {point, box} = match;
    const rect =
      this.snap.children[0] ?? svg(this.snap, 'rect', 'cp-line-target');
    for (const [key, value] of Object.entries({
      x: box.minX,
      y: box.minY,
      width: box.maxX - box.minX,
      height: box.maxY - box.minY,
      rx: 6,
    }))
      rect.setAttribute(key, String(value));
    const ring =
      this.snap.children[1] ?? svg(this.snap, 'circle', 'cp-line-ring');
    ring.setAttribute('cx', String(point[0]));
    ring.setAttribute('cy', String(point[1]));
    ring.setAttribute('r', String(9 / scale));
  }
  handles(line?: CanvasLine, scale = this.scale, dragging = false) {
    const el = this.controls;
    if (!line) {
      el.replaceChildren();
      return;
    }
    let slot = 0;
    const control = <K extends 'g' | 'path'>(tag: K, cls: string) => {
      const existing = el.children[slot++];
      if (existing?.localName === tag && existing.getAttribute('class') === cls)
        return existing as SVGElementTagNameMap[K];
      const fresh = svg(el, tag, cls);
      existing?.replaceWith(fresh);
      return fresh;
    };
    const parts = segments(line);
    const handle = (at: Point, kind: string, index: number) => {
      const g = control('g', 'cp-line-handle cp-line-' + kind);
      this.positions.set(g, at);
      g.dataset.cpHandle = kind;
      g.dataset.index = String(index);
      g.setAttribute(
        'transform',
        'translate(' + at.join(' ') + ') scale(' + 1 / scale + ')',
      );
      if (g.firstElementChild) return;
      const hit = svg(g, 'circle', 'cp-line-grip');
      hit.setAttribute('r', '9');
      const dot = svg(g, 'circle', 'cp-line-dot');
      dot.setAttribute('r', kind === 'point' ? '5' : '3.75');
    };
    const guide = (p: Point, h: Point, kind: string) => {
      if (distance(p, h) * scale < 15) return;
      const edge = control('path', 'cp-line-guide');
      edge.setAttribute('d', 'M' + p.join(' ') + 'L' + h.join(' '));
      handle(h, kind, 0);
    };
    const first = parts[0];
    const last = parts[parts.length - 1];
    // On short straight lines the default tangent grips overlap the midpoint.
    const room = distance(first.a, last.d) * scale >= 120;
    if (
      this.precision &&
      line.smooth &&
      (room || line.points.length > 2 || line.tip || line.tail)
    ) {
      guide(first.a, first.b, 'tail');
      guide(last.d, last.c, 'tip');
    }
    if (
      !dragging &&
      line.points.length < maxPoints &&
      (this.precision || this.editPoints || line.points.length === 2)
    )
      parts.forEach((part, i) => {
        if (distance(part.a, part.d) * scale >= 32)
          handle(insertionPoint(part), 'insert', i + 1);
      });
    line.points.forEach((point, i) => handle(point, 'point', i));
    while (el.children.length > slot) el.lastElementChild?.remove();
  }
  destroy() {
    this.entries.clear();
    this.root.remove();
  }
}
