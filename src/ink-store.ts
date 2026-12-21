import {attempt, Cleanup} from './lifecycle';
import {sameData} from './json-data';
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
  color?: string;
  /** The pen crossed a card boundary while drawing this stroke. */
  crossing?: true;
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

function isInkColor(value: unknown): value is string {
  return (
    typeof value === 'string' && /^(auto|[1-6]|#[0-9a-fA-F]{6})$/.test(value)
  );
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
    (v.color !== undefined && !isInkColor(v.color)) ||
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

function read(record: JsonRecord): readonly StoredStroke[] {
  const field = record[FIELD];
  if (!isInkField(field)) return empty;
  const cached = validated.get(field.strokes);
  if (cached) return cached;
  const strokes = field.strokes.filter(isStroke).map(({textAnchor, ...ink}) => {
    // The enclosing record owns the ink. An unexpected stored nodeId must
    // never redirect a board erasure to a different card with the same id.
    Reflect.deleteProperty(ink, 'nodeId');
    if (textAnchor === undefined) return ink;
    if (textAnchor === null || isTextAnchor(textAnchor))
      return {...ink, textAnchor};
    // Preserve unknown metadata on disk, but never auto-bind it.
    return {...ink, textAnchor: null, underlineChecked: true as const};
  });
  validated.set(field.strokes, strokes);
  return strokes;
}

// A reused ID must never erase another version of a mark. Compare only
// stored ink, leaving unrelated text and card metadata free to change.
function matchesStroke(entry: JsonRecord, stroke: InkStroke) {
  return (
    isStroke(entry) &&
    entry.width === stroke.width &&
    entry.color === stroke.color &&
    entry.crossing === stroke.crossing &&
    (entry.points === stroke.points || sameData(entry.points, stroke.points)) &&
    sameData(entry.textAnchor, stroke.textAnchor)
  );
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
        // A pane may already have imported a different version, even if
        // the erase was not queued. Compare both local and mirrored edits.
        if (matchesStroke(entry, change.stroke)) continue;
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
    if (stroke.color !== undefined) added.color = stroke.color;
    if (stroke.crossing === true) added.crossing = true;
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
interface Binding {
  before: StoredStroke;
  anchor: TextAnchor | null;
}
type Migrations = ReadonlyMap<string, Binding>;
type Bindings = ReadonlyMap<string, Migrations>;

// Duplicate IDs are ambiguous even when one geometry happens to match.
function duplicateIds(strokes: unknown[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of strokes) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    if (seen.has(entry.id)) duplicates.add(entry.id);
    seen.add(entry.id);
  }
  return duplicates;
}

function withLegacyAnchors(record: JsonRecord, anchors: Migrations) {
  const field = record[FIELD];
  if (!isInkField(field)) return;
  const duplicates = duplicateIds(field.strokes);
  let changed = false;
  const strokes = field.strokes.map(stroke => {
    if (
      !isRecord(stroke) ||
      typeof stroke.id !== 'string' ||
      (stroke.textAnchor !== undefined && stroke.textAnchor !== null) ||
      stroke.underlineChecked !== undefined
    )
      return stroke;
    const binding = anchors.get(stroke.id);
    if (
      !binding ||
      duplicates.has(stroke.id) ||
      !matchesStroke(stroke, binding.before)
    )
      return stroke;
    const textAnchor = binding.anchor;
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
    {anchors: Migrations; seen: number; node?: JsonRecord; result?: JsonRecord}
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
  // Closing a source releases its canvas without retracting saved deltas.
  source: {canvas?: InkCanvas};
  superseded?: boolean;
  addedThenErased?: boolean;
}

interface WaitingPeer {
  file: unknown;
  owner?: InkNode;
  edits: Map<string, PeerEdit>;
  migrations?: Map<string, {binding: Binding; source: PeerEdit['source']}>;
  stop?: () => void;
}

interface PeerSnapshot {
  file: unknown;
  data: JsonRecord;
  slots: Map<string, number>;
}

export class InkStore {
  private readonly listeners = new Set<Listener>();
  private readonly cleanup = new Cleanup();
  private pending: Set<Owner> | null | undefined;
  private replacing = false;
  private mirrored?: PeerSnapshot;

  private readonly waiting = new Map<Owner, WaitingPeer>();
  private readonly source: PeerEdit['source'];

  constructor(
    private readonly canvas: InkCanvas,
    private readonly watchPeer?: WatchPeer,
  ) {
    this.source = {canvas};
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
    const previous: unknown = Reflect.get(canvas, key);
    if (typeof previous !== 'function' || !canHook(canvas, key)) {
      if (key === 'clear' || key === 'importData')
        throw new Error('Ink cannot watch ' + key);
      return;
    }
    const wrapped = (...args: unknown[]) => {
      // Includes additive imports and undo, even when they reuse IDs.
      this.mirrored = undefined;
      if (this.replacing)
        return Reflect.apply(previous, canvas, args) as unknown;
      this.replacing =
        key === 'clear' || (key === 'importData' && args[1] !== false);
      try {
        const result = Reflect.apply(previous, canvas, args) as unknown;
        const data = args[0];
        if (key === 'importData') {
          attempt('verify queued ink', () =>
            this.reconcile(data, this.replacing),
          );
        }
        if (this.replacing) {
          this.cancelWaiting();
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
  bindLegacyBatch(updates: ReadonlyMap<string, Matches>) {
    const {file} = this.canvas.view;
    if (!updates.size || !file || this.canvas.readonly) return;
    const peers = [...stores].filter(peer =>
      attempt('legacy ink pane', () => peer.canvas.view.file === file),
    );
    const prepared = new Map<string, Migrations>();
    for (const [id, matches] of updates) {
      attempt('legacy ink versions', () => {
        const node = this.canvas.nodes.get(id);
        if (!writable(node) || node.isEditing) return;
        const data = node.getData();
        const field = data[FIELD];
        if (!isInkField(field)) return;
        const duplicates = duplicateIds(field.strokes);
        const bindings = new Map<string, Binding>();
        for (const before of read(data)) {
          const anchor = matches.get(before.id);
          if (
            anchor !== undefined &&
            !duplicates.has(before.id) &&
            before.underlineChecked === undefined &&
            !before.textAnchor
          )
            bindings.set(before.id, {before, anchor});
        }
        if (bindings.size) prepared.set(id, bindings);
      });
    }
    const changed = this.bind(prepared, peers);
    if (!changed.size) return;
    this.canvas.requestSave(false);
    for (const peer of peers)
      if (peer !== this)
        attempt('legacy ink sync', () =>
          peer.receiveBindings(file, changed, this.source),
        );
  }

  private receiveBindings(
    file: unknown,
    changes: Bindings,
    source: PeerEdit['source'],
  ) {
    if (this.canvas.view.file !== file) return;
    const ready = new Map<string, Migrations>();
    for (const [id, bindings] of changes) {
      const owner = this.canvas.nodes.get(id);
      if (!owner) continue;
      if (!this.canvas.readonly && !owner.isEditing && !this.waiting.has(id)) {
        ready.set(id, bindings);
        continue;
      }
      const batch = this.defer(file, id, owner);
      batch.migrations ??= new Map();
      for (const [key, binding] of bindings)
        batch.migrations.set(key, {binding, source});
      this.resume(id, batch);
    }
    if (ready.size) this.bind(ready);
  }

  private bind(updates: Bindings, peers?: InkStore[]) {
    const c = this.canvas;
    const changed = new Map<string, Migrations>();
    const file = c.view.file;
    if (c.readonly || typeof c.history.replace !== 'function') return changed;
    for (const [id, matches] of updates) {
      if (
        !matches.size ||
        peers?.some(peer =>
          attempt(
            'legacy ink editor',
            () => !peer.canvas.readonly && peer.canvas.nodes.get(id)?.isEditing,
          ),
        )
      )
        continue;
      attempt('legacy ink card', () => {
        const node = c.nodes.get(id);
        if (!writable(node) || node.isEditing) return;
        if (!changed.size) c.requestPushHistory.run();
        if (
          c.readonly ||
          c.view.file !== file ||
          c.nodes.get(id) !== node ||
          node.isEditing
        )
          return;
        const next = withLegacyAnchors(node.getData(), matches);
        if (!next) return;
        this.mirrored = undefined;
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
    // Flushing native history may commit newer Markdown or replace a card.
    // Merge against the post-flush data, never against a stale snapshot.
    const file = c.view.file;
    c.requestPushHistory.run();
    const prepare = () => {
      if (
        c.readonly ||
        c.view.file !== file ||
        (id !== undefined && c.nodes.get(id) !== node)
      )
        return;
      return edit(node ? node.getData() : c.data, edits);
    };
    let next = prepare();
    if (!next) return false;
    if (!c.history.data.length) {
      c.pushHistory(c.getData());
      next = prepare();
      if (!next) return false;
    }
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

  private cancelWaiting() {
    for (const id of this.waiting.keys()) this.cancelPeer(id);
  }

  // A full import can be a reload, a partial undo, or a redo. Recheck
  // only deltas waiting in sibling panes. Never retain the imported graph
  // or serialize the source again. Board data is assigned after importData.
  private reconcile(data: unknown, replace: boolean) {
    const pending = new Map<Owner, Set<PeerEdit>>();
    for (const peer of stores) {
      if (peer === this) continue;
      for (const [id, batch] of peer.waiting) {
        for (const change of batch.edits.values()) {
          if (change.source !== this.source) continue;
          if (replace) change.superseded = true;
          if (batch.file !== this.canvas.view.file) continue;
          let edits = pending.get(id);
          if (!edits) pending.set(id, (edits = new Set()));
          edits.add(change);
        }
      }
    }
    if (!pending.size || !isRecord(data)) return;
    const check = (id: Owner, owner: JsonRecord) => {
      const edits = pending.get(id);
      if (!edits) return;
      const field = owner[FIELD];
      const marks = new Map<string, JsonRecord | null>();
      if (isInkField(field)) {
        for (const mark of field.strokes)
          if (isRecord(mark) && typeof mark.id === 'string')
            marks.set(mark.id, marks.has(mark.id) ? null : mark);
      } else if (field !== undefined) {
        for (const change of edits) change.superseded = true;
        return;
      }
      for (const change of edits) {
        const mark = marks.get(change.stroke.id);
        // Undoing a queued erasure can expose an addition that this pane
        // never received. In that case the snapshot picks the direction.
        if (change.addedThenErased) change.adding = mark !== undefined;
        change.superseded = change.adding
          ? !mark || !matchesStroke(mark, change.stroke)
          : mark !== undefined;
      }
    };
    if (replace) check(undefined, data);
    pending.delete(undefined);
    if (pending.size && Array.isArray(data.nodes)) {
      for (const node of data.nodes)
        if (isRecord(node) && typeof node.id === 'string') check(node.id, node);
    }
  }

  // The user can start manipulating a different card before Canvas saves it.
  invalidatePeerSnapshot() {
    this.mirrored = undefined;
  }

  // Native saves replace canvas.data. Between saves keep this pane's own
  // node order, edges and metadata. Copy only the array of references and
  // read back the changed card so earlier undo entries remain immutable.
  private peerSnapshot(id: Owner, previous?: PeerSnapshot): PeerSnapshot {
    const c = this.canvas;
    const {file} = c.view;
    const nodes: unknown = c.data.nodes;
    if (
      previous &&
      previous.file === file &&
      previous.data.nodes === nodes &&
      Array.isArray(nodes) &&
      nodes.length === c.nodes.size &&
      previous.slots.size === nodes.length
    ) {
      if (id === undefined) return {...previous, data: c.data};
      const index = previous.slots.get(id);
      const entry: unknown = index === undefined ? undefined : nodes[index];
      if (index !== undefined && isRecord(entry) && entry.id === id) {
        const current = c.nodes.get(id)?.getData();
        if (current?.id === id) {
          const copy: unknown[] = nodes.slice();
          copy[index] = current;
          return {...previous, data: {...c.data, nodes: copy}};
        }
      }
    }
    const data = c.getData();
    const slots = new Map<string, number>();
    if (Array.isArray(data.nodes)) {
      for (const [index, node] of data.nodes.entries())
        if (isRecord(node) && typeof node.id === 'string')
          slots.set(node.id, index);
    }
    return {file, data, slots};
  }

  private mirror(id: Owner, edits: readonly PeerEdit[], deferred = false) {
    const c = this.canvas;
    const previous =
      !deferred && this.mirrored?.data === c.data ? this.mirrored : undefined;
    // A deferred editor or a partially failed write needs a fresh baseline.
    this.mirrored = undefined;
    if (!this.write(id, edits)) return;
    const snapshot = this.peerSnapshot(id, previous);
    c.data = snapshot.data;
    c.pushHistory(c.data);
    this.mirrored = snapshot;
  }

  private defer(file: unknown, id: Owner, owner?: InkNode) {
    const old = this.waiting.get(id);
    if (old && old.file === file && old.owner === owner) return old;
    if (old) this.cancelPeer(id);
    this.mirrored = undefined;
    const batch: WaitingPeer = {file, owner, edits: new Map()};
    this.waiting.set(id, batch);
    const resume = () => {
      attempt('deferred ink sync', () => this.resume(id, batch));
    };
    queueMicrotask(resume);
    batch.stop = this.watchPeer?.(id, resume);
    return batch;
  }

  // Never call setData while the host owns an active text editor. Queue
  // just the ink deltas, then merge them into the latest card in one step.
  private receive(file: unknown, change: PeerEdit) {
    const c = this.canvas;
    if (c.view.file !== file) return;
    const id = change.stroke.nodeId;
    const owner = id === undefined ? undefined : c.nodes.get(id);
    if (id !== undefined && !owner) return;
    if (!owner?.isEditing && !c.readonly && !this.waiting.has(id))
      return this.mirror(id, [change]);
    const pending = this.defer(file, id, owner);
    const prior = pending.edits.get(change.stroke.id);
    if (!change.adding && prior?.adding && prior.source === change.source)
      change = {...change, addedThenErased: true};
    if (change.adding) pending.migrations?.delete(change.stroke.id);
    pending.edits.set(change.stroke.id, change);
    this.resume(id, pending);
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
    // Apply an anchor to the exact legacy geometry before comparing an
    // erasure made against its migrated version. The two steps share a lock.
    if (id !== undefined && batch.migrations?.size) {
      const changes = new Map<string, Binding>();
      for (const [key, {binding, source}] of batch.migrations) {
        if (
          attempt(
            'ink migration source',
            () => !source.canvas || source.canvas.view.file === batch.file,
          )
        )
          changes.set(key, binding);
      }
      if (changes.size) this.bind(new Map([[id, changes]]));
    }
    const edits = [...batch.edits.values()].filter(
      ({source, superseded}) =>
        !superseded &&
        attempt(
          'ink source',
          () => !source.canvas || source.canvas.view.file === batch.file,
        ),
    );
    if (edits.length) this.mirror(id, edits, true);
  }

  private change(stroke: InkStroke, adding: boolean) {
    const c = this.canvas;
    const file = c.view.file;
    const change = {stroke, adding, source: this.source};
    this.mirrored = undefined;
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
    delete this.source.canvas;
    this.mirrored = undefined;
    this.cancelWaiting();
    this.pending = undefined;
    this.listeners.clear();
    stores.delete(this);
    this.cleanup.dispose();
  }
}
