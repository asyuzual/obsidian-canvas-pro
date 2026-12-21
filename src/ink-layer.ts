import {attempt, Cleanup} from './lifecycle';
import type {InkStroke} from './ink-store';
import {CardInkText} from './card-ink-text';
import {cardViewport, crossesCard, visibleInk} from './ink-boundary';
import type {InkBounds} from './ink-boundary';
import {cardPreview} from './native-zoom';
import {isTextAnchor} from './text-anchor';
import type {CardTextLayout, TextAnchor, Point} from './text-anchor';

type LegacyBatch = Map<string, ReadonlyMap<string, TextAnchor | null>>;
interface Grid {
  cells: Map<string, number[]>;
  large: number[];
}
const CELL = 192;
const MARGIN = 64;
type Anchor = string | undefined;

export interface InkCanvas {
  canvasEl: HTMLElement;
  nodes: ReadonlyMap<string, {nodeEl: HTMLElement}>;
  getIntersectingNodes?(box: InkBounds): Iterable<{
    getBBox(): InkBounds;
    nodeEl?: HTMLElement;
  }>;
}

// Legacy strokes inherit the original red. Keep theme presets dynamic.
function styleStroke(el: SVGElement, stroke: InkStroke, cls = '') {
  el.setAttribute('stroke-width', String(stroke.width));
  const color = stroke.color;
  const preset = color && /^[1-6]$/.test(color);
  el.setAttribute(
    'class',
    preset ? (cls + ' mod-canvas-color-' + color).trim() : cls,
  );
  el.setAttribute(
    'stroke',
    preset
      ? 'var(--canvas-color)'
      : color === 'auto'
        ? 'var(--text-normal)'
        : (color ?? 'inherit'),
  );
}

const NS = 'http://www.w3.org/2000/svg';

function bounds(contours: Point[][]): InkBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const points of contours) {
    for (const [x, y] of points) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return {minX, maxX, minY, maxY};
}

function pathData(points: readonly Point[]): string {
  if (!points.length) return '';
  return 'M' + points.join(' ') + (points.length === 1 ? 'h0.001' : '');
}

/** Each surface shares its native parent's pan, zoom, stacking and clipping. */
class Surface {
  private grid?: Grid;
  protected foreground?: SVGGElement;
  protected readonly overflow = new Map<
    SVGPathElement,
    {target: SVGPathElement; box: InkBounds; width: number}
  >();
  hasCrossing = false;
  readonly svg: SVGSVGElement;
  readonly group: SVGGElement;
  private readonly paths = new Map<
    string,
    {
      el: SVGPathElement;
      stroke: InkStroke;
      contours: Point[][];
      box?: InkBounds;
    }
  >();

