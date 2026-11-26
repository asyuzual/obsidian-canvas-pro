import {label, setReleaseLanguage} from './language';
import {Notice, Plugin, apiVersion, getLanguage} from 'obsidian';
import type {FileView, View} from 'obsidian';
import {CanvasInk, supportsInk} from './canvas-ink';
import {CanvasDrawings, supportsDrawing} from './canvas-drawing';
import {installEdgeDisplay} from './edge-display';
import {isNativeCanvas, keepNativeContent} from './native-zoom';
import type {NativeCanvas} from './native-zoom';
import {formatProbe} from './probe';
import type {ProbeFacts} from './probe';
import {canZoom, zoomToReadableText} from './readable-zoom';
import {CardTypography} from './reading-size';

declare const BILINGUAL_RELEASE: boolean;

let cachedBaseFontPx: number | undefined;

/**
 * The note text size the user set in Obsidian, in px. Measured on a hidden
 * element, because themes may write `--font-text-size` in other units
 * (rem, em, calc), which cannot be read off the variable directly.
 */
function baseFontPx(): number {
  if (cachedBaseFontPx === undefined) {
    const probe = document.createElement('div');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.fontSize = 'var(--font-text-size)';
    document.body.appendChild(probe);
    cachedBaseFontPx = parseFloat(getComputedStyle(probe).fontSize) || 16;
    probe.remove();
  }
  return cachedBaseFontPx;
}

type CanvasView = View & {canvas?: unknown};

/** Gathers the facts the probe report shows from an open canvas view. */
function collectProbe(view: View): ProbeFacts {
  const canvas = (view as unknown as {canvas?: {scale?: unknown}}).canvas;
  const root = view.containerEl;
  const layer = root.querySelector<HTMLElement>('.canvas');
  const nodeEls = Array.from(
    layer?.querySelectorAll(':scope > .canvas-node') ?? [],
  );
  const cards = nodeEls.filter(
    el => !el.classList.contains('canvas-node-group'),
  );
  return {
    apiVersion,
    scale: typeof canvas?.scale === 'number' ? canvas.scale : undefined,
    layerTransform: layer?.style.transform || undefined,
    cardsInDom: cards.length,
    cardsUnloaded: cards.filter(el =>
      el.querySelector(
        ':scope > .canvas-node-container > .canvas-node-placeholder',
      ),
    ).length,
    groupsInDom: nodeEls.length - cards.length,
    proportional: layer?.classList.contains('canvas-lod-proportional') ?? false,
  };
}

export default class CanvasLodPlugin extends Plugin {
  private readonly native = new Map<
    NativeCanvas,
    {
      typography: CardTypography;
      drawings?: CanvasDrawings;
      ink?: CanvasInk;
      restore: () => void;
    }
  >();
  private readonly unsupported = new WeakSet<View>();
  private readonly edgeDisplays = new Map<HTMLElement, () => void>();

