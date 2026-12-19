import {attempt} from './lifecycle';

/** Keep an ID for a detached entrance, without retaining a rendered preview.
 * IntersectionObserver also handles zoom, clipped panes and recycled nodes. */
export class PreviewViewport {
  private readonly elements = new Map<string, HTMLElement>();
  private readonly ids = new WeakMap<Element, string>();
  private readonly visible = new Set<string>();
  private readonly observer?: IntersectionObserver;
  private readonly fallback?: MutationObserver;
  constructor(
    private layer: HTMLElement,
    root: HTMLElement,
    private change: (id: string, visible: boolean) => void,
  ) {
    const win = layer.ownerDocument.defaultView!;
    this.observer = attempt(
      'preview viewport',
      () =>
        new win.IntersectionObserver(
          entries => {
            for (const entry of entries)
              this.update(entry.target, entry.isIntersecting);
          },
          {root},
        ),
    );
    if (!this.observer) {
      this.fallback = new win.MutationObserver(records => {
        for (const record of records) {
          record.removedNodes.forEach(el => this.update(el as Element, false));
          record.addedNodes.forEach(el => this.update(el as Element, true));
        }
      });
      this.fallback.observe(layer, {childList: true});
    }
  }

  private update(el: Element, visible: boolean) {
    const id = this.ids.get(el);
    if (id === undefined || this.elements.get(id) !== el) return;
    visible = visible && el.parentElement === this.layer;
    if (this.visible.has(id) === visible) return;
    if (visible) this.visible.add(id);
    else this.visible.delete(id);
    attempt('preview visibility', () => this.change(id, visible));
  }

  track(id: string, element?: HTMLElement) {
    const previous = this.elements.get(id);
    if (previous === element) return;
    if (previous) {
      this.observer?.unobserve(previous);
      this.elements.delete(id);
      this.visible.delete(id);
      this.ids.delete(previous);
    }
    if (!element) return;
    this.ids.set(element, id);
    this.elements.set(id, element);
    if (this.observer) this.observer.observe(element);
    else if (element.parentElement === this.layer) this.visible.add(id);
  }

  has(id: string) {
    return (
      this.visible.has(id) &&
      this.elements.get(id)?.parentElement === this.layer
    );
  }

  keys() {
    return this.elements.keys();
  }

  destroy() {
    this.observer?.disconnect();
    this.fallback?.disconnect();
    this.elements.clear();
    this.visible.clear();
  }
}
