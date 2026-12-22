import {CardInkText} from './card-ink-text';
import type {InkBounds} from './ink-boundary';
import {sameData} from './json-data';
import {attempt} from './lifecycle';
import {
  delta,
  shiftEndpoints,
  type CanvasLine,
  type LineTextAnchor,
} from './line-geometry';
import {isTextAnchor, type CardTextLayout, type Point} from './text-anchor';

interface Candidate {
  id?: string;
  nodeEl?: HTMLElement;
  getBBox(): InkBounds;
  getData?(): {type?: string};
}
interface Board {
  nodes: {get(id: string): unknown};
  getIntersectingNodes?(box: InkBounds): Iterable<Candidate>;
}

function eligible(line: CanvasLine) {
  if (line.from || line.to) return false;
  if (line.start === 'arrow' || line.end === 'arrow') return true;
  if (
    line.start !== 'none' ||
    line.end !== 'none' ||
    line.points.length !== 2 ||
    line.tail ||
    line.tip ||
    line.dash !== 'solid'
  )
    return false;
  const [x, y] = delta(line.points[0], line.points[1]);
  return Math.abs(y) <= Math.min(16, Math.abs(x) * 0.4);
}

// Query the spatial index once per candidate, never per pointer sample.
// A bend may leave the card but both ends must belong to it unambiguously.
export function textCard(board: Board, line: CanvasLine) {
  if (!eligible(line) || !board.getIntersectingNodes) return;
  const [x, y] = line.points[0];
  const [u, v] = line.points[line.points.length - 1];
  let owner: string | undefined;
  for (const card of board.getIntersectingNodes({
    minX: x - 1,
    minY: y - 1,
    maxX: x + 1,
    maxY: y + 1,
  })) {
    if (!card.id || card.nodeEl?.classList.contains('canvas-node-group'))
      continue;
    const box = card.getBBox();
    if (
      Math.min(x, u) < box.minX ||
      Math.max(x, u) > box.maxX ||
      Math.min(y, v) < box.minY ||
      Math.max(y, v) > box.maxY
    )
      continue;
    // Never copy quoted content from an embedded file into a canvas.
    if (card.getData && card.getData().type !== 'text') continue;
    if (owner) return;
    owner = card.id;
  }
  return owner;
}

function capture(
  layout: CardTextLayout,
  node: string,
  line: CanvasLine,
): LineTextAnchor | undefined {
  const {points} = line;
  if (line.start === 'none' && line.end === 'none') {
    const start = layout.captureUnderline(points);
    return start && {node, start};
  }
  const start = layout.captureEndpoint(points[0]);
  if (!start) return;
  const end = layout.captureEndpoint(points[points.length - 1]);
  if (!end || start.offset === end.offset) return;
  return {node, start, end};
}

export function projectLine(
  layout: CardTextLayout,
  line: CanvasLine,
  anchor: LineTextAnchor,
): Point[][] | undefined {
  if (!anchor.end) return layout.project(anchor.start, line.points);
  const first = line.points[0];
  const last = line.points[line.points.length - 1];
  const a = layout.project(anchor.start, [first]);
  const b = layout.project(anchor.end, [last]);
  if (a?.length !== 1 || b?.length !== 1) return;
  return [
    shiftEndpoints(line, delta(a[0][0], first), delta(b[0][0], last)).points,
  ];
}

interface Entry {
  node: string;
  line: CanvasLine;
  anchor?: LineTextAnchor;
  contours?: Point[][];
}

interface Group {
  ids: Set<string>;
  element?: HTMLElement;
  tracker?: CardInkText;
}

/** Each pane projects its own DOM. Only the original path and the quote
 * describing it are shared. The editor's pixels never become saved points. */
export class LineText {
  private readonly entries = new Map<string, Entry>();
  private readonly groups = new Map<string, Group>();
  private readonly pending = new Map<string, CanvasLine>();
  private frame?: number;

  constructor(
    private readonly board: Board,
    private readonly root: SVGSVGElement,
    private readonly repaint: (ids: ReadonlySet<string>) => void,
    private readonly remember: (
      line: CanvasLine,
      anchor: LineTextAnchor,
    ) => void,
  ) {}

  private card(id: string) {
    return this.board.nodes.get(id) as Candidate | undefined;
  }

  // Resolve a new gesture before its single undoable commit.
  private capture(line: CanvasLine) {
    const id = textCard(this.board, line);
    if (!id) return;
    const node = this.card(id)?.nodeEl;
    if (!node?.isConnected) return;
    const group = this.groups.get(id);
    const existing = group?.element === node ? group.tracker : undefined;
    const tracker = existing ?? new CardInkText(node, this.root, () => {});
    try {
      const layout = tracker.layout();
      return layout && capture(layout, id, line);
    } finally {
      if (!existing) tracker.destroy();
    }
  }

