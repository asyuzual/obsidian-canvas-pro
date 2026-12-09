import {attempt, Cleanup} from './lifecycle';
import {isTextAnchor} from './text-anchor';
import type {TextAnchor} from './text-anchor';

/** Store points in the coordinate system of their owner. Obsidian copies
 * unknown fields when serializing both the board and each of its nodes. */
const FIELD = 'canvasLodInk';

export interface InkStroke {
  id: string;
  nodeId?: string;
  points: [number, number][];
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
  if (
    !isRecord(v) ||
    typeof v.id !== 'string' ||
    !v.id ||
    typeof v.width !== 'number' ||
    !Number.isFinite(v.width) ||
    v.width <= 0
  )
    return false;
  return (
    Array.isArray(v.points) &&
    v.points.length > 0 &&
    v.points.every(
      p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
    )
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
const validated = new WeakMap<InkField, StoredStroke[]>();

function read(record: JsonRecord) {
  const field = record[FIELD];
  if (!isInkField(field)) return [];
  let strokes = validated.get(field);
  if (!strokes) {
    strokes = field.strokes.filter(isStroke).map(stroke => {
      const {textAnchor, ...ink} = stroke;
      if (textAnchor === undefined) return ink;
      if (textAnchor === null || isTextAnchor(textAnchor))
        return {...ink, textAnchor};
      // Leave unrecognized metadata untouched on disk and skip auto-binding it.
      return {...ink, textAnchor: null, underlineChecked: true};
    });
    validated.set(field, strokes);
  }
  return strokes;
}

function edit(record: JsonRecord, stroke: InkStroke, adding: boolean) {
  const field = record[FIELD];
  if (field !== undefined && !isInkField(field)) return; // Preserve other schema versions.
  const strokes = field?.strokes ?? [];
  const matches = (entry: unknown) => isRecord(entry) && entry.id === stroke.id;
  if (strokes.some(matches) === adding) return;
  const next = {...record};
  const added: StoredStroke = {
    id: stroke.id,
    points: stroke.points,
    width: stroke.width,
  };
  if (stroke.nodeId !== undefined && stroke.textAnchor !== undefined)
    added.textAnchor = stroke.textAnchor;
  if (added.textAnchor === null) added.underlineChecked = true;
  const updated = adding
    ? [...strokes, added]
    : strokes.filter(entry => !matches(entry));
  if (!updated.length && (!field || Object.keys(field).length === 2))
    delete next[FIELD];
  else next[FIELD] = {...field, version: 1, strokes: updated};
  return next;
}

function withLegacyAnchors(
  record: JsonRecord,
  anchors: ReadonlyMap<string, TextAnchor | null>,
) {
  const field = record[FIELD];
  if (!isInkField(field)) return;
  let changed = false;
  const strokes = field.strokes.map(stroke => {
    if (
      !isStroke(stroke) ||
      (stroke.textAnchor !== undefined && stroke.textAnchor !== null) ||
      stroke.underlineChecked !== undefined
    )
      return stroke;
    const textAnchor = anchors.get(stroke.id);
    if (textAnchor === undefined) return stroke;
    changed = true;
    return textAnchor === null
      ? {...stroke, textAnchor, underlineChecked: true}
      : {...stroke, textAnchor};
  });
  if (!changed) return;
  return {...record, [FIELD]: {...field, strokes}};
}

/** Undo can restore a snapshot from before this plugin learned the quote.
 * Carry it onto the same surviving stroke there, preserving the historical
 * Markdown, deleted strokes and the user's position in the redo branch. */
function bindHistory(
  snapshots: unknown[],
  nodeId: string,
  anchors: ReadonlyMap<string, TextAnchor | null>,
) {
  for (let i = 0; i < snapshots.length; i++) {
    const snapshot = snapshots[i];
    if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes)) continue;
    const index = snapshot.nodes.findIndex(
      (node: unknown) => isRecord(node) && node.id === nodeId,
    );
    if (index < 0) continue;
    const updated = withLegacyAnchors(snapshot.nodes[index], anchors);
    if (!updated) continue;
    const nodes = snapshot.nodes.slice();
    nodes[index] = updated;
    snapshots[i] = {...snapshot, nodes};
  }
}

