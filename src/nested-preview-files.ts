import {attempt} from './lifecycle';

interface Row<T> {
  indexed: boolean;
  dirty: boolean;
  render(value?: T): void;
}

interface Source<T> {
  rows: Set<Row<T>>;
  pending?: Promise<T | undefined>;
}

/** Only mounted rows retain a subscription. Share reads across entrances,
 * without keeping a second cache of the vault's Markdown text. */
export class PreviewFiles<T> {
  private readonly sources = new Map<string, Source<T>>();

  constructor(private read: (path: string) => Promise<T | undefined>) {}

  watch(path: string, indexed: boolean, render: Row<T>['render']) {
    let source = this.sources.get(path);
    if (!source) this.sources.set(path, (source = {rows: new Set()}));
    const row = {indexed, render, dirty: true};
    source.rows.add(row);
    this.load(path, source);
    return () => {
      if (source.rows.delete(row) && !source.rows.size) {
        source.pending = undefined;
        this.sources.delete(path);
      }
    };
  }

  invalidate(path: string, metadata = false) {
    const source = this.sources.get(path);
    if (!source) return;
    // Index updates only affect sections. Resolve them against the latest
    // metadata when the current read finishes, even if it started earlier.
    let changed = false;
    for (const row of source.rows) {
      if (metadata && !row.indexed) continue;
      row.dirty = changed = true;
    }
    if (!changed) return;
    if (!metadata) source.pending = undefined;
    this.load(path, source);
  }

  private load(path: string, source: Source<T>) {
    if (source.pending) return;
    const pending: Promise<T | undefined> = Promise.resolve()
      .then(() => (source.pending === pending ? this.read(path) : undefined))
      .catch(() => undefined);
    source.pending = pending;
    void pending.then(value => {
      if (source.pending !== pending) return;
      source.pending = undefined;
      for (const row of source.rows) {
        if (!row.dirty) continue;
        row.dirty = false;
        attempt('preview row', () => row.render(value));
      }
    });
  }
}
