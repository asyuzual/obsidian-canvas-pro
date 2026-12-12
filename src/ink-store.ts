import {attempt, Cleanup} from './lifecycle';
import {isTextAnchor} from './text-anchor';
import type {Point, TextAnchor} from './text-anchor';

/** Store points in the coordinate system of their owner. Obsidian copies
 * unknown fields when serializing both the board and each of its nodes. */
const FIELD = 'canvasLodInk';

export interface InkStroke {
  id: string;
  nodeId?: string;
  points: Point[];
  width: number;
  /** Earlier releases could recognize loops but stored underlines as null. */
  textAnchor?: TextAnchor | null;
  underlineChecked?: true;
}

type JsonRecord = Record<string, unknown>;
type StoredStroke = Omit<InkStroke, 'nodeId'>;
type StrokeData = Omit<StoredStroke, 'textAnchor'> & {textAnchor?: unknown};

interface InkNode {
  isEditing?: boolean;
  getData(): JsonRecord;
  setData(data: JsonRecord): void;
}

export interface InkCanvas {
  data: JsonRecord;
  nodes: ReadonlyMap<string, InkNode>;
  view: {file: unknown};
  readonly: boolean;
  history: {data: unknown[]; replace?(snapshot: JsonRecord): void};
  requestPushHistory: {run(): void};
  pushHistory(data: JsonRecord): void;
  getData(): JsonRecord;
  requestSave(pushHistory?: boolean): void;
  importData(...args: unknown[]): unknown;
  clear(): void;
  addNode?(node: {id: string}): void;
  removeNode?(node: {id: string}): void;
}

type Hook = 'importData' | 'clear' | 'addNode' | 'removeNode';

function canHook(canvas: object, key: Hook) {
  const descriptor = Object.getOwnPropertyDescriptor(canvas, key);
  return descriptor
    ? descriptor.configurable === true
    : Object.isExtensible(canvas);
}

export function supportsInkStore(value: unknown): value is InkCanvas {
  const c = value as Partial<InkCanvas> | null;
  return !!(
    c &&
    isRecord(c.data) &&
    c.view &&
    typeof c.nodes?.get === 'function' &&
    typeof c.nodes[Symbol.iterator] === 'function' &&
    Array.isArray(c.history?.data) &&
    typeof c.requestPushHistory?.run === 'function' &&
    typeof c.getData === 'function' &&
    typeof c.pushHistory === 'function' &&
    typeof c.requestSave === 'function' &&
    typeof c.importData === 'function' &&
    typeof c.clear === 'function' &&
    canHook(c, 'importData') &&
    canHook(c, 'clear')
  );
}

