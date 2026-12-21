import {Notice} from 'obsidian';
import type {InkCanvas} from './ink-store';
import type {InkBounds} from './ink-boundary';
import type {CanvasInk} from './canvas-ink';
import type {Point} from './text-anchor';
import {Cleanup, attempt} from './lifecycle';
import {label} from './language';
import {sameData} from './json-data';
import {LineScene} from './line-scene';
import {LineStore, validLine} from './line-store';
import {
  baseStyle,
  constrain,
  delta,
  distance,
  nearestAnchor,
  resolveLine,
  translated,
  type CanvasLine,
  type LineStyle,
  type LineTool,
} from './line-geometry';

interface Card {
  id: string;
  nodeEl: HTMLElement;
  getBBox(): InkBounds;
}
interface Board extends InkCanvas {
  canvasEl: HTMLElement;
  wrapperEl: HTMLElement;
  isHoldingSpace?: boolean;
  deselectAll?(): void;
  getIntersectingNodes?(
    box: InkBounds,
  ): Iterable<Partial<Card> & Pick<Card, 'getBBox'>>;
}
type Gesture = {
  file: unknown;
  pointer: number;
  origin: Point;
  before?: CanvasLine;
  base: CanvasLine;
  draft: CanvasLine;
  kind: 'new' | 'move' | 'point' | 'insert' | 'tail' | 'tip';
  index: number;
  moved: boolean;
};
const copyPrefix = 'Canvas Pro line 1\n';

export interface LineSelection {
  tool: LineTool;
  style: LineStyle;
  change: (update: Partial<LineStyle>) => void;
  edit?: {
    precision: boolean;
    togglePrecision: () => void;
    duplicate: () => void;
    remove: () => void;
    straighten: () => void;
  };
}

export class CanvasLines {
  private readonly cleanup = new Cleanup();
  private readonly scene: LineScene;
  private readonly store: LineStore;
  private readonly host: HTMLElement;
  private readonly win: Window & typeof globalThis;
  private readonly pins: MutationObserver;
  onSelection?: (state?: LineSelection) => void;
  private readonly byId = new Map<string, CanvasLine>();
  private readonly pinned = new Map<Element, Set<string>>();
  private readonly styles: Record<LineTool, LineStyle> = {
    line: {...baseStyle, sketch: true},
    arrow: {...baseStyle, sketch: true, end: 'arrow'},
  };
  private tool?: LineTool;
  private selected?: string;
  private file?: unknown;
  private drag?: Gesture;
  private previous?: {time: number; id: string; kind: string; index: number};
  private scale = 1;

