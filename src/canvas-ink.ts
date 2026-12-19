import {attempt, Cleanup} from './lifecycle';
import {label} from './language';
import {Notice} from 'obsidian';
import {toolButton} from './tool-button';
import {InkLayer} from './ink-layer';
import type {InkCanvas as LayerCanvas} from './ink-layer';
import {InkStore, supportsInkStore} from './ink-store';
import type {InkCanvas, InkStroke} from './ink-store';

type Board = InkCanvas &
  LayerCanvas & {
    wrapperEl: HTMLElement;
    cardMenuEl?: HTMLElement;
    isHoldingSpace?: boolean;
    deselectAll?(): void;
  };

type Tool = 'pen' | 'eraser';

export function supportsInk(value: unknown): value is Board {
  const c = value as Partial<Board> | undefined;
  return (
    supportsInkStore(value) &&
    !!(
      c?.canvasEl?.ownerDocument?.defaultView &&
      c.wrapperEl?.parentElement &&
      typeof c.wrapperEl.setPointerCapture === 'function' &&
      typeof c.wrapperEl.hasPointerCapture === 'function' &&
      typeof c.wrapperEl.releasePointerCapture === 'function'
    )
  );
}

/** Capture ink before Canvas sees a card drag. Wheel, secondary buttons and
 * space-drag still use Canvas navigation, and idle ink has no hit surface. */
export class CanvasInk {
  private tool?: Tool;
  private readonly store: InkStore;
  private readonly layer: InkLayer;
  private readonly pen?: HTMLButtonElement;
  private readonly eraser?: HTMLButtonElement;
  private readonly cleanup = new Cleanup();
  private pointer?: number;
  private gestureFile?: unknown;
  private live?: InkStroke;
  private eraserHit?: (x: number, y: number) => InkStroke | undefined;