function isRecord(v: unknown): v is JsonRecord {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isStroke(v: unknown): v is StrokeData {
  if (!isRecord(v)) return false;
  const {id, width, points} = v;
  if (
    typeof id !== 'string' ||
    !id ||
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Array.isArray(points) ||
    !points.length
  )
    return false;
  // Array.every skips missing points and missing tuple members.
  for (const p of points) {
    if (
      !Array.isArray(p) ||
      p.length !== 2 ||
      !Number.isFinite(p[0]) ||
      !Number.isFinite(p[1])
    )
      return false;
  }
  return true;
}

function writable(node?: InkNode): node is InkNode {
  return (
    typeof node?.getData === 'function' && typeof node.setData === 'function'
  );
}

interface InkField extends JsonRecord {
  version: 1;
  strokes: unknown[];
}

function isInkField(v: unknown): v is InkField {
  return isRecord(v) && v.version === 1 && Array.isArray(v.strokes);
}

const stores = new Set<InkStore>();
const validated = new WeakMap<unknown[], StoredStroke[]>();
const empty: readonly StoredStroke[] = [];

function read(record: JsonRecord) {
  const field = record[FIELD];
  if (!isInkField(field)) return empty;
  const cached = validated.get(field.strokes);
  if (cached) return cached;
  const strokes = field.strokes.filter(isStroke).map(({textAnchor, ...ink}) => {
    if (textAnchor === undefined) return ink;
    if (textAnchor === null || isTextAnchor(textAnchor))
      return {...ink, textAnchor};
    // Preserve unknown metadata on disk, but never auto-bind it.
    return {...ink, textAnchor: null, underlineChecked: true as const};
  });
  validated.set(field.strokes, strokes);
  return strokes;
}

/** A deferred editor keeps only the last edit per stroke ID. Merge those
 * distinct IDs in one pass without mutating a duplicated card's ink. */
function edit(record: JsonRecord, edits: readonly PeerEdit[]) {
  const field = record[FIELD];
  if (field !== undefined && !isInkField(field)) return;
  const pending = new Map(edits.map(edit => [edit.stroke.id, edit]));
  const previous = field?.strokes ?? [];
  // A corrupt duplicate ID has no unique erasure target. Refuse the
  // whole edit rather than deleting several strokes with one gesture.
  const removals = new Set<string>();
  const strokes: unknown[] = [];
  for (const entry of previous) {
    if (isRecord(entry) && typeof entry.id === 'string') {
      const change = pending.get(entry.id);
      if (change?.adding === false) {
        if (removals.has(entry.id)) return;
        removals.add(entry.id);
        continue;
      }
      if (change) pending.delete(entry.id);
    }
    strokes.push(entry);
  }
  const retained = strokes.length;
  for (const {stroke, adding} of pending.values()) {
    if (!adding) continue;
    const {id, points, width, textAnchor, nodeId} = stroke;
    const added: StoredStroke = {id, points, width};
    if (nodeId !== undefined && textAnchor !== undefined)
      added.textAnchor = textAnchor;
    if (added.textAnchor === null) added.underlineChecked = true;
    strokes.push(added);
  }
  if (retained === previous.length && retained === strokes.length) return;
  const next = {...record};
  if (!strokes.length && field && Object.keys(field).length === 2)
    delete next[FIELD];
  else next[FIELD] = {...field, version: 1, strokes};
  return next;
}

type Matches = ReadonlyMap<string, TextAnchor | null>;
type Bindings = ReadonlyMap<string, Matches>;

function withLegacyAnchors(record: JsonRecord, anchors: Matches) {
  const field = record[FIELD];
  if (!isInkField(field)) return;
  let changed = false;
  const strokes = field.strokes.map(stroke => {
    if (
      !isRecord(stroke) ||
      typeof stroke.id !== 'string' ||
      (stroke.textAnchor !== undefined && stroke.textAnchor !== null) ||
      stroke.underlineChecked !== undefined
    )
      return stroke;
    const textAnchor = anchors.get(stroke.id);
    if (textAnchor === undefined || !isStroke(stroke)) return stroke;
    changed = true;
    return textAnchor === null
      ? {...stroke, textAnchor, underlineChecked: true}
      : {...stroke, textAnchor};
  });
  if (!changed) return;
  return {...record, [FIELD]: {...field, strokes}};
}

/** Touch the first occurrence of each surviving card, once per snapshot.
 * Copy on the first change so unrelated history entries keep their identity. */
function bindHistory(snapshots: unknown[], updates: Bindings) {
  const only = updates.size === 1 ? updates.keys().next().value : undefined;
  // A snapshot index avoids copying the pending IDs for each history entry.
  const targets = new Map<
    string,
    {anchors: Matches; seen: number; node?: JsonRecord; result?: JsonRecord}
  >();
  for (const [id, anchors] of updates) targets.set(id, {anchors, seen: -1});
  for (let i = 0; i < snapshots.length; i++) {
    const snapshot = snapshots[i];
    if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes)) continue;
    let remaining = updates.size;
    let nodes: unknown[] | undefined;
    for (let j = 0; j < snapshot.nodes.length && remaining; j++) {
      const node: unknown = snapshot.nodes[j];
      if (!isRecord(node)) continue;
      const {id} = node;
      if (typeof id !== 'string' || (only !== undefined && id !== only))
        continue;
      const target = targets.get(id);
      if (!target || target.seen === i) continue;
      target.seen = i;
      remaining--;
      // Adjacent snapshots may share an unchanged card.
      if (target.node !== node) {
        target.node = node;
        target.result = withLegacyAnchors(node, target.anchors);
      }
      if (!target.result) continue;
      nodes ??= snapshot.nodes.slice() as unknown[];
      nodes[j] = target.result;
    }
    if (nodes) snapshots[i] = {...snapshot, nodes};
  }
}

// undefined owns board ink. A null batch replaces the entire drawing.
type Owner = string | undefined;
type Listener = (owners: ReadonlySet<Owner> | null) => void;
type WatchPeer = (id: Owner, resume: () => void) => () => void;

interface PeerEdit {
  stroke: InkStroke;
  adding: boolean;
  // A source may reload, undo or close before this editor finishes.
  revision: {canvas?: InkCanvas};
}

interface WaitingPeer {
  file: unknown;
  owner?: InkNode;
  edits: Map<string, PeerEdit>;
  stop?: () => void;
}

export class InkStore {
  private readonly listeners = new Set<Listener>();
  private readonly cleanup = new Cleanup();
  private pending: Set<Owner> | null | undefined;
  private replacing = false;

  private readonly waiting = new Map<Owner, WaitingPeer>();
  private revision: PeerEdit['revision'];

