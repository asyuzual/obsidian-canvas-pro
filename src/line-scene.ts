import type {InkBounds} from './ink-boundary';
import type {Point} from './text-anchor';
import {
  distance,
  headPath,
  midpoint,
  pathData,
  segments,
  maxPoints,
  type CanvasLine,
} from './line-geometry';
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

function draw(group: SVGGElement, line: CanvasLine) {
  group.replaceChildren();
  group.setAttribute('class', 'cp-line');
  color(group, line.color);
  const parts = segments(line);
  const path = pathData(parts);
  const {width, dash} = line;
  const first = parts[0];
  const last = parts[parts.length - 1];
  const heads = [
    [
      line.start,
      headPath(line.start, first.a, first.b, first.d, width, line.sketch),
    ],
    [line.end, headPath(line.end, last.d, last.c, last.a, width, line.sketch)],
  ];
  const dashes =
    dash === 'solid'
      ? 'none'
      : dash === 'dash'
        ? [width * 3.8, width * 2.8].join(' ')
        : '0.01 ' + width * 2.5;
  group.setAttribute('stroke-width', String(width));
  const rough = line.sketch && dash !== 'dot' ? Math.max(2.2, width * 1.15) : 0;
  for (const offset of rough ? [rough, -rough * 0.8] : [0]) {
    const body = svg(group, 'path', 'cp-line-body');
    body.setAttribute('d', offset ? pathData(parts, offset) : path);
    body.setAttribute('stroke-dasharray', dashes);
    if (rough)
      body.setAttribute(
        'stroke-width',
        String(width * (offset > 0 ? 0.82 : 0.55)),
      );
  }
  for (const [kind, data] of heads) {
    if (!data) continue;
    const marker = svg(group, 'path', 'cp-line-marker');
    marker.setAttribute('d', data);
    if (kind === 'dot' || kind === 'triangle')
      marker.setAttribute('fill', 'var(--cp-line-color)');
  }
  const hit = svg(group, 'path', 'cp-line-hit');
  hit.setAttribute('d', path + ' ' + heads.map(h => h[1]).join(' '));
  group.dataset.cpLine = line.id;
}

export class LineScene {
  precision = false;
  readonly root: SVGSVGElement;
  private readonly lines: SVGGElement;
  private readonly controls: SVGGElement;
  private readonly snap: SVGGElement;
  private readonly entries = new Map<string, SVGGElement>();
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
    this.entries.get(id)?.remove();
    this.entries.delete(id);
  }
  paint(line: CanvasLine) {
    let group = this.entries.get(line.id);
    if (!group) {
      group = svg(this.lines, 'g', 'cp-line');
      this.entries.set(line.id, group);
    }
    draw(group, line);
  }
  highlight(match?: {point: Point; box: InkBounds}, scale = 1) {
    this.snap.replaceChildren();
    if (!match) return;
    const {point, box} = match;
    const rect = svg(this.snap, 'rect', 'cp-line-target');
    for (const [key, value] of Object.entries({
      x: box.minX,
      y: box.minY,
      width: box.maxX - box.minX,
      height: box.maxY - box.minY,
      rx: 6,
    }))
      rect.setAttribute(key, String(value));
    const ring = svg(this.snap, 'circle', 'cp-line-ring');
    ring.setAttribute('cx', String(point[0]));
    ring.setAttribute('cy', String(point[1]));
    ring.setAttribute('r', String(9 / scale));
  }
  handles(line?: CanvasLine, scale = this.scale) {
    const el = this.controls;
    el.replaceChildren();
    if (!line) return;
    const parts = segments(line);
    const handle = (at: Point, kind: string, index: number) => {
      const g = svg(el, 'g', 'cp-line-handle cp-line-' + kind);
      g.dataset.cpHandle = kind;
      g.dataset.index = String(index);
      g.setAttribute(
        'transform',
        'translate(' + at.join(' ') + ') scale(' + 1 / scale + ')',
      );
      const hit = svg(g, 'circle', 'cp-line-grip');
      hit.setAttribute('r', '9');
      const dot = svg(g, 'circle', 'cp-line-dot');
      dot.setAttribute('r', kind === 'point' ? '5' : '3.75');
    };
    const guide = (p: Point, h: Point, kind: string) => {
      if (distance(p, h) * scale < 15) return;
      const edge = svg(el, 'path', 'cp-line-guide');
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
      line.points.length < maxPoints &&
      (this.precision || line.points.length === 2)
    )
      parts.forEach((part, i) => {
        if (distance(part.a, part.d) * scale >= 32)
          handle(midpoint(part), 'insert', i + 1);
      });
    line.points.forEach((point, i) => handle(point, 'point', i));
  }
  destroy() {
    this.root.remove();
  }
}