  prepare(before: CanvasLine | undefined, after: CanvasLine) {
    // Style changes preserve the original reference even if the text has moved.
    if (
      before &&
      sameData(before.points, after.points) &&
      sameData(before.from, after.from) &&
      sameData(before.to, after.to)
    ) {
      const anchor = this.entries.get(before.id)?.anchor;
      return anchor ? {...after, textAnchor: anchor} : after;
    }
    // A duplicate is intentionally detached, even when offset onto other text.
    if (!before && after.textAnchor === null) return after;
    const anchor = attempt('capture line text', () => this.capture(after));
    return {...after, textAnchor: anchor ?? null};
  }

  update(before?: CanvasLine, after?: CanvasLine) {
    const entry = before && this.entries.get(before.id);
    if (
      entry &&
      after &&
      !after.from &&
      !after.to &&
      after.textAnchor &&
      sameData(after.textAnchor, entry.anchor) &&
      sameData(after.points, entry.line.points)
    ) {
      entry.line = after;
      return;
    }
    if (before) this.remove(before.id);
    if (!after || after.from || after.to || after.textAnchor === null) return;
    const anchor = after.textAnchor;
    if (
      anchor &&
      (typeof anchor.node !== 'string' ||
        !isTextAnchor(anchor.start) ||
        (anchor.end !== undefined && !isTextAnchor(anchor.end)))
    )
      return;
    if (anchor) this.track(after, anchor.node, anchor);
    else if (eligible(after) && this.board.getIntersectingNodes) {
      // Native import populates nodes before it builds its spatial index.
      this.pending.set(after.id, after);
      this.frame ??= this.root.ownerDocument.defaultView!.requestAnimationFrame(
        this.findLegacy,
      );
    }
  }

  private readonly findLegacy = () => {
    this.frame = undefined;
    for (const line of this.pending.values()) {
      attempt('legacy line text', () => {
        const id = textCard(this.board, line);
        if (id) this.track(line, id);
      });
    }
    this.pending.clear();
  };

  private track(after: CanvasLine, node: string, anchor?: LineTextAnchor) {
    let group = this.groups.get(node);
    if (!group) this.groups.set(node, (group = {ids: new Set()}));
    group.ids.add(after.id);
    this.entries.set(after.id, {node, line: after, anchor});
    this.attach(node, group);
  }

  private remove(id: string) {
    this.pending.delete(id);
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    const group = this.groups.get(entry.node)!;
    group.ids.delete(id);
    if (group.ids.size) return;
    group.tracker?.destroy();
    this.groups.delete(entry.node);
  }

  sync(cards?: ReadonlySet<string>) {
    for (const node of cards ?? this.groups.keys()) {
      const group = this.groups.get(node);
      if (group && group.element !== this.card(node)?.nodeEl)
        this.attach(node, group);
    }
  }

  private attach(node: string, group: Group) {
    const el = this.card(node)?.nodeEl;
    if (group.element !== el) {
      group.tracker?.destroy();
      group.element = el;
      group.tracker =
        el &&
        new CardInkText(el, this.root, () =>
          attempt('line text layout', () => this.measure(node, group)),
        );
    }
    group.tracker?.schedule();
  }

  private measure(card: string, group: Group) {
    const tracker = group.tracker;
    const layout = tracker?.layout();
    if (!layout || !tracker) return;
    const box = this.card(card)?.getBBox();
    if (!box) return;
    const visible = ([, y]: Point) => y >= box.minY && y <= box.maxY;
    const dirty = new Set<string>();
    for (const id of group.ids) {
      const entry = this.entries.get(id)!;
      const {line, node} = entry;
      if (!entry.anchor) {
        // Only a stable preview can tell us what an old board path marked.
        if (!tracker.reading || !tracker.atOrigin || !layout.text) continue;
        entry.anchor = capture(layout, node, line);
        if (!entry.anchor) {
          // Never bind a free drawing to text typed under it later.
          this.remove(id);
          continue;
        }
        const anchor = entry.anchor;
        attempt('remember line text', () => this.remember(line, anchor));
      }
      // The shared board SVG does not clip at the card's scroll boundary.
      // Hide off-screen rows but keep the original bend outside the margin.
      const projected = (projectLine(layout, line, entry.anchor) ?? []).filter(
        path => visible(path[0]) && visible(path[path.length - 1]),
      );
      if (sameData(projected, entry.contours)) continue;
      entry.contours = projected;
      dirty.add(id);
    }
    this.repaint(dirty);
  }

  contours(id: string) {
    return this.entries.get(id)?.contours;
  }

  destroy() {
    if (this.frame !== undefined)
      this.root.ownerDocument.defaultView!.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.pending.clear();
    for (const group of this.groups.values()) group.tracker?.destroy();
    this.groups.clear();
    this.entries.clear();
  }
}