  constructor(
    private readonly canvas: InkCanvas,
    private readonly watchPeer?: WatchPeer,
  ) {
    this.revision = {canvas};
    // Saving already serializes the board in Obsidian. Moving, resizing or
    // editing ordinary cards does not change ink. Track actual changes instead.
    try {
      this.watch('importData');
      this.watch('clear');
    } catch (error) {
      this.cleanup.dispose();
      throw error;
    }
    for (const key of ['addNode', 'removeNode'] as const) {
      // Import, undo and ink edits still work without these optional hooks.
      attempt('ink ' + key, () => this.watch(key));
    }
    stores.add(this);
  }

  private watch(key: Hook) {
    const canvas = this.canvas;
    const original = Object.getOwnPropertyDescriptor(canvas, key);
    const previous = canvas[key];
    if (typeof previous !== 'function' || !canHook(canvas, key)) {
      if (key === 'clear' || key === 'importData')
        throw new Error('Ink cannot watch ' + key);
      return;
    }
    const wrapped = (...args: unknown[]) => {
      if (this.replacing)
        return Reflect.apply(previous, canvas, args) as unknown;
      this.replacing =
        key === 'clear' || (key === 'importData' && args[1] !== false);
      try {
        const result = Reflect.apply(previous, canvas, args) as unknown;
        const data = args[0];
        if (this.replacing) {
          this.resetPeers();
          this.invalidate(null);
        } else if (key === 'importData') {
          if (this.listeners.size) this.imported(data);
        } else if (isRecord(data) && typeof data.id === 'string') {
          if (key === 'removeNode') this.cancelPeer(data.id);
          this.invalidate(data.id);
        }
        return result;
      } finally {
        this.replacing = false;
      }
    };
    Object.defineProperty(canvas, key, {
      configurable: true,
      writable: true,
      value: wrapped,
    });
    this.cleanup.add(() => {
      if (Object.getOwnPropertyDescriptor(canvas, key)?.value !== wrapped)
        return;
      if (original) Object.defineProperty(canvas, key, original);
      else Reflect.deleteProperty(canvas, key);
    });
  }

  private imported(data: unknown) {
    // An additive import can update an existing ID without calling addNode.
    if (!isRecord(data) || !Array.isArray(data.nodes))
      return this.invalidate(null);
    for (const node of data.nodes) {
      if (!isRecord(node) || typeof node.id !== 'string')
        return this.invalidate(null);
      this.invalidate(node.id);
    }
  }

  // Canvas assigns board data after importData and sets card data after
  // addNode. Read the final state once, even for nested mutations and undo.
  private invalidate(id: Owner | null) {
    if (!this.listeners.size || this.pending === null) return;
    if (this.pending === undefined) {
      this.pending = new Set();
      queueMicrotask(() => {
        const batch = this.pending;
        this.pending = undefined;
        if (batch !== undefined)
          for (const listener of this.listeners) listener(batch);
      });
    }
    if (id === null) this.pending = null;
    else this.pending.add(id);
  }

  strokesFor(nodeId: Owner): InkStroke[] {
    if (nodeId === undefined) return [...read(this.canvas.data)];
    const node = this.canvas.nodes.get(nodeId);
    return typeof node?.getData === 'function'
      ? read(node.getData()).map(stroke => ({...stroke, nodeId}))
      : [];
  }

