import {attempt, Cleanup} from './lifecycle';
import type {InkStroke} from './ink-store';
import {CardInkText} from './card-ink-text';
import {cardPreview} from './native-zoom';
import {isTextAnchor} from './text-anchor';
import type {CardTextLayout, TextAnchor, Point} from './text-anchor';

type BindLegacy = (
  id: string,
  anchors: ReadonlyMap<string, TextAnchor | null>,
) => void;
type Anchor = string | undefined;

export interface InkCanvas {
  canvasEl: HTMLElement;
  nodes: ReadonlyMap<string, {nodeEl: HTMLElement}>;
}

const NS = 'http://www.w3.org/2000/svg';

function pathData(points: readonly Point[]): string {
  if (!points.length) return '';
  return 'M' + points.join(' ') + (points.length === 1 ? 'h0.001' : '');
}

/** Each surface shares its native parent's pan, zoom, stacking and clipping. */
class Surface {
  readonly svg: SVGSVGElement;
  readonly group: SVGGElement;
  private readonly paths = new Map<
    string,
    {el: SVGPathElement; stroke: InkStroke; contours: Point[][]}
  >();

  constructor(parent: HTMLElement, world: boolean) {
    const doc = parent.ownerDocument;
    this.svg = doc.createElementNS(NS, 'svg');
    this.svg.setAttribute(
      'class',
      world ? 'canvas-lod-ink-world' : 'canvas-lod-ink-card',
    );
    this.svg.setAttribute('aria-hidden', 'true');
    this.group = doc.createElementNS(NS, 'g');
    this.svg.appendChild(this.group);
    if (world) parent.prepend(this.svg);
    else parent.appendChild(this.svg);
  }

  point(x: number, y: number): Point | null {
    const m = this.group.getScreenCTM();
    if (!m || !m.a || !m.d) return null;
    const local = this.svg.createSVGPoint();
    local.x = x;
    local.y = y;
    const p = local.matrixTransform(m.inverse());
    return Number.isFinite(p.x) && Number.isFinite(p.y) ? [p.x, p.y] : null;
  }

  show(strokes: readonly InkStroke[]) {
    this.paint(strokes);
  }

  protected paint(
    strokes: readonly InkStroke[],
    reflow = false,
    project?: (stroke: InkStroke, previous?: Point[][]) => Point[][],
  ) {
    const ids = new Set<string>();
    for (const stroke of strokes) {
      ids.add(stroke.id);
      const old = this.paths.get(stroke.id);
      if (
        old &&
        old.stroke.points === stroke.points &&
        old.stroke.textAnchor === stroke.textAnchor &&
        !reflow &&
        old.stroke.width === stroke.width
      )
        continue;
      const el = old?.el ?? this.svg.ownerDocument.createElementNS(NS, 'path');
      const contours = project
        ? project(stroke, old?.contours)
        : [stroke.points];
      const d = contours.map(pathData).join(' ');
      if (d !== el.getAttribute('d')) el.setAttribute('d', d);
      el.setAttribute('stroke-width', String(stroke.width));
      if (!old) {
        el.dataset.inkId = stroke.id;
        this.group.appendChild(el);
      }
      this.paths.set(stroke.id, {el, stroke, contours});
    }
    for (const [id, {el}] of this.paths) {
      if (!ids.has(id)) {
        el.remove();
        this.paths.delete(id);
      }
    }
  }

  touches(stroke: InkStroke, at: Point, tolerance: number) {
    return this.paths
      .get(stroke.id)
      ?.contours.some(points => near(points, at, tolerance + stroke.width / 2));
  }

  destroy() {
    this.svg.remove();
  }
}

