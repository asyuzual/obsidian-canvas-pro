import {
  supportsDrawingStore,
  supportsPointerInput,
  type DrawingStoreHost,
  type DrawingSurface,
} from './drawing-host';
import type {InkBounds} from './ink-boundary';
import type {Point} from './text-anchor';
import {Cleanup, attempt} from './lifecycle';
import {label} from './language';
import {sameData} from './json-data';
import {dragLine, type LineDrag} from './line-edit';
import {newSketchSeed} from './line-stroke';
import {LineText} from './line-text';
import {LinePins} from './line-pins';
import {LineScene} from './line-scene';
import {LineStore, validLine} from './line-store';
import {
  baseStyle,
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
export function supportsLines(value: unknown): value is Board {
  return supportsDrawingStore(value) && supportsPointerInput(value);
}

interface Board extends DrawingStoreHost, DrawingSurface {
  getIntersectingNodes?(
    box: InkBounds,
  ): Iterable<Partial<Card> & Pick<Card, 'getBBox'>>;
}
interface Gesture extends LineDrag {
  file: unknown;
  pointer: number;
  before?: CanvasLine;
  draft: CanvasLine;
  moved: boolean;
}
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

function styleOf({
  color,
  width,
  dash,
  sketch,
  smooth,
  start,
  end,
}: LineStyle): LineStyle {
  return {color, width, dash, sketch, smooth, start, end};
}

export class CanvasLines {
  private readonly cleanup = new Cleanup();
  private readonly scene: LineScene;
  private readonly store: LineStore;
  private readonly host: HTMLElement;
  private readonly win: Window & typeof globalThis;
  private readonly pins: LinePins;
  private readonly text: LineText;
  onSelection?: (state?: LineSelection) => void;
  private readonly byId = new Map<string, CanvasLine>();
  private readonly styles: Record<LineTool, LineStyle> = {
    line: {...baseStyle, sketch: true},
    arrow: {...baseStyle, sketch: true, end: 'arrow'},
  };
  private tool?: LineTool;
  private selected?: string;
  private controls?: LineSelection;
  private file?: unknown;
  private drag?: Gesture;
  private frame?: number;
  private pending?: PointerEvent;
  private previous?: {
    time: number;
    id: string;
    kind: string;
    index: number;
    at: Point;
  };
  private scale = 1;

  constructor(
    private readonly board: Board,
    private readonly notify: (message: string) => void,
  ) {
    this.host = board.wrapperEl;
    this.win = this.host.ownerDocument.defaultView!;
    try {
      this.scene = new LineScene(board.canvasEl);
      this.cleanup.add(() => this.scene.destroy());
      this.store = new LineStore(board, cards => this.refresh(cards));
      this.cleanup.add(() => this.store.destroy());
      this.pins = new LinePins(
        this.win.MutationObserver,
        id => this.card(id)?.nodeEl,
        ids => this.repaint(ids),
      );
      this.cleanup.add(() => this.pins.destroy());
      this.text = new LineText(
        board,
        this.scene.root,
        ids => this.repaint(ids),
        (line, anchor) => this.store.remember(line, anchor),
      );
      this.cleanup.add(() => this.text.destroy());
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

  connectInk(ink: {
    stop(): void;
    eraseLine?: (x: number, y: number) => boolean;
  }) {
    ink.eraseLine = (x, y) => this.erase(x, y);
    this.cleanup.add(() => {
      ink.eraseLine = undefined;
    });
    this.exitInk = () => ink.stop();
  }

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
    const points = this.text.contours(line.id)?.[0];
    return points
      ? {...line, points}
      : resolveLine(line, id => this.card(id)?.getBBox?.());
  }
  private card(id: string) {
    return this.board.nodes.get(id) as
      (Card & {getData(): Record<string, unknown>}) | undefined;
  }
  private paint(line: CanvasLine) {
    const contours = this.text.contours(line.id);
    if (contours?.length === 0) {
      if (line.id === this.selected) this.exit();
      this.scene.remove(line.id);
      return;
    }
    const shape = this.resolve(line);
    this.scene.paint(shape, contours);
    if (line.id === this.selected) this.scene.handles(shape);
  }
  private repaint(ids: ReadonlySet<string>) {
    for (const id of ids) {
      const line = this.byId.get(id);
      if (line && id !== this.drag?.draft.id) this.paint(line);
    }
  }
  private refresh(cards?: ReadonlySet<string>) {
    const file = this.board.view.file;
    const rows = this.store.all() ?? [];
    if (file !== this.file) {
      this.exit();
      this.file = file;
      this.text.destroy();
      this.byId.forEach(line => {
        this.pins.update(line);
        this.scene.remove(line.id);
      });
      this.byId.clear();
      cards = undefined;
    }
    if (
      this.drag &&
      this.drag.before &&
      !rows.some(row => sameData(row, this.drag?.before))
    )
      this.cancel();
    const dirty = new Set<string>();
    for (const line of rows) {
      const before = this.byId.get(line.id);
      if (before === line) continue;
      this.pins.update(before, line);
      if (!sameData(before, line)) {
        attempt('line annotation', () => this.text.update(before, line));
        dirty.add(line.id);
      }
      this.byId.set(line.id, line);
    }
    // readLines guarantees unique IDs. After the upserts, all current
    // IDs are present, so equal sizes rule out any removals.
    if (this.byId.size > rows.length) {
      const ids = new Set(rows.map(line => line.id));
      for (const [id, line] of this.byId) {
        if (ids.has(id)) continue;
        this.pins.update(line);
        this.text.update(line);
        this.scene.remove(id);
        this.byId.delete(id);
      }
    }
    attempt('refresh line annotations', () => this.text.sync(cards));
    this.pins.sync(cards, dirty);
    this.repaint(dirty);
    // A background update owns the line data, never the keyboard focus.
    if (this.selected) {
      const current = this.current();
      if (current) this.showControls(current);
      else this.exit();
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
    if (line?.id !== this.selected) {
      this.controls = undefined;
      this.scene.precision = false;
      this.scene.editPoints = false;
    }
    this.selected = line?.id;
    this.host.classList.toggle('cp-line-drawing', !!tool);
    this.scene.handles(line && this.resolve(line), line ? this.scene.scale : 1);
    this.showControls(line, tool);
    if (line || tool) this.host.focus({preventScroll: true});
  }

  // Keep the tray open across geometry changes. Actions read the current
  // line at click time, and callbacks from a replaced toolbar are inert.
  private showControls(line?: CanvasLine, tool?: LineTool) {
    if (!line && !tool) {
      this.controls = undefined;
      this.onSelection?.();
      return;
    }
    const style = line ? styleOf(line) : this.styles[tool!];
    if (
      line &&
      this.controls?.edit &&
      this.controls.edit.precision === this.scene.precision &&
      sameData(this.controls.style, style)
    )
      return;
    this.scale = this.scene.scale;
    const active = () =>
      this.controls === controls && !this.drag && !this.blocked();
    const edit = (run: (current: CanvasLine) => void) => () => {
      const current = this.current();
      if (current && active()) run(current);
    };
    const controls: LineSelection = {
      tool:
        tool ??
        (style.start === 'none' && style.end === 'none' ? 'line' : 'arrow'),
      style,
      change: update => {
        if (!active()) return;
        const current = this.current();
        if (current) {
          const next = {...current, ...update};
          if (update.sketch && !next.sketchSeed)
            next.sketchSeed = newSketchSeed();
          this.save(current, next);
        } else if (tool) {
          Object.assign(this.styles[tool], update);
          this.select(undefined, tool);
        }
      },
      edit: line
        ? {
            precision: this.scene.precision,
            togglePrecision: edit(current => {
              this.scene.precision = !this.scene.precision;
              this.select(current);
            }),
            duplicate: edit(current => this.duplicate(current)),
            remove: edit(current => this.save(current)),
            straighten: edit(current =>
              this.save(current, this.straight(current)),
            ),
          }
        : undefined,
    };
    this.controls = controls;
    this.onSelection?.(controls);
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
    if (after) after = this.text.prepare(before, after);
    if (!attempt('save line', () => this.store.commit(before, after))) {
      if (before) this.paint(before);
      else if (after) this.scene.remove(after.id);
      this.notify(
        label(
          '未能保存线条，请检查画布锁定状态或外部修改。',
          'Line not saved. Check for a locked or changed canvas.',
        ),
      );
      this.refresh();
      return;
    }
    attempt('update line text', () => this.text.update(before, after));
    if (before && !after) {
      this.byId.delete(before.id);
      this.scene.remove(before.id);
    }
    if (after) {
      this.byId.set(after.id, after);
      this.paint(after);
      const type =
        after.start === 'none' && after.end === 'none' ? 'line' : 'arrow';
      this.styles[type] = styleOf(after);
    }
    this.pins.update(before, after);
    const dirty = new Set<string>();
    this.pins.sync(new Set(), dirty);
    this.repaint(dirty);
    this.select(after);
  }
  private duplicate(line: CanvasLine) {
    const offset = 24 / this.scene.scale;
    const copy = translated(this.resolve(line), [offset, offset]);
    copy.id = crypto.randomUUID();
    copy.textAnchor = null;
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
    if (line) {
      const prev = this.previous;
      this.previous = {time: e.timeStamp, id: line.id, kind, index, at: origin};
      if (
        prev &&
        prev.id === line.id &&
        prev.kind === kind &&
        prev.index === index &&
        e.timeStamp - prev.time < 360 &&
        distance(prev.at, origin) * this.scene.scale < 6
      ) {
        this.previous = undefined;
        if (kind === 'move' && line.points.length > 2) {
          this.scene.editPoints = !this.scene.editPoints;
          this.scene.handles(this.resolve(line));
          return;
        }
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
          sketchSeed: newSketchSeed(),
          points: [origin, origin],
        };
    const handle = grip && this.scene.gripPosition(grip);
    this.host.setPointerCapture(e.pointerId);
    this.drag = {
      file: this.board.view.file,
      pointer: e.pointerId,
      origin,
      precision: this.scene.precision,
      offset: handle ? delta(handle, origin) : [0, 0],
      before: line,
      base,
      draft: base,
      kind,
      index,
      moved: false,
    };
  };
  private sample(e: PointerEvent, preview = true) {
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
    const {draft, target} = dragLine(
      g,
      at,
      e.shiftKey,
      e.metaKey || e.ctrlKey ? p => this.snap(p, scale) : undefined,
    );
    g.draft = draft;
    if (!preview) return;
    this.scene.highlight(target, scale);
    this.scene.paint(draft);
    if (g.before) this.scene.handles(draft, scale, true);
  }
  private readonly move = (e: PointerEvent) => {
    if (this.drag?.pointer !== e.pointerId || !(e.buttons & 1)) return;
    this.consume(e);
    this.pending = e;
    if (this.frame !== undefined) return;
    this.frame = this.win.requestAnimationFrame(() => {
      const sample = this.pending;
      this.frame = undefined;
      this.pending = undefined;
      if (sample) this.sample(sample);
    });
  };
  private stopPreview() {
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.pending = undefined;
  }
  private readonly up = (e: PointerEvent) => {
    if (this.drag?.pointer !== e.pointerId) return;
    this.consume(e);
    this.stopPreview();
    try {
      this.sample(e, false);
      const g = this.drag;
      if (!g?.moved || sameData(g.before, g.draft)) return;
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
    this.stopPreview();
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