  constructor(
    protected readonly parent: HTMLElement,
    private readonly world: boolean,
  ) {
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

  // Leave the normal surface clipped. A second SVG shares
  // its coordinates but sits outside the card's paint containment, or above
  // the cards for a board stroke. Each gesture still owns just one path.
  front(): SVGGElement {
    if (this.foreground) return this.foreground;
    const host = this.world ? this.parent : this.parent.parentElement;
    if (!host) return this.group;
    const svg = this.svg.ownerDocument.createElementNS(NS, 'svg');
    svg.setAttribute(
      'class',
      this.world ? 'canvas-lod-ink-front' : 'canvas-lod-ink-overflow',
    );
    svg.setAttribute('aria-hidden', 'true');
    this.foreground = svg.appendChild(
      svg.ownerDocument.createElementNS(NS, 'g'),
    );
    host.appendChild(svg);
    this.alignFront();
    return this.foreground;
  }

  protected alignFront() {
    const front = this.foreground;
    const svg = front?.ownerSVGElement;
    if (!front || !svg || this.world) return;
    // The card's original SVG starts just inside its themed border.
    const left = this.parent.offsetLeft + this.parent.clientLeft;
    const top = this.parent.offsetTop + this.parent.clientTop;
    svg.style.left = left + 'px';
    svg.style.top = top + 'px';
    front.setAttribute('transform', this.group.getAttribute('transform') ?? '');
  }

  releaseFront() {
    if (this.foreground && !this.foreground.firstChild) {
      this.foreground.ownerSVGElement?.remove();
      this.foreground = undefined;
    }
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
    this.grid = undefined;
    this.hasCrossing = false;
    const ids = new Set<string>();
    for (const stroke of strokes) {
      if (stroke.crossing === true) this.hasCrossing = true;
      ids.add(stroke.id);
      const old = this.paths.get(stroke.id);
      if (
        old &&
        old.stroke.points === stroke.points &&
        old.stroke.textAnchor === stroke.textAnchor &&
        old.stroke.crossing === stroke.crossing &&
        !reflow &&
        old.stroke.color === stroke.color &&
        old.stroke.width === stroke.width
      )
        continue;
      const el = old?.el ?? this.svg.ownerDocument.createElementNS(NS, 'path');
      const contours = project
        ? project(stroke, old?.contours)
        : [stroke.points];
      const d = contours.map(pathData).join(' ');
      if (d !== el.getAttribute('d')) el.setAttribute('d', d);
      styleStroke(el, stroke);
      if (!old) el.dataset.inkId = stroke.id;
      const group = stroke.crossing === true ? this.front() : this.group;
      if (el.parentNode !== group) group.appendChild(el);
      let box: InkBounds | undefined;
      if (!this.world && stroke.crossing === true) {
        // Let native hit testing find the owner in stacking order, even
        // outside the card. No walk over annotated cards on pointermove.
        const target =
          this.overflow.get(el)?.target ??
          el.ownerDocument.createElementNS(NS, 'path');
        if (!target.parentNode) {
          target.setAttribute('class', 'canvas-lod-ink-hit');
          group.appendChild(target);
        }
        if (target.getAttribute('d') !== d) target.setAttribute('d', d);
        box = bounds(contours);
        this.overflow.set(el, {target, box, width: stroke.width});
      } else if (this.overflow.size) this.removeTarget(el);
      this.paths.set(stroke.id, {el, stroke, contours, box});
    }
    for (const [id, {el}] of this.paths) {
      if (!ids.has(id)) {
        this.removeTarget(el);
        el.remove();
        this.paths.delete(id);
      }
    }
    this.releaseFront();
  }

  private removeTarget(el: SVGPathElement) {
    const entry = this.overflow.get(el);
    if (!entry) return;
    entry.target.remove();
    el.style.removeProperty('display');
    this.overflow.delete(el);
  }

  // Index actual rendered contours, including text reflow. Expand each box
  // once so a sample only visits one cell. Bound memory for extreme paths.
  private buildGrid(strokes: readonly InkStroke[]): Grid {
    const cells = new Map<string, number[]>();
    const large: number[] = [];
    for (let index = 0; index < strokes.length; index++) {
      const stroke = strokes[index];
      const path = this.paths.get(stroke.id);
      if (!path?.contours.length) continue;
      const {
        minX: left,
        maxX: right,
        minY: top,
        maxY: bottom,
      } = (path.box ??= bounds(path.contours));
      // One extra unit covers floating point rounding on normal canvas coordinates.
      const pad = MARGIN + stroke.width / 2 + 1;
      const x0 = Math.floor((left - pad) / CELL);
      const x1 = Math.floor((right + pad) / CELL);
      const y0 = Math.floor((top - pad) / CELL);
      const y1 = Math.floor((bottom + pad) / CELL);
      if (
        ![left, right, top, bottom, pad].every(v => Math.abs(v) < 2 ** 40) ||
        (x1 - x0 + 1) * (y1 - y0 + 1) > 32
      ) {
        large.push(index);
        continue;
      }
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = x + ',' + y;
          const bucket = cells.get(key);
          if (bucket) bucket.push(index);
          else cells.set(key, [index]);
        }
      }
    }
    return {cells, large};
  }

  hit(strokes: readonly InkStroke[], at: Point, tolerance: number) {
    const grid =
      strokes.length >= 32 && Math.abs(tolerance) <= MARGIN
        ? (this.grid ??= this.buildGrid(strokes))
        : undefined;
    const cell = grid?.cells.get(
      Math.floor(at[0] / CELL) + ',' + Math.floor(at[1] / CELL),
    );
    // Merge both lists newest first, retaining the foreground preference.
    // At very low zoom the tolerance can exceed our padding. Scan directly.
    let i = grid ? (cell?.length ?? 0) : strokes.length;
    let j = grid?.large.length ?? 0;
    let below: InkStroke | undefined;
    while (i || j) {
      const local = i && cell ? cell[i - 1] : i - 1;
      const large = j && grid ? grid.large[j - 1] : -1;
      const stroke = strokes[Math.max(local, large)];
      if (large > local) j--;
      else i--;
      const front = stroke.crossing === true;
      if (below && !front) continue;
      const path = this.paths.get(stroke.id);
      if (!path || (front && !this.world && path.el.style.display === 'none'))
        continue;
      // A cell is much wider than the eraser. Tight bounds avoid reading
      // every point on nearby strokes. Only repainting replaces a path.
      const radius = tolerance + stroke.width / 2;
      const box = path.box;
      if (box && !withinBounds(box, at, Math.abs(radius) + 1)) continue;
      if (path.contours.some(points => near(points, at, radius))) {
        if (front || !this.hasCrossing) return stroke;
        below = stroke;
      }
    }
    return below;
  }

  destroy() {
    this.foreground?.ownerSVGElement?.remove();
    this.svg.remove();
  }
}

