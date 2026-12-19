import {attempt} from './lifecycle';

interface Row<T> {
  indexed: boolean;
  fresh: boolean;
  render(value?: T): void;
}

interface Source<T> {
  rows: Set<Row<T>>;
  indexed: number;
  revision: number;
  pending?: 'scheduled' | 'reading';
  change?: 'content' | 'metadata';
}

/** Only mounted rows retain a subscription. Share reads across entrances,
 * without keeping a second cache of the vault's Markdown text. */
export class PreviewFiles<T> {
  private readonly sources = new Map<string, Source<T>>();

  constructor(private read: (path: string) => Promise<T | undefined>) {}

  watch(path: string, indexed: boolean, render: Row<T>['render']) {
    let source = this.sources.get(path);
    if (!source) {
      source = {rows: new Set(), indexed: 0, revision: 0};
      this.sources.set(path, source);
    }
    const row = {indexed, render, fresh: true};
    source.rows.add(row);
    if (indexed) source.indexed++;
    this.schedule(path, source);
    return () => {
      if (!source.rows.delete(row)) return;
      if (indexed) source.indexed--;
      if (!source.rows.size) this.sources.delete(path);
    };
  }

  // Fold a burst of notifications into a single pass over subscribers.
  // Section metadata is resolved at render time, so only content changes
  // supersede a read which has already started.
  invalidate(path: string, metadata = false) {
    const source = this.sources.get(path);
    if (!source) return;
    if (metadata) {
      if (!source.indexed) return;
      source.change ??= 'metadata';
    } else {
      source.change = 'content';
      source.revision++;
      if (source.pending === 'reading') source.pending = undefined;
    }
    this.schedule(path, source);
  }

  private schedule(path: string, source: Source<T>) {
    if (source.pending) return;
    source.pending = 'scheduled';
    queueMicrotask(() => {
      if (source.rows.size) void this.load(path, source);
    });
  }

  private async load(path: string, source: Source<T>) {
    source.pending = 'reading';
    const revision = source.revision;
    let value: T | undefined;
    try {
      value = await this.read(path);
    } catch {
      // An unavailable file renders the path fallback.
    }
    if (source.revision !== revision) return;
    source.pending = undefined;
    const change = source.change;
    source.change = undefined;
    // Rendering can synchronously change the file or attach/detach rows.
    for (const row of [...source.rows]) {
      if (source.revision !== revision) break;
      if (!source.rows.has(row)) continue;
      const changed =
        change === 'content' || (change === 'metadata' && row.indexed);
      if (!row.fresh && !changed) continue;
      row.fresh = false;
      attempt('preview row', () => row.render(value));
    }
  }
}
