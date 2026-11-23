import {Notice, Plugin, TFile, apiVersion} from 'obsidian';
import type {View} from 'obsidian';
import {cardsFromCanvas, groupsFromCanvas} from './card';
import type {CanvasFileData, NoteMeta} from './card';
import {readScaleFor} from './lod';
import {OverlayRenderer} from './overlay';
import {formatProbe} from './probe';
import type {ProbeFacts} from './probe';
import {ViewportAdapter} from './viewport';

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

/** A canvas view as far as we use it: a view showing a file. */
type CanvasView = View & {file?: TFile | null};

/** Gathers the facts the probe report shows from an open canvas view. */
function collectProbe(view: View): ProbeFacts {
  const canvas = (view as unknown as {canvas?: {scale?: unknown}}).canvas;
  const root = view.containerEl;
  const nodeEls = Array.from(root.querySelectorAll('.canvas-node'));
  const cards = nodeEls.filter(
    el => !el.classList.contains('canvas-node-group'),
  );
  return {
    apiVersion,
    scale: typeof canvas?.scale === 'number' ? canvas.scale : undefined,
    layerTransform:
      root.querySelector<HTMLElement>('.canvas')?.style.transform || undefined,
    cardsInDom: cards.length,
    cardsUnloaded: cards.filter(el =>
      el.querySelector('.canvas-node-placeholder'),
    ).length,
    groupsInDom: nodeEls.length - cards.length,
    baseFontPx: baseFontPx(),
    readScale: readScaleFor(baseFontPx()),
  };
}

/** Keeps the overlay of one open canvas view in step with its file. */
class CanvasController {
  private readonly adapter: ViewportAdapter;
  private readonly renderer = new OverlayRenderer();
  filePath: string | undefined;

  constructor(
    private readonly plugin: CanvasLodPlugin,
    readonly view: CanvasView,
  ) {
    this.adapter = new ViewportAdapter(view.containerEl, () => this.update());
    this.adapter.start();
    void this.reload();
  }

  /** Re-reads the .canvas file and rebuilds the cards. */
  async reload() {
    const file = this.view.file;
    this.filePath = file?.path;
    if (!file) {
      this.renderer.setData([], []);
      return;
    }
    const {app} = this.plugin;
    let data: CanvasFileData;
    try {
      data = JSON.parse(await app.vault.cachedRead(file)) as CanvasFileData;
    } catch {
      return; // half-written or invalid file: keep the old cards
    }
    const lookupNote = (path: string): NoteMeta | undefined => {
      const fm = app.metadataCache.getCache(path)?.frontmatter;
      if (!fm) return undefined;
      return {
        title: typeof fm.title === 'string' ? fm.title : undefined,
        summary: typeof fm.summary === 'string' ? fm.summary : undefined,
      };
    };
    this.renderer.setData(
      cardsFromCanvas(data, lookupNote),
      groupsFromCanvas(data),
    );
    this.update();
  }

  update() {
    const layer = this.adapter.layer();
    const state = this.adapter.read();
    if (!layer || !state) return;
    this.renderer.render(layer, state, readScaleFor(baseFontPx()));
  }

  destroy() {
    this.adapter.stop();
    this.renderer.destroy();
  }
}

export default class CanvasLodPlugin extends Plugin {
  private readonly controllers = new Map<View, CanvasController>();

  async onload() {
    this.addCommand({
      id: 'probe-canvas',
      name: 'Probe the open canvas (copies a report to the clipboard)',
      callback: () => this.probe(),
    });

    this.app.workspace.onLayoutReady(() => this.syncViews());
    this.registerEvent(
      this.app.workspace.on('layout-change', () => this.syncViews()),
    );
    // The text size or theme changed: measure the note text size again.
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        cachedBaseFontPx = undefined;
        for (const c of this.controllers.values()) c.update();
      }),
    );
    this.registerEvent(
      this.app.workspace.on('file-open', () => this.syncViews()),
    );
    this.registerEvent(
      this.app.vault.on('modify', file => {
        for (const c of this.controllers.values()) {
          if (c.filePath === file.path) void c.reload();
        }
      }),
    );
    // A note card's frontmatter changed: its title may have too.
    this.registerEvent(
      this.app.metadataCache.on('changed', () => {
        for (const c of this.controllers.values()) void c.reload();
      }),
    );
  }

  onunload() {
    for (const c of this.controllers.values()) c.destroy();
    this.controllers.clear();
  }

  /** Attaches to new canvas views, detaches from closed ones. */
  private syncViews() {
    const open = new Set<View>(
      this.app.workspace.getLeavesOfType('canvas').map(l => l.view),
    );
    for (const [view, c] of this.controllers) {
      if (!open.has(view)) {
        c.destroy();
        this.controllers.delete(view);
      }
    }
    for (const view of open) {
      const c = this.controllers.get(view);
      if (!c) {
        this.controllers.set(view, new CanvasController(this, view));
      } else if (c.filePath !== (view as CanvasView).file?.path) {
        void c.reload(); // same view, different canvas file
      }
    }
  }

  /** Copies a readable report about the open canvas to the clipboard. */
  private async probe() {
    const view: View | undefined = this.app.workspace.getMostRecentLeaf()?.view;
    if (!view || view.getViewType() !== 'canvas') {
      new Notice('Canvas LOD：先打开一个 canvas。');
      return;
    }
    const text = formatProbe(collectProbe(view));
    console.log(`[canvas-lod]\n${text}`);
    await navigator.clipboard.writeText(text);
    new Notice(text, 8000);
  }
}