// undefined owns board ink. A null batch replaces the entire drawing.
type Owner = string | undefined;
type Listener = (owners: ReadonlySet<Owner> | null) => void;

export class InkStore {
  private readonly listeners = new Set<Listener>();
  private readonly cleanup = new Cleanup();
  private pending: Set<Owner> | null | undefined;
  private replacing = false;

  constructor(private readonly canvas: InkCanvas) {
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
      const outer = this.replacing;
      const reset =
        key === 'clear' || (key === 'importData' && args[1] !== false);
      this.replacing = outer || reset;
      try {
        const result = Reflect.apply(previous, canvas, args) as unknown;
        if (!outer && this.listeners.size) {
          if (reset) this.invalidate(null);
          else if (key === 'importData') this.imported(args[0]);
          else if (isRecord(args[0]) && typeof args[0].id === 'string')
            this.invalidate(args[0].id);
        }
        return result;
      } finally {
        this.replacing = outer;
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
    const strokes: InkStroke[] = [...read(this.canvas.data)];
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

  /** Record legacy ink matches and reviewed free strokes from the reading view.
   * Replace the current history snapshot so undo still targets the user's
   * preceding edit. Preserve a peer's pending work and its redo branch. */
  bindLegacy(nodeId: string, anchors: ReadonlyMap<string, TextAnchor | null>) {
    const c = this.canvas;
    const node = c.nodes.get(nodeId);
    if (!anchors.size || c.readonly || !c.view.file || !node) return;
    const peers = [...stores].filter(
      peer => peer.canvas.view.file === c.view.file,
    );
    if (
      peers.some(peer => {
        const owner = peer.canvas.nodes.get(nodeId);
        return (
          typeof peer.canvas.history.replace !== 'function' ||
          owner?.isEditing ||
          (owner &&
            (typeof owner.getData !== 'function' ||
              typeof owner.setData !== 'function'))
        );
      })
    )
      return;

    const current = node.getData();
    const next = withLegacyAnchors(current, anchors);
    if (!next) return;
    for (const peer of peers) {
      const board = peer.canvas;
      const owner = board.nodes.get(nodeId);
      if (!owner) continue;
      const data =
        peer === this ? next : withLegacyAnchors(owner.getData(), anchors);
      if (!data) continue;
      board.requestPushHistory.run();
      bindHistory(board.history.data, nodeId, anchors);
      owner.setData(data);
      board.data = board.getData();
      board.history.replace!(board.data);
      peer.invalidate(nodeId);
    }
    c.requestSave(false);
  }

  private write(stroke: InkStroke, adding: boolean) {
    const c = this.canvas;
    const node =
      stroke.nodeId === undefined ? undefined : c.nodes.get(stroke.nodeId);
    if (
      stroke.nodeId !== undefined &&
      (typeof node?.getData !== 'function' ||
        typeof node.setData !== 'function')
    )
      return false;
    const next = edit(node ? node.getData() : c.data, stroke, adding);
    if (!next) return false;
    c.requestPushHistory.run();
    if (!c.history.data.length) c.pushHistory(c.getData());
    if (node) node.setData(next);
    else c.data = next;
    this.invalidate(stroke.nodeId);
    return true;
  }

  private change(stroke: InkStroke, adding: boolean) {
    const c = this.canvas;
    if (c.readonly || !c.view.file || !this.write(stroke, adding)) return false;
    c.requestSave();
    c.requestPushHistory.run(); // Make every completed stroke individually undoable.

    // Two panes can show the same file before the vault save is delivered.
    // Update only the ink in peer models so a concurrent native save keeps
    // both edits. Only the initiating pane schedules a write to the vault.
    for (const peer of stores) {
      if (
        peer === this ||
        peer.canvas.view.file !== c.view.file ||
        !peer.write(stroke, adding)
      )
        continue;
      peer.canvas.data = peer.canvas.getData();
      peer.canvas.pushHistory(peer.canvas.data);
    }
    return true;
  }

  destroy() {
    this.pending = undefined;
    this.listeners.clear();
    stores.delete(this);
    this.cleanup.dispose();
  }
}
