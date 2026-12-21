import {savedCards} from './card-embed-data';
import type {CardIndex} from './card-addresses';

interface FileVersion {
  path: string;
  stat: {mtime: number; size: number};
}

interface Entry {
  file: FileVersion;
  mtime: number;
  size: number;
  lookup: Promise<CardIndex>;
}

// These limits refer to source file sizes, not a heap size estimate. The
// index retains only nodes with valid link IDs. Never cache rendered DOM.
const maxFiles = 8;
const maxBytes = 16 * 1024 * 1024;

/** Reuse the index when an embed scrolls back into view. Vault events are
 * authoritative, including edits with identical timestamps and lengths. */
export class SavedCardIndexes<F extends FileVersion> {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;

  constructor(private readonly read: (file: F) => Promise<string>) {}

  invalidate(path: string) {
    const entry = this.entries.get(path);
    if (!entry) return;
    this.entries.delete(path);
    this.bytes -= entry.size;
  }

  get(file: F, read = this.read): Promise<CardIndex> {
    const {
      path,
      stat: {mtime, size},
    } = file;
    const hit = this.entries.get(path);
    if (hit && hit.file === file && hit.mtime === mtime && hit.size === size) {
      this.entries.delete(path);
      this.entries.set(path, hit);
      return hit.lookup;
    }
    this.invalidate(path);
    const lookup = read(file).then(savedCards);
    if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes)
      return lookup;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size < maxFiles && this.bytes + size <= maxBytes) break;
      this.invalidate(oldest);
    }
    const entry = {file, mtime, size, lookup};
    this.entries.set(path, entry);
    this.bytes += size;
    // Publish only here, never on resolution. An older asynchronous read
    // must neither repopulate a discarded entry nor evict its replacement.
    void lookup.catch(() => {
      if (this.entries.get(path) === entry) this.invalidate(path);
    });
    return lookup;
  }
}
