import type {App} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import {
  identity,
  validAddress,
  validCanvasPath,
  validLinkId,
  type Address,
} from './card-link-data';
import {attempt} from './lifecycle';

const legacy = 'canvas-lod:card-links:1';
const prefix = 'canvas-lod:card-links:2:';
const buckets = 64;
function bucket(id: string) {
  return parseInt(id.slice(0, 2), 16) % buckets;
}

type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

/** Shard by UUID so a rename or copy writes only affected buckets. Read
 * old addresses first and retire them only after a successful migration. */
export class Addresses {
  private readonly parts = new Map<number, Map<string, Address>>();
  private readonly dirty = new Set<number>();
  private migrating = false;
  private scheduled = false;
  private readonly subscribers = new Map<string, Set<() => void>>();
  constructor(
    private store: Storage,
    private warn: () => void,
  ) {
    const old: unknown = attempt(
      'old card addresses',
      () => store.loadLocalStorage(legacy) as unknown,
    );
    if (Array.isArray(old)) {
      this.migrating = true;
      for (const row of old as unknown[]) {
        if (
          !Array.isArray(row) ||
          !validLinkId(row[0]) ||
          !validAddress(row[1])
        )
          continue;
        const key = bucket(row[0]);
        const part = this.part(key);
        if (!part.has(row[0])) part.set(row[0], row[1]);
        this.dirty.add(key);
      }
      this.schedule();
    }
  }
  private part(key: number) {
    let part = this.parts.get(key);
    if (!part) {
      part = new Map<string, Address>();
      const stored: unknown = attempt(
        'read card addresses',
        () => this.store.loadLocalStorage(prefix + key) as unknown,
      );
      if (Array.isArray(stored)) {
        for (const row of stored as unknown[]) {
          if (
            Array.isArray(row) &&
            validLinkId(row[0]) &&
            bucket(row[0]) === key &&
            validAddress(row[1])
          )
            part.set(row[0], row[1]);
        }
      }
      this.parts.set(key, part);
    }
    return part;
  }
  get(id: string) {
    return this.part(bucket(id)).get(id);
  }
  set(id: string, address: Address) {
    const previous = this.get(id);
    if (previous?.path === address.path && previous.node === address.node)
      return;
    const key = bucket(id);
    this.part(key).set(id, address);
    this.dirty.add(key);
    this.schedule();
    for (const notify of [...(this.subscribers.get(id) ?? [])])
      attempt('relocate card', notify);
  }
  watch(id: string, notify: () => void) {
    let group = this.subscribers.get(id);
    if (!group) this.subscribers.set(id, (group = new Set()));
    group.add(notify);
    return () => {
      group.delete(notify);
      if (!group.size) this.subscribers.delete(id);
    };
  }
  rename(oldPath: string, path: string) {
    for (let n = 0; n < buckets; n++) {
      for (const [id, old] of this.part(n)) {
        if (old.path === oldPath || old.path.startsWith(oldPath + '/'))
          this.set(id, {...old, path: path + old.path.slice(oldPath.length)});
      }
    }
  }
  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => this.flush());
  }
  flush() {
    this.scheduled = false;
    try {
      for (const key of this.dirty) {
        this.store.saveLocalStorage(prefix + key, [...this.part(key)]);
        this.dirty.delete(key);
      }
      if (this.migrating) {
        this.store.saveLocalStorage(legacy, null);
        this.migrating = false;
      }
    } catch {
      this.warn();
    }
  }
}

// Resolve only explicit Canvas child entrances. A cycle, a duplicate UUID,
// or an incomplete search must never turn into a guess about ownership.
export class AmbiguousCard extends Error {}

export interface CardIndex {
  (id: string, node?: string): AllCanvasNodeData | undefined;
  children?: string[];
  ambiguous?: (id: string) => boolean;
}
export async function findAddress(
  id: string,
  start: string[],
  read: (path: string) => Promise<CardIndex | undefined>,
): Promise<Address | undefined> {
  const queue = new Set(start);
  const roots = queue.size;
  let visited = 0;
  let match: Address | undefined;
  for (const path of queue) {
    if (visited++ === roots && match) return match;
    if (visited > 256) throw Error('Too many nested canvases');
    const index = await read(path);
    if (!index) continue;
    if (index.ambiguous?.(id)) throw new AmbiguousCard('Ambiguous card');
    const card = index(id);
    if (card && identity(card) === id) {
      if (match) throw new AmbiguousCard('Conflicting card locations');
      match = {path, node: card.id};
    }
    for (const child of index.children ?? [])
      if (validCanvasPath(child)) queue.add(child);
  }
  return match;
}

// Preserve ownership across undo/redo, stopping at deletion, replacement
// or an unrelated identity. Never mutate the host's node objects in place.
export function bindHistory(
  history: {data: unknown[]; current: number} | undefined,
  card: AllCanvasNodeData,
  previous?: string,
) {
  const id = identity(card);
  if (
    !id ||
    !history ||
    !Array.isArray(history.data) ||
    !Number.isInteger(history.current)
  )
    return;
  // Node order is usually stable. Reuse the index across snapshots.
  let position = -1;
  function bind(entry: unknown) {
    const snapshot = entry as {nodes?: AllCanvasNodeData[]} | undefined;
    if (!Array.isArray(snapshot?.nodes)) return false;
    if (snapshot.nodes[position]?.id !== card.id)
      position = snapshot.nodes.findIndex(node => node.id === card.id);
    const old = snapshot.nodes[position];
    if (!old || old.type !== card.type) return false;
    const owner = identity(old);
    if (owner === id) return true;
    if (owner && owner !== previous) return false;
    snapshot.nodes[position] = {
      ...old,
      canvasProId: id,
      canvasProNode: card.id,
    };
    return true;
  }
  if (!bind(history.data[history.current])) return;
  for (const step of [-1, 1]) {
    for (
      let i = history.current + step;
      i >= 0 && i < history.data.length;
      i += step
    ) {
      if (!bind(history.data[i])) break;
    }
  }
}

export class Pending<K extends object, V> {
  private readonly active = new WeakMap<K, Promise<V>>();
  run(key: K, task: () => Promise<V>) {
    const existing = this.active.get(key);
    if (existing) return existing;
    const job = Promise.resolve()
      .then(task)
      .finally(() => this.active.delete(key));
    this.active.set(key, job);
    return job;
  }
}

/** Newer requests cancel only navigation targeting the same leaf. */
export class Navigations {
  private readonly current = new WeakMap<object, object>();
  start(leaf: object) {
    const ticket = {};
    this.current.set(leaf, ticket);
    return () => this.current.get(leaf) === ticket;
  }
}