class CardSurface extends Surface {
  private scrollX = 0;
  private scrollY = 0;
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
        () =>
          new CardInkText(
            node,
            this.group,
            () => this.render(true),
            (x, y) => this.scrollFront(x, y),
          ),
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

  // Keep a crossing visible as a whole until it leaves the text viewport.
  // An offscreen annotation must not float on the surrounding canvas.
  private scrollFront(x: number, y: number) {
    this.scrollX = x;
    this.scrollY = y;
    if (!this.foreground) return;
    this.foreground.setAttribute(
      'transform',
      this.group.getAttribute('transform') ?? '',
    );
    if (!this.overflow.size) return;
    const viewport = cardViewport(this.parent, x, y);
    for (const [el, {box, target, width}] of this.overflow) {
      const visible = visibleInk(box, viewport, width);
      const display = visible ? '' : 'none';
      if (el.style.display !== display) {
        el.style.display = display;
        target.style.display = display;
      }
    }
  }

  crossesEdge(stroke: InkStroke) {
    const m = this.group.getScreenCTM();
    if (!m) return false;
    const rect = this.svg.getBoundingClientRect();
    const radius = (stroke.width * Math.abs(m.a)) / 2;
    return stroke.points.some(([x, y]) => {
      const u = m.a * x + m.c * y + m.e;
      const v = m.b * x + m.d * y + m.f;
      return (
        u < rect.left + radius ||
        u > rect.right - radius ||
        v < rect.top + radius ||
        v > rect.bottom - radius
      );
    });
  }

  override show(strokes: readonly InkStroke[]) {
    if (this.checked.size) {
      const old = new Map(this.strokes.map(s => [s.id, s]));
      const valid = new Set<string>();
      for (const stroke of strokes) {
        const prior = old.get(stroke.id);
        if (
          prior &&
          stroke.points === prior.points &&
          stroke.width === prior.width &&
          stroke.crossing === prior.crossing &&
          stroke.textAnchor === prior.textAnchor &&
          stroke.underlineChecked === undefined
        )
          valid.add(stroke.id);
      }
      for (const id of this.checked.keys())
        if (!valid.has(id)) this.checked.delete(id);
    }
    this.strokes = strokes;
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
    const rect = preview.getBoundingClientRect();
    const m = this.group.getScreenCTM();
    return (
      !!m &&
      stroke.points.every(([x, y]) => {
        const cx = m.a * x + m.c * y + m.e;
        const cy = m.b * x + m.d * y + m.f;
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
    if (reflow) this.alignFront();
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
    if (this.overflow.size) this.scrollFront(this.scrollX, this.scrollY);
    if (this.checked.size) this.bind(this.checked);
  }

  override destroy() {
    this.cleanup.dispose();
  }
}

function withinBounds(box: InkBounds, [x, y]: Point, pad: number) {
  return (
    box.minX - pad <= x &&
    x <= box.maxX + pad &&
    box.minY - pad <= y &&
    y <= box.maxY + pad
  );
}

function near(points: Point[], [x, y]: Point, tolerance: number) {
  const r = tolerance ** 2;
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[i];
    const ax = a[0];
    const ay = a[1];
    const dx = b[0] - ax;
    const dy = b[1] - ay;
    const len = dx * dx + dy * dy;
    const t = len
      ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len))
      : 0;
    if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= r) return true;
  }
  return false;
}

