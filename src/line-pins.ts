import type {CanvasLine} from './line-geometry';

/** Keep the card ID even when its element is absent. Importing the missing
 * card must reconnect its lines without a change to the line data. */
export class LinePins {
  private readonly links = new Map<string, Set<string>>();
  private readonly elements = new Map<string, Element>();
  private readonly targets = new Map<Element, string>();
  private readonly pending = new Set<string>();
  private readonly observer: MutationObserver;

  constructor(
    Observer: typeof MutationObserver,
    private readonly element: (id: string) => Element | undefined,
    private readonly repaint: (ids: ReadonlySet<string>) => void,
  ) {
    this.observer = new Observer(records => {
      const dirty = new Set<string>();
      this.collect(records, dirty);
      this.repaint(dirty);
    });
  }

  private collect(records: MutationRecord[], dirty: Set<string>) {
    for (const record of records) {
      const card = this.targets.get(record.target as Element);
      if (card) for (const id of this.links.get(card) ?? []) dirty.add(id);
    }
  }

  update(before?: CanvasLine, after?: CanvasLine) {
    if (
      before?.from?.node === after?.from?.node &&
      before?.to?.node === after?.to?.node
    )
      return;
    if (before) {
      for (const anchor of [before.from, before.to]) {
        if (!anchor) continue;
        const ids = this.links.get(anchor.node);
        ids?.delete(before.id);
        if (!ids?.size) this.links.delete(anchor.node);
        this.pending.add(anchor.node);
      }
    }
    if (after) {
      for (const anchor of [after.from, after.to]) {
        if (!anchor) continue;
        let ids = this.links.get(anchor.node);
        if (!ids) this.links.set(anchor.node, (ids = new Set()));
        ids.add(after.id);
        this.pending.add(anchor.node);
      }
    }
  }

  // Undefined means a full replacement. An empty set means only lines changed.
  sync(cards: ReadonlySet<string> | undefined, dirty: Set<string>) {
    for (const card of cards ?? this.links.keys()) {
      const ids = this.links.get(card);
      if (!ids) continue;
      this.pending.add(card);
      for (const id of ids) dirty.add(id);
    }
    if (!this.pending.size) return;
    let reconnect = false;
    const added: string[] = [];
    for (const id of this.pending) {
      const before = this.elements.get(id);
      const next = this.links.has(id) ? this.element(id) : undefined;
      if (before === next) continue;
      if (before) {
        // MutationObserver cannot unobserve a single element. Drain queued
        // moves first so disconnecting never drops another card's update.
        if (!reconnect) this.collect(this.observer.takeRecords(), dirty);
        reconnect = true;
        this.elements.delete(id);
      }
      if (next) {
        this.elements.set(id, next);
        added.push(id);
      }
    }
    this.pending.clear();
    if (reconnect) {
      this.observer.disconnect();
      this.targets.clear();
    }
    for (const id of reconnect ? this.elements.keys() : added) {
      const el = this.elements.get(id)!;
      this.targets.set(el, id);
      this.observer.observe(el, {attributes: true, attributeFilter: ['style']});
    }
  }

  destroy() {
    this.observer.disconnect();
    this.links.clear();
    this.targets.clear();
    this.elements.clear();
    this.pending.clear();
  }
}
