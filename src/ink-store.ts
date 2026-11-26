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
  applyHistory(...args: unknown[]): unknown;
  clear(): void;
}

export function supportsInkStore(value: unknown): value is InkCanvas {
  const c = value as Partial<InkCanvas> | null;
  return !!(
    c?.data &&
    c.view &&
    typeof c.nodes?.get === 'function' &&
    Array.isArray(c.history?.data) &&
    typeof c.requestPushHistory?.run === 'function' &&
    typeof c.getData === 'function' &&
    typeof c.pushHistory === 'function' &&
    typeof c.requestSave === 'function' &&
    typeof c.importData === 'function' &&
    typeof c.applyHistory === 'function' &&
    typeof c.clear === 'function'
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

/** Obsidian sets the top-level data immediately after importData (including
 * for native undo/redo). Run listeners in a microtask once that finishes. */
export class InkStore {
  private readonly listeners = new Set<() => void>();
  private readonly restore: Array<() => void> = [];
  private pending = false;

  constructor(private readonly canvas: InkCanvas) {
    stores.add(this);
    for (const key of ['importData', 'requestSave', 'clear'] as const) {
      const original = Object.getOwnPropertyDescriptor(canvas, key);
      const previous = canvas[key];
      const wrapped = (...args: unknown[]) => {
        const result = Reflect.apply(previous, canvas, args) as unknown;
        if (this.listeners.size && !this.pending) {
          this.pending = true;
          queueMicrotask(() => {
            this.pending = false;
            for (const listener of this.listeners) listener();
          });
        }
        return result;
      };
      Object.defineProperty(canvas, key, {
        configurable: true,
        writable: true,
        value: wrapped,
      });
      this.restore.push(() => {
        if (canvas[key] !== wrapped) return;
        if (original) Object.defineProperty(canvas, key, original);
        else Reflect.deleteProperty(canvas, key);
      });
    }
  }

  strokes(): InkStroke[] {
    const strokes: InkStroke[] = [...read(this.canvas.data)];
    for (const [nodeId, node] of this.canvas.nodes) {
      for (const stroke of read(node.getData()))
        strokes.push({...stroke, nodeId});
    }
    return strokes;
  }

  subscribe(listener: () => void) {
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
      peers.some(
        peer =>
          !peer.canvas.history.replace ||
          peer.canvas.nodes.get(nodeId)?.isEditing,
      )
    )
      return;

    const current = node.getData();
    const next = withLegacyAnchors(current, anchors);
    if (!next) return;
    const changed: InkStore[] = [];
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
      changed.push(peer);
    }
    c.requestSave(false);
    for (const peer of changed)
      if (peer !== this) for (const notify of peer.listeners) notify();
  }

  private write(stroke: InkStroke, adding: boolean) {
    const c = this.canvas;
    const node =
      stroke.nodeId === undefined ? undefined : c.nodes.get(stroke.nodeId);
    if (stroke.nodeId !== undefined && !node) return false;
    const next = edit(node ? node.getData() : c.data, stroke, adding);
    if (!next) return false;
    c.requestPushHistory.run();
    if (!c.history.data.length) c.pushHistory(c.getData());
    if (node) node.setData(next);
    else c.data = next;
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
      for (const listener of peer.listeners) listener();
    }
    return true;
  }

  destroy() {
    for (const restore of this.restore) restore();
    this.listeners.clear();
    stores.delete(this);
  }
}
