import {Cleanup} from './lifecycle';
import {cardPreview} from './native-zoom';
import {CardTextLayout, TextLookup} from './text-anchor';
import type {Point} from './text-anchor';

/** Text ranges live in the preview document or the editor iframe. Both are
 * mapped into the drawing SVG, either card-local or board-wide. */
export class CardInkText {
  private readonly win: Window;
  private readonly lookup = new TextLookup();
  private readonly cleanup = new Cleanup();
  private readonly inner: MutationObserver;
  private readonly resize?: ResizeObserver;
  private frame: HTMLIFrameElement | null = null;
  private doc: Document | null = null;
  private root: HTMLElement | null = null;
  private scroller: Element | null = null;
  private pending = 0;

  constructor(
    private readonly node: HTMLElement,
    private readonly group: SVGGraphicsElement,
    private readonly changed: () => void,
    private readonly scrolled?: (x: number, y: number) => void,
    private readonly previewOnly = false,
  ) {
    const win = node.ownerDocument.defaultView!;
    this.win = win;
    try {
      const outer = new win.MutationObserver(records => {
        if (
          records.some(
            r =>
              (r.attributeName !== 'style' || r.target === node) &&
              !this.group.ownerSVGElement?.contains(r.target) &&
              !(r.target as Element).closest?.(
                '.canvas-lod-ink-overflow, .canvas-lod-ink-card, .canvas-lod-margin-marks',
              ),
          )
        )
          this.schedule();
      });
      this.cleanup.add(() => outer.disconnect());
      outer.observe(node, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: scrolled ? ['class'] : ['class', 'style'],
      });
      this.inner = new win.MutationObserver(records => {
        if (
          !this.root?.isConnected ||
          records.some(r => this.root?.contains(r.target))
        )
          this.schedule();
      });
      if (typeof win.ResizeObserver === 'function') {
        this.resize = new win.ResizeObserver(() => this.schedule());
        this.cleanup.add(() => this.resize?.disconnect());
        this.resize.observe(node);
        // Obsidian can install the plugin stylesheet after mounting its SVG.
        // The card may keep its size while the overlay gains its final bounds.
        if (group.ownerSVGElement) this.resize.observe(group.ownerSVGElement);
      }
      const listeners = new win.AbortController();
      this.cleanup.add(() => listeners.abort());
      const options = {capture: true, signal: listeners.signal};
      node.addEventListener('scroll', this.onScroll, options);
      node.addEventListener('load', this.schedule, options);
      node.ownerDocument.fonts?.addEventListener('loadingdone', this.schedule, {
        signal: listeners.signal,
      });
      this.cleanup.add(() => this.detachEditor());
      this.cleanup.add(() => this.win.cancelAnimationFrame(this.pending));
      this.sync();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  get reading() {
    return !this.node.classList.contains('is-editing') && !!this.root;
  }

  get atOrigin() {
    return !this.scroller?.scrollTop && !this.scroller?.scrollLeft;
  }

  readonly schedule = () => {
    if (!this.pending)
      this.pending = this.win.requestAnimationFrame(() => {
        this.pending = 0;
        this.sync();
        this.changed();
      });
  };

  private readonly onScroll = () => {
    // Card ink scrolls as a group. Board vectors share one SVG across cards.
    if (this.scrolled) this.syncScroll();
    else this.schedule();
  };

  private readonly syncScroll = () => {
    if (!this.scrolled) return;
    const {scrollLeft = 0, scrollTop = 0} = this.scroller ?? {};
    const transform = `translate(${-scrollLeft},${-scrollTop})`;
    if (this.group.getAttribute('transform') !== transform) {
      this.group.setAttribute('transform', transform);
      this.scrolled(scrollLeft, scrollTop);
    }
  };

  private detachEditor() {
    this.inner.disconnect();
    this.doc?.removeEventListener('scroll', this.onScroll, true);
    this.doc?.fonts?.removeEventListener('loadingdone', this.schedule);
  }

  private sync() {
    const editing = this.node.classList.contains('is-editing');
    this.frame =
      editing && !this.previewOnly
        ? this.node.querySelector<HTMLIFrameElement>(
            ':scope > .canvas-node-container > .canvas-node-content.markdown-embed > .markdown-embed-content > iframe.embed-iframe.is-controlled',
          )
        : null;
    const doc = this.frame?.contentDocument ?? null;
    if (this.doc !== doc) {
      this.detachEditor();
      this.doc = doc;
      doc?.addEventListener('scroll', this.onScroll, true);
      doc?.fonts?.addEventListener('loadingdone', this.schedule);
      if (doc)
        this.inner.observe(doc, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style'],
        });
    }
    const preview = editing ? null : cardPreview(this.node);
    const root = editing
      ? (doc?.querySelector<HTMLElement>('.cm-content') ?? null)
      : (preview?.querySelector<HTMLElement>('.markdown-preview-sizer') ??
        preview);
    if (root !== this.root) {
      if (this.root) this.resize?.unobserve(this.root);
      this.root = root;
      if (root) this.resize?.observe(root);
    }
    this.scroller = editing
      ? (doc?.querySelector('.cm-scroller') ?? null)
      : preview;
    this.syncScroll();
  }

  layout(): CardTextLayout | undefined {
    this.sync();
    const matrix = this.group.getScreenCTM();
    if (
      !this.root ||
      !matrix?.a ||
      !matrix.d ||
      !this.root.getClientRects().length
    )
      return;
    const inverse = matrix.inverse();
    const frame = this.frame?.getBoundingClientRect();
    const toLocal = (x: number, y: number): Point => {
      // The editor's client rects omit the outer Canvas camera transform.
      if (frame) {
        x = frame.left + x * matrix.a;
        y = frame.top + y * matrix.d;
      }
      return [
        inverse.a * x + inverse.c * y + inverse.e,
        inverse.b * x + inverse.d * y + inverse.f,
      ];
    };
    return new CardTextLayout(this.root, toLocal, this.lookup);
  }

  destroy() {
    this.cleanup.dispose();
  }
}