  constructor(
    private readonly board: Board,
    ink?: CanvasInk,
  ) {
    this.host = board.wrapperEl;
    this.win = this.host.ownerDocument.defaultView!;
    try {
      this.scene = new LineScene(board.canvasEl);
      this.cleanup.add(() => this.scene.destroy());
      this.store = new LineStore(board, () => this.refresh());
      this.cleanup.add(() => this.store.destroy());
      this.pins = new this.win.MutationObserver(changes => {
        const dirty = new Set<string>();
        for (const change of changes)
          for (const id of this.pinned.get(change.target as Element) ?? [])
            dirty.add(id);
        for (const id of dirty) {
          const line = this.byId.get(id);
          if (line && id !== this.drag?.draft.id) this.paint(line);
        }
      });
      this.cleanup.add(() => this.pins.disconnect());
      if (ink) {
        ink.eraseLine = (x, y) => this.erase(x, y);
        this.cleanup.add(() => {
          ink.eraseLine = undefined;
        });
        this.exitInk = () => ink.stop();
      }
      const abort = new this.win.AbortController();
      const capture = {capture: true, signal: abort.signal};
      this.cleanup.add(() => abort.abort());
      const parent = this.host.parentElement!;
      parent.addEventListener('pointerdown', this.down, capture);
      parent.addEventListener('pointermove', this.move, capture);
      parent.addEventListener('pointerup', this.up, capture);
      for (const event of ['pointercancel', 'lostpointercapture'] as const)
        parent.addEventListener(
          event,
          e => {
            if (e.pointerId === this.drag?.pointer) this.cancel();
          },
          capture,
        );
      this.win.addEventListener('blur', () => this.cancel(), capture);
      this.win.addEventListener('keydown', this.key, capture);
      this.win.addEventListener('copy', this.copy, capture);
      this.win.addEventListener('paste', this.paste, capture);
      for (const event of ['click', 'dblclick'] as const)
        parent.addEventListener(
          event,
          e => {
            if (
              (this.selected || this.tool) &&
              this.surface(e.target) &&
              !board.isHoldingSpace
            )
              this.consume(e);
          },
          capture,
        );
      const observer = new this.win.MutationObserver(() => {
        if (this.blocked()) {
          if (this.tool || this.selected || this.drag) this.exit();
        } else if (this.selected) {
          const scale = this.scene.scale;
          if (scale !== this.scale) {
            this.scale = scale;
            const line = this.current();
            if (line)
              this.scene.handles(this.drag?.draft ?? this.resolve(line));
          }
        }
      });
      observer.observe(this.host, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      });
      this.cleanup.add(() => observer.disconnect());
      this.cleanup.add(() => this.exit());
      this.refresh();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  private exitInk?: () => void;
  private blocked() {
    return (
      this.board.readonly ||
      this.host.matches(
        '.canvas-lod-inking,.canvas-lod-recalling,.canvas-lod-comment-editing',
      )
    );
  }
  private current() {
    return this.selected ? this.byId.get(this.selected) : undefined;
  }
  private resolve(line: CanvasLine) {
    return resolveLine(line, id => this.card(id)?.getBBox?.());
  }
  private card(id: string) {
    return this.board.nodes.get(id) as
      (Card & {getData(): Record<string, unknown>}) | undefined;
  }
  private paint(line: CanvasLine) {
    const shape = this.resolve(line);
    this.scene.paint(shape);
    if (line.id === this.selected) this.scene.handles(shape);
  }
  private refresh() {
    const file = this.board.view.file;
    const rows = this.store.all() ?? [];
    if (file !== this.file) {
      this.exit();
      this.file = file;
    }
    if (
      this.drag &&
      this.drag.before &&
      !rows.some(row => sameData(row, this.drag?.before))
    )
      this.cancel();
    const ids = new Set<string>();
    for (const line of rows) {
      ids.add(line.id);
      if (
        (line.from || line.to || this.byId.get(line.id) !== line) &&
        this.drag?.draft.id !== line.id
      )
        this.paint(line);
      this.byId.set(line.id, line);
    }
    for (const id of this.byId.keys())
      if (!ids.has(id)) {
        this.scene.remove(id);
        this.byId.delete(id);
      }
    this.observePins();
    if (this.selected) this.select(this.current());
  }
  // Observe only the two endpoint cards of bound lines. Panning is handled
  // by the parent Canvas transform, not by a per-frame shape redraw.
  private observePins() {
    this.pins.disconnect();
    this.pinned.clear();
    for (const line of this.byId.values()) {
      if (!line.from && !line.to) continue;
      for (const anchor of [line.from, line.to]) {
        const el = anchor && this.card(anchor.node)?.nodeEl;
        if (!el) continue;
        let ids = this.pinned.get(el);
        if (!ids) {
          this.pinned.set(el, (ids = new Set()));
          this.pins.observe(el, {attributes: true, attributeFilter: ['style']});
        }
        ids.add(line.id);
      }
    }
  }
  toggle(tool: LineTool) {
    if (this.tool === tool) {
      this.exit();
      return;
    }
    this.exitInk?.();
    if (this.blocked() || !this.board.view.file) return;
    this.cancel();
    this.board.deselectAll?.();
    this.select(undefined, tool);
  }
  private select(line?: CanvasLine, tool?: LineTool) {
    this.tool = tool;
    if (line?.id !== this.selected) this.scene.precision = false;
    this.selected = line?.id;
    this.host.classList.toggle('cp-line-drawing', !!tool);
    this.scene.handles(line && this.resolve(line), line ? this.scene.scale : 1);
    if (!line && !tool) {
      this.onSelection?.();
      return;
    }
    this.scale = this.scene.scale;
    const style = line ?? this.styles[tool!];
    this.onSelection?.({
      tool:
        tool ??
        (style.start === 'none' && style.end === 'none' ? 'line' : 'arrow'),
      style,
      change: update => {
        if (
          this.blocked() ||
          this.current() !== line ||
          this.tool !== tool ||
          this.drag
        )
          return;
        if (line) this.save(line, {...line, ...update});
        else if (tool) {
          Object.assign(this.styles[tool], update);
          this.select(undefined, tool);
        }
      },
      edit: line
        ? {
            precision: this.scene.precision,
            togglePrecision: () => {
              if (this.current() !== line || this.drag) return;
              this.scene.precision = !this.scene.precision;
              this.select(line);
            },
            duplicate: () => this.duplicate(line),
            remove: () => this.save(line),
            straighten: () => this.save(line, this.straight(line)),
          }
        : undefined,
    });
    this.host.focus({preventScroll: true});
  }
  private straight(line: CanvasLine) {
    const points = this.resolve(line).points;
    const result = {...line, points: [points[0], points[points.length - 1]]};
    delete result.tail;
    delete result.tip;
    return result;
  }
  exit() {
    this.cancel();
    this.select();
    this.previous = undefined;
  }
  private save(before?: CanvasLine, after?: CanvasLine) {
    if (
      this.board.view.file !== this.file ||
      this.board.readonly ||
      sameData(before, after)
    )
      return;
    if (!attempt('save line', () => this.store.commit(before, after))) {
      if (before) this.paint(before);
      else if (after) this.scene.remove(after.id);
      new Notice(
        label(
          '未能保存线条，请检查画布锁定状态或外部修改。',
          'Line not saved. Check for a locked or changed canvas.',
        ),
      );
      this.refresh();
      return;
    }
    if (before && !after) {
      this.byId.delete(before.id);
      this.scene.remove(before.id);
    }
    if (after) {
      this.byId.set(after.id, after);
      this.paint(after);
      const {color, width, dash, sketch, smooth, start, end} = after;
      const type = start === 'none' && end === 'none' ? 'line' : 'arrow';
      this.styles[type] = {color, width, dash, sketch, smooth, start, end};
    }
    if (
      before?.from?.node !== after?.from?.node ||
      before?.to?.node !== after?.to?.node
    )
      this.observePins();
    this.select(after);
  }
  private duplicate(line: CanvasLine) {
    const offset = 24 / this.scene.scale;
    const copy = translated(this.resolve(line), [offset, offset]);
    copy.id = crypto.randomUUID();
    this.save(undefined, copy);
  }
  private consume(e: Event) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  private surface(target: EventTarget | null) {
    const el = target as Element | null;
    return (
      !!el?.closest &&
      this.host.contains(el) &&
      !el.closest(
        '.canvas-card-menu,.canvas-controls,.canvas-menu,.canvas-mover,.cp-line-bar,.canvas-lod-margin-panel',
      )
    );
  }
  private shortcut(e: Event) {
    const el = e.target as Element | null;
    return (
      !this.blocked() &&
      !this.drag &&
      this.host.isConnected &&
      !!el?.closest &&
      !el.closest('input,textarea,select,[contenteditable],.modal,.menu') &&
      (this.host.contains(el) ||
        (el === this.host.ownerDocument.body &&
          !!this.host.closest('.workspace-leaf.mod-active')))
    );
  }
  private readonly key = (e: KeyboardEvent) => {
    if (
      e.key === 'Escape' &&
      (this.drag || this.selected || this.tool) &&
      this.host.closest('.workspace-leaf.mod-active') &&
      !this.host.ownerDocument.querySelector('.menu, .modal')
    ) {
      this.consume(e);
      if (this.drag) this.cancel();
      else this.exit();
      return;
    }
    const line = this.current();
    if (!line || !this.shortcut(e)) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      this.consume(e);
      this.save(line);
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
      this.consume(e);
      if (!e.repeat) this.duplicate(line);
    }
  };
  private readonly copy = (e: ClipboardEvent) => {
    const line = this.current();
    if (!line || !this.shortcut(e) || !e.clipboardData) return;
    this.consume(e);
    e.clipboardData.setData(
      'text/plain',
      copyPrefix + JSON.stringify(translated(this.resolve(line), [0, 0])),
    );
  };
  private readonly paste = (e: ClipboardEvent) => {
    if (!this.shortcut(e) || !e.clipboardData) return;
    const text = e.clipboardData.getData('text/plain');
    if (!text.startsWith(copyPrefix) || text.length > 65536) return;
    const data: unknown = attempt(
      'paste line',
      () => JSON.parse(text.slice(copyPrefix.length)) as unknown,
    );
    if (!validLine(data)) return;
    this.consume(e);
    this.board.deselectAll?.();
    this.duplicate(translated(data, [0, 0]));
  };
  private erase(x: number, y: number) {
    if (!this.byId.size) return false;
    const el = this.host.ownerDocument
      .elementsFromPoint(x, y)
      .find(el => el.matches('.cp-line-hit') && this.scene.root.contains(el));
    const id = el?.parentElement?.dataset.cpLine;
    if (!id) return false;
    const line = this.byId.get(id);
    if (!line) return false;
    this.save(line);
    return true;
  }
  private snap(p: Point, scale: number) {
    const r = 16 / scale;
    const nodes = this.board.getIntersectingNodes?.({
      minX: p[0] - r,
      minY: p[1] - r,
      maxX: p[0] + r,
      maxY: p[1] + r,
    });
    if (nodes) return nearestAnchor(p, r, nodes);
    return;
  }
  private readonly down = (e: PointerEvent) => {
    if (
      this.drag ||
      e.button !== 0 ||
      !e.isPrimary ||
      this.blocked() ||
      this.board.isHoldingSpace ||
      !this.surface(e.target)
    )
      return;
    const target = e.target as Element;
    const grip = target.closest<SVGGElement>('[data-cp-handle]');
    const id = target.closest<SVGGElement>('[data-cp-line]')?.dataset.cpLine;
    const line = grip
      ? this.current()
      : id && !this.tool
        ? this.byId.get(id)
        : undefined;
    if (!line && !this.tool) {
      if (this.selected) this.exit();
      return;
    }
    const origin = this.scene.point(e);
    if (!origin) return;
    this.consume(e);
    this.host.focus({preventScroll: true});
    this.board.deselectAll?.();
    if (line && this.current() !== line) this.select(line);
    const index = Number(grip?.dataset.index ?? 0);
    const kind = (grip?.dataset.cpHandle ??
      (line ? 'move' : 'new')) as Gesture['kind'];
    if (grip && line) {
      const prev = this.previous;
      this.previous = {time: e.timeStamp, id: line.id, kind, index};
      if (
        prev &&
        prev.id === line.id &&
        prev.kind === kind &&
        prev.index === index &&
        e.timeStamp - prev.time < 360
      ) {
        this.previous = undefined;
        const next = {...this.resolve(line)};
        if (kind === 'point' && index > 0 && index < next.points.length - 1) {
          next.points = next.points.filter((_, i) => i !== index);
        } else if (kind === 'tip' || kind === 'tail') delete next[kind];
        else return;
        this.save(line, next);
        return;
      }
    }
    const base: CanvasLine = line
      ? this.resolve(line)
      : {
          ...this.styles[this.tool!],
          id: crypto.randomUUID(),
          points: [origin, origin],
        };
    this.host.setPointerCapture(e.pointerId);
    this.drag = {
      file: this.board.view.file,
      pointer: e.pointerId,
      origin,
      before: line,
      base,
      draft: base,
      kind,
      index,
      moved: false,
    };
  };
  private sample(e: PointerEvent) {
    const g = this.drag;
    if (!g) return;
    if (this.board.readonly || g.file !== this.board.view.file) {
      this.exit();
      return;
    }
    const at = this.scene.point(e);
    if (!at) return;
    const scale = this.scene.scale;
    if (!g.moved && distance(g.origin, at) * scale < 3) return;
    g.moved = true;
    this.previous = undefined;
    const {base, kind, index} = g;
    const points = base.points.slice();
    let draft = {...base, points};
    const last = points.length - 1;
    const magnetic = e.metaKey || e.ctrlKey;
    this.scene.highlight();
    if (kind === 'move') {
      draft = translated(
        base,
        delta(e.shiftKey ? constrain(g.origin, at) : at, g.origin),
      );
    } else if (
      kind === 'new' ||
      (kind === 'point' && (index === 0 || index === last))
    ) {
      const i = kind === 'new' ? last : index;
      if (kind === 'new' && magnetic) {
        const source = this.snap(g.origin, scale);
        if (source) {
          points[0] = source.point;
          draft.from = source.anchor;
        }
      }
      const p = e.shiftKey ? constrain(points[i === 0 ? 1 : last - 1], at) : at;
      const match = magnetic ? this.snap(p, scale) : undefined;
      const key = i === 0 ? 'from' : 'to';
      if (match) {
        points[i] = match.point;
        draft[key] = match.anchor;
        this.scene.highlight(match, scale);
      } else {
        points[i] = p;
        delete draft[key];
      }
    } else if (kind === 'tail' || kind === 'tip') {
      draft[kind] = delta(at, points[kind === 'tail' ? 0 : last]);
    } else if (kind === 'insert') {
      if (
        points.length === 2 &&
        !this.scene.precision &&
        !base.tip &&
        !base.tail
      )
        draft.arc = true;
      points.splice(index, 0, at);
    } else points[index] = at;
    g.draft = draft;
    this.scene.paint(draft);
    if (g.before) this.scene.handles(draft, scale);
  }
  private readonly move = (e: PointerEvent) => {
    if (this.drag?.pointer !== e.pointerId || !(e.buttons & 1)) return;
    this.consume(e);
    this.sample(e);
  };
  private readonly up = (e: PointerEvent) => {
    if (this.drag?.pointer !== e.pointerId) return;
    this.consume(e);
    try {
      this.sample(e);
      const g = this.drag;
      if (!g?.moved) return;
      if (
        g.kind === 'new' &&
        distance(g.draft.points[0], g.draft.points[1]) * this.scene.scale < 4
      )
        return;
      this.drag = undefined;
      this.scene.highlight();
      this.save(g.before, g.draft);
    } finally {
      this.cancel();
    }
  };
  private cancel() {
    const g = this.drag;
    this.drag = undefined;
    if (!g) return;
    if (this.host.hasPointerCapture(g.pointer))
      this.host.releasePointerCapture(g.pointer);
    this.scene.highlight();
    if (g.before) this.paint(g.before);
    else this.scene.remove(g.draft.id);
  }
  destroy() {
    this.cleanup.dispose();
  }
}