class CardSurface extends Surface {
  private readonly text?: CardInkText;
  private readonly cleanup = new Cleanup();
  private strokes: readonly InkStroke[] = [];
  // Keep measured decisions while a locked board or another pane defers saving.
  private readonly checked = new Map<string, TextAnchor | null>();
  private hasDeferred = false;
  constructor(
    readonly node: HTMLElement,
    parent: HTMLElement,
    private bind: (matches: ReadonlyMap<string, TextAnchor | null>) => void,
  ) {
    super(parent, false);
    this.cleanup.add(() => super.destroy());
    try {
      // A change to the preview/editor DOM should not disable freehand ink.
      this.text = attempt(
        'ink text layout',
        () => new CardInkText(node, this.group, () => this.render(true)),
      );
      if (this.text) {
        this.cleanup.add(() => this.text?.destroy());
        node.addEventListener('scroll', this.retryVisible, true);
        this.cleanup.add(() =>
          node.removeEventListener('scroll', this.retryVisible, true),
        );
      }
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  capture(points: Point[]) {
    return this.text?.layout()?.capture(points);
  }

  override show(strokes: readonly InkStroke[]) {
    this.strokes = strokes;
    if (this.checked.size) {
      const legacy = new Set(
        strokes
          .filter(s => !s.textAnchor && s.underlineChecked === undefined)
          .map(s => s.id),
      );
      for (const id of this.checked.keys())
        if (!legacy.has(id)) this.checked.delete(id);
    }
    this.render(false);
  }

  private readonly retryVisible = () => {
    if (this.hasDeferred) this.render(true);
  };

  private canReview(stroke: InkStroke) {
    const preview = cardPreview(this.node);
    if (!preview?.querySelector('.markdown-preview-sizer')?.textContent?.trim())
      return false;
    // Preview can virtualize long notes. Only decide on a stroke once its
    // whole path is inside the rendered card's text viewport.
    const rect = preview.getBoundingClientRect(),
      m = this.group.getScreenCTM();
    return (
      !!m &&
      stroke.points.every(([x, y]) => {
        const cx = m.a * x + m.c * y + m.e,
          cy = m.b * x + m.d * y + m.f;
        return (
          cx >= rect.left &&
          cx <= rect.right &&
          cy >= rect.top &&
          cy <= rect.bottom
        );
      })
    );
  }

  private render(reflow: boolean) {
    let layout: CardTextLayout | undefined;
    let measured = false;
    if (reflow) this.hasDeferred = false;
    this.paint(this.strokes, reflow, (stroke, previous) => {
      if (!this.text) return [stroke.points];
      if (
        !stroke.textAnchor &&
        (stroke.underlineChecked !== undefined ||
          this.checked.get(stroke.id) === null)
      )
        return [stroke.points];
      if (!measured) {
        layout = this.text.layout();
        measured = true;
      }
      const anchor = stroke.textAnchor ?? this.checked.get(stroke.id);
      if (isTextAnchor(anchor)) {
        // An iframe handoff temporarily has no text DOM. Keep the last
        // projected contour until the next view can resolve the quote.
        if (!layout) return previous ?? [];
        return layout.project(anchor, stroke.points) ?? [];
      }
      if (this.text.reading && layout && this.canReview(stroke)) {
        const match =
          stroke.textAnchor === null
            ? layout.captureUnderline(stroke.points)
            : layout.capture(stroke.points);
        this.checked.set(stroke.id, match ?? null);
      } else this.hasDeferred = true;
      return [stroke.points];
    });
    if (this.checked.size) this.bind(this.checked);
  }

  override destroy() {
    this.cleanup.dispose();
  }
}

function near(points: Point[], [x, y]: Point, tolerance: number) {
  const r = tolerance ** 2;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[i];
    const dx = bx - ax,
      dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len
      ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len))
      : 0;
    if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= r) return true;
  }
  return false;
}

export class InkLayer {
  private readonly world: Surface;
  private readonly cards = new Map<string, CardSurface>();
  private readonly groups = new Map<Anchor, InkStroke[]>();
  private marked = new WeakMap<Node, string>();
  private readonly cleanup = new Cleanup();
  private live: {
    stroke: InkStroke;
    el: SVGPolylineElement;
    count: number;
  } | null = null;