  strokes(): InkStroke[] {
    const strokes = this.strokesFor(undefined);
    for (const [nodeId, node] of this.canvas.nodes) {
      if (typeof node?.getData !== 'function') continue;
      for (const stroke of read(node.getData()))
        strokes.push({...stroke, nodeId});
    }
    return strokes;
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  add(stroke: InkStroke) {
    return isStroke(stroke) && this.change(stroke, true);
  }

  remove(stroke: InkStroke) {
    return this.change(stroke, false);
  }

  bindLegacy(nodeId: string, matches: Matches) {
    this.bindLegacyBatch(new Map([[nodeId, matches]]));
  }

  /** A render may discover many old annotations. Save only once, without
   * adding an undo step or replacing another pane's pending Markdown. */
  bindLegacyBatch(updates: Bindings) {
    const {file} = this.canvas.view;
    if (!updates.size || !file || this.canvas.readonly) return;
    const peers = [...stores].filter(peer =>
      attempt('legacy ink pane', () => peer.canvas.view.file === file),
    );
    const changed = this.bind(updates, peers);
    if (!changed.size) return;
    this.canvas.requestSave(false);
    for (const peer of peers)
      if (peer !== this) attempt('legacy ink sync', () => peer.bind(changed));
  }

  private bind(updates: Bindings, peers?: InkStore[]) {
    const c = this.canvas;
    const changed = new Map<string, Matches>();
    if (c.readonly || typeof c.history.replace !== 'function') return changed;
    for (const [id, matches] of updates) {
      if (
        !matches.size ||
        peers?.some(peer =>
          attempt(
            'legacy ink editor',
            () => peer.canvas.nodes.get(id)?.isEditing,
          ),
        )
      )
        continue;
      attempt('legacy ink card', () => {
        const node = c.nodes.get(id);
        if (!writable(node) || node.isEditing) return;
        const next = withLegacyAnchors(node.getData(), matches);
        if (!next) return;
        if (!changed.size) c.requestPushHistory.run();
        node.setData(next);
        changed.set(id, matches);
        this.invalidate(id);
      });
    }
    if (changed.size) {
      bindHistory(c.history.data, changed);
      c.data = c.getData();
      c.history.replace(c.data);
    }
    return changed;
  }

  private write(id: Owner, edits: readonly PeerEdit[]) {
    const c = this.canvas;
    const node = id === undefined ? undefined : c.nodes.get(id);
    if (id !== undefined && !writable(node)) return false;
    const next = edit(node ? node.getData() : c.data, edits);
    if (!next) return false;
    c.requestPushHistory.run();
    if (!c.history.data.length) c.pushHistory(c.getData());
    if (node) node.setData(next);
    else c.data = next;
    this.invalidate(id);
    return true;
  }

  private cancelPeer(id: Owner) {
    const pending = this.waiting.get(id);
    this.waiting.delete(id);
    if (pending?.stop) attempt('ink edit watcher', pending.stop);
  }

  private resetPeers() {
    delete this.revision.canvas;
    this.revision = {canvas: this.canvas};
    for (const id of this.waiting.keys()) this.cancelPeer(id);
  }

  private mirror(id: Owner, edits: readonly PeerEdit[]) {
    if (!this.write(id, edits)) return;
    const c = this.canvas;
    c.data = c.getData();
    c.pushHistory(c.data);
  }

  // Never call setData while the host owns an active text editor. Queue
  // just the ink deltas, then merge them into the latest card in one step.
  private receive(file: unknown, change: PeerEdit) {
    const c = this.canvas;
    if (c.view.file !== file) return;
    const id = change.stroke.nodeId;
    const owner = id === undefined ? undefined : c.nodes.get(id);
    let pending = this.waiting.get(id);
    if (pending && (pending.file !== file || pending.owner !== owner)) {
      this.cancelPeer(id);
      pending = undefined;
    }
    if (id !== undefined && !owner) return;
    if (pending) {
      pending.edits.set(change.stroke.id, change);
      this.resume(id, pending);
    } else if (owner?.isEditing || c.readonly) {
      const batch: WaitingPeer = {
        file,
        owner,
        edits: new Map([[change.stroke.id, change]]),
      };
      this.waiting.set(id, batch);
      const resume = () => {
        attempt('deferred ink sync', () => this.resume(id, batch));
      };
      queueMicrotask(resume);
      batch.stop = this.watchPeer?.(id, resume);
    } else this.mirror(id, [change]);
  }

  private resume(id: Owner, batch: WaitingPeer) {
    if (this.waiting.get(id) !== batch) return;
    const c = this.canvas;
    if (
      c.view.file !== batch.file ||
      (id !== undefined && c.nodes.get(id) !== batch.owner)
    )
      return this.cancelPeer(id);
    if (batch.owner?.isEditing || c.readonly) return;
    this.cancelPeer(id);
    const edits = [...batch.edits.values()].filter(({revision}) =>
      attempt('ink source', () => revision.canvas?.view.file === batch.file),
    );
    if (edits.length) this.mirror(id, edits);
  }

  private change(stroke: InkStroke, adding: boolean) {
    const c = this.canvas;
    const file = c.view.file;
    const change = {stroke, adding, revision: this.revision};
    if (c.readonly || !file || !this.write(stroke.nodeId, [change]))
      return false;
    this.waiting.get(stroke.nodeId)?.edits.delete(stroke.id);
    c.requestSave();
    c.requestPushHistory.run(); // Make every completed stroke individually undoable.

    // Only the initiating pane saves. An incompatible sibling must not
    // turn a successful local write into a failure or block later panes.
    for (const peer of stores)
      if (peer !== this)
        attempt('ink pane sync', () => peer.receive(file, change));
    return true;
  }

  destroy() {
    this.resetPeers();
    this.pending = undefined;
    this.listeners.clear();
    stores.delete(this);
    this.cleanup.dispose();
  }
}
