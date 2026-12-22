import type {DrawingStoreHost} from './drawing-host';
import {onCanvasImport} from './canvas-import';
import {sameData} from './json-data';
import {attempt} from './lifecycle';
import {maxPoints, type CanvasLine, type Anchor} from './line-geometry';

const field = 'canvasProLines';
const ends = new Set(['none', 'arrow', 'triangle', 'dot', 'bar']);
function point(p: unknown) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Math.abs(p[0]) < 1e12 &&
    Math.abs(p[1]) < 1e12
  );
}
function anchor(a?: Anchor) {
  return (
    a === undefined ||
    !!(
      a &&
      typeof a.node === 'string' &&
      a.node &&
      Number.isFinite(a.u) &&
      Number.isFinite(a.v) &&
      a.u >= 0 &&
      a.u <= 1 &&
      a.v >= 0 &&
      a.v <= 1 &&
      (a.u === 0 || a.u === 1 || a.v === 0 || a.v === 1)
    )
  );
}

export function validLine(value: unknown): value is CanvasLine {
  const v = value as CanvasLine | null;
  if (
    !v ||
    typeof v.id !== 'string' ||
    !v.id ||
    !Array.isArray(v.points) ||
    v.points.length < 2 ||
    v.points.length > maxPoints
  )
    return false;
  for (const p of v.points) if (!point(p)) return false;
  return (
    (v.sketchSeed === undefined ||
      (Number.isInteger(v.sketchSeed) &&
        v.sketchSeed > 0 &&
        v.sketchSeed < 0x7fffffff)) &&
    (v.arc === undefined || v.arc === true) &&
    typeof v.color === 'string' &&
    /^(auto|[1-6]|#[0-9a-f]{6})$/i.test(v.color) &&
    Number.isFinite(v.width) &&
    v.width > 0 &&
    v.width <= 32 &&
    typeof v.smooth === 'boolean' &&
    typeof v.sketch === 'boolean' &&
    ['solid', 'dash', 'dot'].includes(v.dash) &&
    ends.has(v.start) &&
    ends.has(v.end) &&
    anchor(v.from) &&
    anchor(v.to) &&
    (v.tail === undefined || point(v.tail)) &&
    (v.tip === undefined || point(v.tip))
  );
}

type Data = Record<string, unknown>;
const empty: CanvasLine[] = [];
export function readLines(data: Data): CanvasLine[] | undefined {
  const value = data[field] as {version?: unknown; lines?: unknown} | undefined;
  if (value === undefined) return empty;
  if (value?.version !== 1 || !Array.isArray(value.lines)) return;
  const ids = new Set<string>();
  for (const line of value.lines) {
    if (!validLine(line) || ids.has(line.id)) return;
    ids.add(line.id);
  }
  return value.lines as CanvasLine[];
}

// Only replace a line if its saved geometry still matches the drag start.
// This also prevents a stale gesture from resurrecting an erased line.
export function editLines(data: Data, before?: CanvasLine, after?: CanvasLine) {
  const lines = readLines(data);
  if (!lines || (!before && !after) || (after && !validLine(after))) return;
  const i = lines.findIndex(l => l.id === (before ?? after)?.id);
  if (before ? !sameData(lines[i], before) : i >= 0) return;
  if (before && after && before.id !== after.id) return;
  const updated = lines.slice();
  if (!before && after) updated.push(after);
  else if (after) updated[i] = after;
  else updated.splice(i, 1);
  const next = {...data};
  const prior = data[field] as Data | undefined;
  if (!updated.length && prior && Object.keys(prior).length === 2)
    delete next[field];
  else next[field] = {...prior, version: 1, lines: updated};
  return next;
}

const panes = new Set<LineStore>();
export class LineStore {
  private readonly stop: () => void;
  private pending?: Set<string> | null;
  constructor(
    private board: DrawingStoreHost,
    private refresh: (cards?: ReadonlySet<string>) => void,
  ) {
    this.stop = onCanvasImport(board, (input, replace) => {
      if (this.pending === undefined) {
        this.pending = new Set();
        // The host assigns top-level metadata after importData returns.
        queueMicrotask(() => {
          const cards = this.pending;
          this.pending = undefined;
          if (panes.has(this)) this.refresh(cards ?? undefined);
        });
      }
      // A full or ambiguous import dominates every delta in this batch.
      if (this.pending === null) return;
      const nodes = (input as {nodes?: unknown} | null)?.nodes;
      if (replace || !Array.isArray(nodes)) {
        this.pending = null;
        return;
      }
      for (const node of nodes as unknown[]) {
        const id = (node as {id?: unknown} | null)?.id;
        if (typeof id !== 'string' || !id) {
          this.pending = null;
          return;
        }
        this.pending.add(id);
      }
    });
    panes.add(this);
  }
  all() {
    return readLines(this.board.data);
  }
  private apply(file: unknown, before?: CanvasLine, after?: CanvasLine) {
    const c = this.board;
    if (!file || c.view.file !== file || c.readonly) return false;
    c.requestPushHistory.run();
    if (!c.history.data.length) c.pushHistory(c.getData());
    if (c.view.file !== file || c.readonly) return false;
    const next = editLines(c.data, before, after);
    if (!next) return false;
    const previous = c.data;
    c.data = next;
    return {previous, next};
  }
  commit(before?: CanvasLine, after?: CanvasLine) {
    const c = this.board;
    const file = c.view.file;
    const applied = this.apply(file, before, after);
    if (!applied) return false;
    try {
      c.requestSave();
    } catch (error) {
      if (c.view.file === file && c.data === applied.next)
        c.data = applied.previous;
      throw error;
    }
    attempt('line history', () => c.requestPushHistory.run());
    for (const peer of panes) {
      if (peer === this) continue;
      attempt('mirror canvas line', () => {
        if (!peer.apply(file, before, after)) return;
        attempt('peer line history', () =>
          peer.board.pushHistory(peer.board.getData()),
        );
        peer.refresh(new Set());
      });
    }
    return true;
  }
  destroy() {
    panes.delete(this);
    this.stop();
  }
}