  constructor(
    private readonly canvas: InkCanvas,
    private readonly bindLegacy: BindLegacy,
  ) {
    const layer = canvas.canvasEl;
    this.world = new Surface(layer, true);
    this.cleanup.add(() => this.world.destroy());
    try {
      // Canvas detaches offscreen nodes. Mount just the marked cards that
      // return to the layer, without rebuilding the world's other paths.
      const observer = new layer.ownerDocument.defaultView!.MutationObserver(
        records => {
          const changed = new Set<string>();
          for (const record of records) {
            for (const list of [record.removedNodes, record.addedNodes]) {
              list.forEach(node => {
                const id = this.marked.get(node);
                if (id !== undefined) changed.add(id);
              });
            }
          }
          for (const id of changed) this.syncCard(id);
        },
      );
      this.cleanup.add(() => observer.disconnect());
      observer.observe(layer, {childList: true});
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  get scale(): number {
    return Math.abs(this.world.svg.getScreenCTM()?.a ?? 1) || 1;
  }

  anchor(x: number, y: number): Anchor {
    const layer = this.canvas.canvasEl;
    for (const el of layer.ownerDocument.elementsFromPoint(x, y)) {
      const node = el.closest<HTMLElement>('.canvas-node');
      if (
        node?.parentElement !== layer ||
        node.classList.contains('canvas-node-group')
      )
        continue;
      const marked = this.marked.get(node);
      if (
        marked !== undefined &&
        this.canvas.nodes.get(marked)?.nodeEl === node
      )
        return marked;
      for (const [id, model] of this.canvas.nodes)
        if (model.nodeEl === node) return id;
    }
    return undefined;
  }

  private surface(id: Anchor): Surface | undefined {
    if (id === undefined) return this.world;
    const node = this.canvas.nodes.get(id)?.nodeEl;
    const parent =
      node?.parentElement === this.canvas.canvasEl
        ? node.querySelector<HTMLElement>(':scope > .canvas-node-container')
        : null;
    const existing = this.cards.get(id);
    if (node && parent) {
      if (existing?.svg.parentElement === parent && existing.node === node)
        return existing;
      existing?.destroy();
      const surface = new CardSurface(node, parent, matches =>
        this.bindLegacy(id, matches),
      );
      this.cards.set(id, surface);
      return surface;
    }
    existing?.destroy();
    this.cards.delete(id);
    return undefined;
  }

  point(id: Anchor, x: number, y: number): Point | null {
    return this.surface(id)?.point(x, y) ?? null;
  }

  captureText(stroke: InkStroke) {
    if (stroke.nodeId === undefined) return;
    const surface = this.surface(stroke.nodeId);
    stroke.textAnchor =
      surface instanceof CardSurface
        ? (surface.capture(stroke.points) ?? null)
        : null;
  }

  show(strokes: readonly InkStroke[]) {
    this.groups.clear();
    for (const stroke of strokes) {
      let items = this.groups.get(stroke.nodeId);
      if (!items) this.groups.set(stroke.nodeId, (items = []));
      items.push(stroke);
    }
    this.marked = new WeakMap();
    this.world.show(this.groups.get(undefined) ?? []);
    for (const id of this.cards.keys())
      if (!this.groups.has(id)) this.syncCard(id);
    for (const id of this.groups.keys())
      if (id !== undefined) this.syncCard(id);
  }

  update(id: Anchor, strokes: InkStroke[]) {
    if (strokes.length) this.groups.set(id, strokes);
    else this.groups.delete(id);
    if (id === undefined) this.world.show(strokes);
    else this.syncCard(id);
  }

  private syncCard(id: string) {
    const strokes = this.groups.get(id);
    const node = this.canvas.nodes.get(id)?.nodeEl;
    if (strokes && node) {
      this.marked.set(node, id);
      this.surface(id)?.show(strokes);
      return;
    }
    if (node) this.marked.delete(node);
    if (this.live?.stroke.nodeId !== id) {
      this.cards.get(id)?.destroy();
      this.cards.delete(id);
    }
  }

  preview(stroke: InkStroke | null) {
    if (
      !stroke ||
      this.live?.stroke.id !== stroke.id ||
      this.live.stroke.nodeId !== stroke.nodeId
    ) {
      const id = this.live?.stroke.nodeId;
      this.live?.el.remove();
      this.live = null;
      if (id !== undefined && !this.groups.has(id)) {
        this.cards.get(id)?.destroy();
        this.cards.delete(id);
      }
    }
    if (!stroke) return;
    const surface = this.surface(stroke.nodeId);
    if (!surface) return;
    if (!this.live) {
      const el = surface.svg.ownerDocument.createElementNS(NS, 'polyline');
      el.setAttribute('class', 'canvas-lod-ink-preview');
      el.setAttribute('stroke-width', String(stroke.width));
      this.live = {el, stroke, count: 0};
    }
    const live = this.live;
    if (live.el.parentNode !== surface.group)
      surface.group.appendChild(live.el);
    // SVGPointList lets a long drag append only its new samples.
    for (; live.count < stroke.points.length; live.count++) {
      const p = surface.svg.createSVGPoint();
      [p.x, p.y] = stroke.points[live.count];
      live.el.points.appendItem(p);
    }
  }

  hit(x: number, y: number, tolerancePx = 7): InkStroke | undefined {
    const id = this.anchor(x, y);
    const strokes = this.groups.get(id);
    if (!strokes) return;
    const surface = this.surface(id);
    const point = surface?.point(x, y);
    if (!surface || !point) return;
    for (let i = strokes.length - 1; i >= 0; i--)
      if (surface.touches(strokes[i], point, tolerancePx / this.scale))
        return strokes[i];
    return undefined;
  }

  destroy() {
    this.cleanup.dispose();
    for (const surface of this.cards.values()) surface.destroy();
    this.cards.clear();
  }
}
