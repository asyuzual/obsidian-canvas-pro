/**
 * ViewportAdapter: the only place that knows how Obsidian's canvas looks
 * inside. It reads the page structure (class names and inline styles), not
 * internal JavaScript fields, so it is the one file to fix if Obsidian
 * changes.
 *
 * Observed in Obsidian 1.15.1:
 * - `.canvas` is the transformed layer:
 *   `translate(a, b) scale(s) translate(c, d)`.
 * - Each card is a `.canvas-node` with `transform: translate(x, y)` and
 *   `width` / `height` equal to the numbers in the .canvas file.
 * - When zoomed out, `.canvas-node-content` is swapped for
 *   `.canvas-node-placeholder`; when zooming back in, the content element
 *   comes back empty for a moment before its text is rendered.
 * - Only cards near the viewport are in the DOM.
 */

/** Canvas scale from the layer's transform, or null if not found. */
export function parseScale(transform: string): number | null {
  const m = /scale\(\s*([\d.eE+-]+)/.exec(transform);
  if (!m) return null;
  const s = Number(m[1]);
  return Number.isFinite(s) && s > 0 ? s : null;
}

/** The first translate(x, y) in a transform, or null. */
export function parseTranslate(
  transform: string,
): {x: number; y: number} | null {
  const m = /translate\(\s*([\d.eE+-]+)px\s*,\s*([\d.eE+-]+)px\s*\)/.exec(
    transform,
  );
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  return Number.isFinite(x) && Number.isFinite(y) ? {x, y} : null;
}

/** Key that matches a DOM node to a card by its rectangle. */
export function rectKey(r: {
  x: number;
  y: number;
  width: number;
  height: number;
}): string {
  return [r.x, r.y, r.width, r.height].map(n => Math.round(n)).join(',');
}

/** Class of the overlay element the renderer adds to the layer. */
export const OVERLAY_CLASS = 'canvas-lod-overlay';

function isOwn(target: Node): boolean {
  const el = target instanceof Element ? target : target.parentElement;
  return !!el?.closest(`.${OVERLAY_CLASS}`);
}

/**
 * Whether Obsidian is not showing a card's content: it shows the
 * placeholder, or it has just swapped the placeholder out and has not yet
 * rendered the text (a brief gap when zooming in).
 */
function isUnloaded(node: Element): boolean {
  const container = node.querySelector(':scope > .canvas-node-container');
  if (!container) return false;
  if (container.querySelector(':scope > .canvas-node-placeholder')) return true;
  const content = container.querySelector(':scope > .canvas-node-content');
  return !!content && (content.textContent ?? '').trim() === '';
}

/** A node on the canvas, as the page shows it right now. */
export interface NodeState {
  el: HTMLElement;
  rect: {x: number; y: number; width: number; height: number};
  group: boolean;
  /** Obsidian is showing a placeholder instead of the content (never true
   * for groups) */
  unloaded: boolean;
  /** the card is open for editing */
  editing: boolean;
}

export interface ViewportState {
  scale: number;
  /** nodes currently in the page (only those near the viewport) */
  nodes: NodeState[];
}

export class ViewportAdapter {
  private readonly observer: MutationObserver;
  private frame = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly onChange: () => void,
  ) {
    // Ignore changes inside our own overlay, or every redraw would
    // trigger another one.
    this.observer = new MutationObserver(records => {
      if (records.some(r => !isOwn(r.target))) this.schedule();
    });
  }

  /** The transformed layer the overlay lives in. */
  layer(): HTMLElement | null {
    return this.root.querySelector<HTMLElement>('.canvas');
  }

  start() {
    // Watch the whole canvas area: the layer's transform changes on pan and
    // zoom, nodes come and go, and content is swapped for placeholders.
    this.observer.observe(this.root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    this.schedule();
  }

  stop() {
    this.observer.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
  }

  /** Coalesces bursts of DOM changes into one update per frame. */
  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.onChange();
    });
  }

  read(): ViewportState | null {
    const layer = this.layer();
    if (!layer) return null;
    const scale = parseScale(layer.style.transform);
    if (scale === null) return null;
    const nodes: NodeState[] = [];
    for (const el of Array.from(
      layer.querySelectorAll<HTMLElement>('.canvas-node'),
    )) {
      const group = el.classList.contains('canvas-node-group');
      const pos = parseTranslate(el.style.transform);
      const width = parseFloat(el.style.width);
      const height = parseFloat(el.style.height);
      if (!pos || !Number.isFinite(width) || !Number.isFinite(height)) continue;
      nodes.push({
        el,
        rect: {...pos, width, height},
        group,
        unloaded: !group && isUnloaded(el),
        editing: el.classList.contains('is-editing'),
      });
    }
    return {scale, nodes};
  }
}