  onload() {
    if (BILINGUAL_RELEASE) setReleaseLanguage(getLanguage());
    this.addCommand({
      id: 'toggle-ink',
      name: label('自由批注：在文字或画布上圈画', 'Draw on text or canvas'),
      checkCallback: checking => {
        const view = this.app.workspace.getMostRecentLeaf()?.view as
          CanvasView | undefined;
        if (view?.getViewType() !== 'canvas' || !isNativeCanvas(view.canvas))
          return false;
        const ink = this.native.get(view.canvas)?.ink;
        if (!ink) return false;
        if (!checking) ink.toggle();
        return true;
      },
    });
    this.addCommand({
      id: 'draw-here',
      name: label('在这里画图（Excalidraw）', 'Draw here with Excalidraw'),
      checkCallback: checking => {
        const view = this.app.workspace.getMostRecentLeaf()?.view as
          CanvasView | undefined;
        if (view?.getViewType() !== 'canvas' || !isNativeCanvas(view.canvas))
          return false;
        const drawings = this.native.get(view.canvas)?.drawings;
        if (!drawings) return false;
        if (!checking) void drawings.start();
        return true;
      },
    });

    this.addCommand({
      id: 'probe-canvas',
      name: label(
        '检查当前画布（复制报告到剪贴板）',
        'Probe the open canvas (copies a report to the clipboard)',
        'Probe the open canvas (copies a report to the clipboard)',
      ),
      callback: () => this.probe(),
    });

    this.addCommand({
      id: 'zoom-to-readable-text',
      name: label('整体放大到可读字号', 'Zoom to a readable text size'),
      checkCallback: checking => {
        const view = this.app.workspace.getMostRecentLeaf()?.view as
          CanvasView | undefined;
        if (view?.getViewType() !== 'canvas' || !canZoom(view.canvas))
          return false;
        if (!checking) zoomToReadableText(view.canvas, baseFontPx());
        return true;
      },
    });

    this.app.workspace.onLayoutReady(() => this.syncViews());
    this.registerEvent(
      this.app.workspace.on('layout-change', () => this.syncViews()),
    );
    // The text size or theme changed: measure the note text size again.
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        cachedBaseFontPx = undefined;
        for (const {typography} of this.native.values()) typography.refresh();
      }),
    );
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => this.syncViews()),
    );
    this.registerEvent(
      this.app.workspace.on('file-open', () => this.syncViews()),
    );
  }

  onunload() {
    for (const {restore, typography, drawings, ink} of this.native.values()) {
      ink?.destroy();
      drawings?.destroy();
      typography.destroy();
      restore();
    }
    this.native.clear();
    for (const stop of this.edgeDisplays.values()) stop();
    this.edgeDisplays.clear();
  }

  /** Attaches to new canvas views, detaches from closed ones. */
  private syncViews() {
    const open = new Set<View>(
      this.app.workspace.getLeavesOfType('canvas').map(l => l.view),
    );
    const layers = new Set<HTMLElement>();
    for (const view of open) {
      const layer = view.containerEl.querySelector<HTMLElement>('.canvas');
      if (!layer) continue;
      layers.add(layer);
      if (!this.edgeDisplays.has(layer))
        this.edgeDisplays.set(layer, installEdgeDisplay(layer));
    }
    for (const [layer, stop] of this.edgeDisplays) {
      if (!layers.has(layer)) {
        stop();
        this.edgeDisplays.delete(layer);
      }
    }
    const canvases = new Set(
      [...open].map(view => (view as CanvasView).canvas),
    );
    for (const [canvas, {restore, typography, drawings, ink}] of this.native) {
      if (!canvases.has(canvas)) {
        ink?.destroy();
        drawings?.destroy();
        typography.destroy();
        restore();
        this.native.delete(canvas);
      }
    }

    for (const view of open) {
      const {canvas} = view as CanvasView;
      if (!canvas) continue;
      if (isNativeCanvas(canvas)) {
        if (this.native.has(canvas)) continue;
        const restore = keepNativeContent(canvas);
        if (restore) {
          this.native.set(canvas, {
            restore,
            ink: supportsInk(canvas) ? new CanvasInk(canvas) : undefined,
            drawings: supportsDrawing(canvas)
              ? new CanvasDrawings(this.app, view as FileView, canvas)
              : undefined,
            typography: new CardTypography(canvas),
          });
          continue;
        }
      }
      if (!this.unsupported.has(view)) {
        this.unsupported.add(view);
        new Notice(
          label(
            'Canvas in Flow：此版本的 Canvas 无法启用等比缩放，当前使用 Obsidian 的默认显示。',
            'Canvas in Flow: This version of Canvas uses the default Obsidian zoom.',
          ),
        );
      }
    }
  }

  /** Copies a readable report about the open canvas to the clipboard. */
  private async probe() {
    const view: View | undefined = this.app.workspace.getMostRecentLeaf()?.view;
    if (!view || view.getViewType() !== 'canvas') {
      new Notice(
        label(
          'Canvas in Flow：先打开一个 canvas。',
          'Canvas in Flow: Open a canvas first.',
        ),
      );
      return;
    }
    const text = formatProbe(collectProbe(view));
    console.log(`[canvas-lod]\n${text}`);
    await navigator.clipboard.writeText(text);
    new Notice(text, 8000);
  }
}