  constructor(private readonly canvas: Board) {
    const host = canvas.wrapperEl;
    const win = host.ownerDocument.defaultView!;
    try {
      this.store = new InkStore(canvas, (id, resume) => {
        // Observe only the affected editor and its board lock while a
        // sibling's ink is waiting. No polling or canvas-wide observer.
        const node =
          id === undefined
            ? undefined
            : (canvas as LayerCanvas).nodes.get(id)?.nodeEl;
        const observer = new win.MutationObserver(resume);
        const options = {attributes: true, attributeFilter: ['class']};
        try {
          observer.observe(host, options);
          if (node) observer.observe(node, options);
        } catch (error) {
          observer.disconnect();
          throw error;
        }
        return () => observer.disconnect();
      });
      this.cleanup.add(() => this.store.destroy());
      this.layer = new InkLayer(canvas, updates =>
        this.store.bindLegacyBatch(updates),
      );
      this.cleanup.add(() => this.layer.destroy());
      const renderAll = () => this.layer.show(this.store.strokes());
      this.cleanup.add(
        this.store.subscribe(owners => {
          if (owners === null) return renderAll();
          for (const id of owners)
            this.layer.update(id, this.store.strokesFor(id));
        }),
      );
      const events = new win.AbortController();
      this.cleanup.add(() => events.abort());

      const toolbar = new Cleanup();
      const buttons = attempt('ink toolbar', () =>
        this.installToolbar(toolbar),
      );
      if (buttons) {
        this.pen = buttons.pen;
        this.eraser = buttons.eraser;
        this.cleanup.add(() => toolbar.dispose());
      } else toolbar.dispose();
      this.cleanup.add(() =>
        host.classList.remove('canvas-lod-inking', 'canvas-lod-erasing'),
      );
      this.cleanup.add(() => this.resetGesture());
      this.setTool(undefined);
      // Capture on the wrapper's parent so the native priority pointer handler
      // runs only for gestures left to Canvas.
      const parent = host.parentElement!;
      const capture = {capture: true, signal: events.signal};
      const invalidate = () => this.store.invalidatePeerSnapshot();
      for (const event of ['pointerdown', 'focusin', 'input'])
        host.addEventListener(event, invalidate, capture);
      parent.addEventListener('pointerdown', this.down, capture);
      parent.addEventListener('pointermove', this.move, capture);
      parent.addEventListener('pointerup', this.up, capture);
      parent.addEventListener('pointercancel', this.cancel, capture);
      parent.addEventListener('lostpointercapture', this.cancel, capture);
      const suppressClick = (e: MouseEvent) => {
        if (this.tool && this.isSurface(e.target) && !canvas.isHoldingSpace) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      };
      parent.addEventListener('click', suppressClick, capture);
      parent.addEventListener('dblclick', suppressClick, capture);
      parent.addEventListener(
        'keydown',
        e => {
          if (e.key === 'Escape' && this.tool) {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.setTool(undefined);
          }
        },
        capture,
      );
      win.addEventListener('blur', () => this.resetGesture(), {
        signal: events.signal,
      });
      const lock = new win.MutationObserver(() => {
        if (canvas.readonly && this.tool) this.setTool(undefined);
      });
      this.cleanup.add(() => lock.disconnect());
      lock.observe(host, {attributes: true, attributeFilter: ['class']});
      // Rendering may bind legacy strokes. Wait until setup has succeeded.
      renderAll();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  private installToolbar(toolbar: Cleanup) {
    // The keyboard command still works if either button cannot be mounted.
    const menu =
      this.canvas.cardMenuEl ??
      this.canvas.wrapperEl.querySelector<HTMLElement>('.canvas-card-menu');
    if (typeof menu?.createEl !== 'function') return;
    const pen = toolButton(
      menu,
      toolbar,
      'ink-pen',
      'pen-line',
      label('自由批注：在文字或画布上圈画', 'Draw on text or canvas'),
      () => this.toggle(),
    );
    const eraser = toolButton(
      menu,
      toolbar,
      'ink-eraser',
      'eraser',
      label('按笔擦除', 'Erase a stroke'),
      () => this.setTool(this.tool === 'eraser' ? 'pen' : 'eraser'),
    );
    return {pen, eraser};
  }

  toggle() {
    this.setTool(this.tool === 'pen' ? undefined : 'pen');
  }

  private setTool(tool: Tool | undefined) {
    if (tool && this.canvas.readonly) {
      new Notice(
        label('请先解锁画布再批注。', 'Unlock the canvas before drawing.'),
      );
      return;
    }
    this.resetGesture();
    if (tool && !this.tool)
      attempt('ink selection', () => this.canvas.deselectAll?.());
    this.tool = tool;
    const host = this.canvas.wrapperEl;
    host.classList.toggle('canvas-lod-inking', !!tool);
    host.classList.toggle('canvas-lod-erasing', tool === 'eraser');
    this.pen?.setAttribute('aria-pressed', String(tool === 'pen'));
    this.eraser?.setAttribute('aria-pressed', String(tool === 'eraser'));
    if (this.eraser) this.eraser.hidden = !tool;
    if (tool) host.focus({preventScroll: true});
  }

  private isSurface(target: EventTarget | null) {
    const el = target as Element | null;
    return (
      !!el?.closest &&
      this.canvas.wrapperEl.contains(el) &&
      !el.closest(
        '.canvas-card-menu, .canvas-controls, .canvas-menu, .canvas-mover',
      )
    );
  }

  private readonly down = (e: PointerEvent) => {
    if (
      !this.tool ||
      this.canvas.readonly ||
      e.button !== 0 ||
      !e.isPrimary ||
      this.canvas.isHoldingSpace ||
      !this.isSurface(e.target) ||
      this.pointer !== undefined
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const host = this.canvas.wrapperEl;
    host.focus({preventScroll: true});
    this.pointer = e.pointerId;
    this.gestureFile = this.canvas.view.file;
    host.setPointerCapture(e.pointerId);
    if (this.tool === 'pen') {
      const nodeId = this.layer.anchor(e.clientX, e.clientY);
      this.live = {
        id: crypto.randomUUID(),
        nodeId,
        points: [],
        width: 2.5 / this.layer.scale,
      };
    } else this.eraserHit = this.layer.startEraser();
    this.sample(e);
  };

  private sample(e: PointerEvent) {
    const events =
      e.type === 'pointermove' && e.pointerType === 'pen'
        ? e
            .getCoalescedEvents?.()
            .filter(p => p.pointerId === e.pointerId && (p.buttons & 1) !== 0)
        : undefined;
    const samples = events?.length ? events : [e];
    for (const s of samples) {
      if (this.live) {
        const p = this.layer.point(this.live.nodeId, s.clientX, s.clientY);
        if (!p) continue;
        // Quantize in board units and skip subpixel sensor noise.
        const x = Math.round(p[0] * 100) / 100;
        const y = Math.round(p[1] * 100) / 100;
        const points = this.live.points;
        const prev = points[points.length - 1];
        if (
          !prev ||
          Math.hypot(x - prev[0], y - prev[1]) * this.layer.scale >= 0.65
        )
          points.push([x, y]);
      } else if (this.eraserHit) {
        const hit = this.eraserHit(s.clientX, s.clientY);
        if (hit) this.store.remove(hit);
      }
    }
    if (this.live) this.layer.preview(this.live);
  }

  private readonly move = (e: PointerEvent) => {
    if (this.pointer !== e.pointerId || (e.buttons & 1) === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.canvas.readonly) this.setTool(undefined);
    else if (this.gestureFile !== this.canvas.view.file) this.resetGesture();
    else this.sample(e);
  };

  private readonly up = (e: PointerEvent) => {
    if (this.pointer !== e.pointerId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    try {
      if (!this.canvas.readonly && this.gestureFile === this.canvas.view.file) {
        this.sample(e);
        if (this.live?.points.length) {
          this.layer.finish(this.live);
          if (!this.store.add(this.live))
            new Notice(
              label(
                '这笔批注未保存，请确认卡片仍在当前画布中。',
                'Stroke could not be saved. Check that the card is still on this canvas.',
              ),
            );
        }
      }
    } finally {
      this.resetGesture();
    }
  };

  private readonly cancel = (e: PointerEvent) => {
    if (this.pointer === e.pointerId) this.resetGesture();
  };

  private resetGesture() {
    const id = this.pointer;
    this.pointer = undefined;
    this.gestureFile = undefined;
    if (id !== undefined && this.canvas.wrapperEl.hasPointerCapture(id))
      this.canvas.wrapperEl.releasePointerCapture(id);
    this.live = undefined;
    this.eraserHit = undefined;
    this.layer.preview(null);
  }

  destroy() {
    this.cleanup.dispose();
  }
}