export class InkLayer {
  private batch?: LegacyBatch;
  private readonly world: Surface;
  private readonly cards = new Map<string, CardSurface>();
  private readonly groups = new Map<Anchor, InkStroke[]>();
  // Known owners include unmarked cards under the eraser. Weak keys let
  // Canvas detach and replace its DOM without retaining old elements.
  private ownerIds = new WeakMap<Node, string>();
  private firstLookup = true;
  private readonly cleanup = new Cleanup();
  private live: {
    stroke: InkStroke;
    el: SVGPolylineElement;
    count: number;
  } | null = null;

  constructor(
    private readonly canvas: InkCanvas,
    private readonly bindLegacy: (updates: LegacyBatch) => void,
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
                const id = this.ownerIds.get(node);
                if (id !== undefined && this.groups.has(id)) changed.add(id);
              });
            }
          }
          if (changed.size) this.syncCards(changed);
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
      const cached = this.ownerIds.get(node);
      if (cached !== undefined) {
        if (this.canvas.nodes.get(cached)?.nodeEl === node) return cached;
        this.ownerIds.delete(node);
      }
      // Stop early for a single card. On the next miss remember all mounted
      // cards so dragging across them won't rescan progressively longer prefixes.
      const first = this.firstLookup;
      this.firstLookup = false;
      for (const [id, model] of this.canvas.nodes) {
        const el = model.nodeEl;
        if (el?.parentElement !== layer) continue;
        this.ownerIds.set(el, id);
        if (first && el === node) return id;
      }
      const id = this.ownerIds.get(node);
      if (id !== undefined) return id;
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
      const surface = new CardSurface(node, parent, matches => {
        if (this.batch) this.batch.set(id, matches);
        else this.bindLegacy(new Map([[id, matches]]));
      });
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

  // Compatibility path for hosts without the native spatial index. Only
  // consult mounted cards, once at pen-up, in the board's coordinate space.
  private *mountedCards(box: InkBounds) {
    const m = this.world.group.getScreenCTM();
    if (!m?.a || !m.d) return;
    for (const node of Array.from(
      this.canvas.canvasEl.querySelectorAll<HTMLElement>(
        ':scope > .canvas-node:not(.canvas-node-group)',
      ),
    )) {
      const rect = node.getBoundingClientRect();
      const minX = (rect.left - m.e) / m.a;
      const maxX = (rect.right - m.e) / m.a;
      const minY = (rect.top - m.f) / m.d;
      const maxY = (rect.bottom - m.f) / m.d;
      if (
        minX <= box.maxX &&
        minY <= box.maxY &&
        maxX >= box.minX &&
        maxY >= box.minY
      )
        yield {getBBox: () => ({minX, minY, maxX, maxY})};
    }
  }

  finish(stroke: InkStroke) {
    if (stroke.nodeId === undefined) {
      const crossing = attempt('board ink bounds', () => {
        const query = this.canvas.getIntersectingNodes?.bind(this.canvas);
        if (!query) return;
        return crossesCard(stroke.points, stroke.width, query);
      });
      // A host without a spatial index can still resolve rendered cards.
      if (
        crossing ??
        attempt('mounted ink bounds', () =>
          crossesCard(stroke.points, stroke.width, box =>
            this.mountedCards(box),
          ),
        )
      )
        stroke.crossing = true;
      return;
    }
    const surface = this.surface(stroke.nodeId);
    stroke.textAnchor =
      surface instanceof CardSurface
        ? (surface.capture(stroke.points) ?? null)
        : null;
    if (surface instanceof CardSurface && surface.crossesEdge(stroke))
      stroke.crossing = true;
  }

  show(strokes: readonly InkStroke[]) {
    this.groups.clear();
    for (const stroke of strokes) {
      let items = this.groups.get(stroke.nodeId);
      if (!items) this.groups.set(stroke.nodeId, (items = []));
      items.push(stroke);
    }
    this.ownerIds = new WeakMap();
    this.firstLookup = true;
    this.world.show(this.groups.get(undefined) ?? []);
    for (const id of this.cards.keys())
      if (!this.groups.has(id)) this.syncCard(id);
    this.syncCards(this.groups.keys());
  }

  private syncCards(ids: Iterable<Anchor>) {
    const updates: LegacyBatch = new Map();
    this.batch = updates;
    try {
      for (const id of ids) if (id !== undefined) this.syncCard(id);
    } finally {
      this.batch = undefined;
    }
    if (updates.size) this.bindLegacy(updates);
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
    if (node) this.ownerIds.set(node, id);
    if (strokes && node) {
      this.surface(id)?.show(strokes);
      return;
    }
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
      if (this.live)
        (id === undefined ? this.world : this.cards.get(id))?.releaseFront();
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
      styleStroke(el, stroke, 'canvas-lod-ink-preview');
      this.live = {el, stroke, count: 0};
    }
    const live = this.live;
    const front = surface.front();
    if (live.el.parentNode !== front) front.appendChild(live.el);
    // SVGPointList lets a long drag append only its new samples.
    for (; live.count < stroke.points.length; live.count++) {
      const p = surface.svg.createSVGPoint();
      [p.x, p.y] = stroke.points[live.count];
      live.el.points.appendItem(p);
    }
  }

  // elementsFromPoint walks every SVG path even with pointer-events: none.
  // For sparse boards check the few mounted card boxes first. A Range
  // includes labels and other children extending beyond the card itself.
  private mayCover(x: number, y: number) {
    const layer = this.canvas.canvasEl;
    const children = layer.children;
    if (!children || children.length > 10 || !layer.ownerDocument.createRange)
      return true;
    const range = layer.ownerDocument.createRange();
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (
        !el.classList.contains('canvas-node') ||
        el.classList.contains('canvas-node-group')
      )
        continue;
      // Bound layout work on long notes. Use native hit testing for those.
      if (el.getElementsByTagName('*').item(64)) return true;
      range.selectNode(el);
      const box = range.getBoundingClientRect();
      if (
        x >= box.left - 1 &&
        x <= box.right + 1 &&
        y >= box.top - 1 &&
        y <= box.bottom + 1
      )
        return true;
    }
    return false;
  }

  // Removal exposes the next stroke before pointerup. Ignore repeated
  // samples and pen jitter until the pointer moves two screen pixels.
  startEraser() {
    let lastX = NaN;
    let lastY = NaN;
    return (x: number, y: number) => {
      if (Math.hypot(x - lastX, y - lastY) < 2) return;
      lastX = x;
      lastY = y;
      return this.hit(x, y);
    };
  }

  hit(x: number, y: number, tolerancePx = 7): InkStroke | undefined {
    const world = this.groups.get(undefined);
    let boardHit: InkStroke | undefined;
    if (
      world &&
      (this.world.hasCrossing || (world.length >= 32 && this.groups.size === 1))
    ) {
      const p = this.world.point(x, y);
      if (p) boardHit = this.world.hit(world, p, tolerancePx / this.scale);
      if (boardHit?.crossing === true) return boardHit;
      if (this.groups.size === 1) {
        // No card ink. A world miss is final, but never erase through a card.
        if (
          !boardHit ||
          (this.mayCover(x, y) && this.anchor(x, y) !== undefined)
        )
          return;
        return boardHit;
      }
    }
    const id = this.anchor(x, y);
    if (id === undefined && this.world.hasCrossing) return boardHit;
    const strokes = this.groups.get(id);
    if (!strokes) return;
    const surface = this.surface(id);
    const point = surface?.point(x, y);
    if (!surface || !point) return;
    return surface.hit(strokes, point, tolerancePx / this.scale);
  }

  destroy() {
    this.cleanup.dispose();
    for (const surface of this.cards.values()) surface.destroy();
    this.cards.clear();
  }
}
