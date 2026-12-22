import type {DrawingStoreHost} from './drawing-host';
import {onCanvasImport} from './canvas-import';
import {sameData} from './json-data';
import {attempt, Cleanup} from './lifecycle';
import {observeMethod} from './canvas-method';
import {
  maxPoints,
  type CanvasLine,
  type Anchor,
  type LineTextAnchor,
} from './line-geometry';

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

type Match = {line: CanvasLine; anchor: LineTextAnchor; file: unknown};

function withAnchors(
  board: DrawingStoreHost,
  matches: ReadonlyMap<string, Match>,
) {
  if (board.readonly) return;
  const rows = readLines(board.data);
  if (!rows) return;
  const accepted = new Map<string, Match>();
  const lines = rows.map(line => {
    const match = matches.get(line.id);
    if (
      !match ||
      board.view.file !== match.file ||
      !sameData(line, match.line) ||
      !board.nodes.get(match.anchor.node)
    )
      return line;
    accepted.set(line.id, match);
    return {...line, textAnchor: match.anchor};
  });
  if (!accepted.size) return;
  const previous = board.data;
  const next = {...previous, [field]: {...(previous[field] as Data), lines}};
  return {previous, next, accepted};
}

const panes = new Set<LineStore>();
export class LineStore {
  private readonly stop: () => void;
  private readonly cleanup = new Cleanup();
  private readonly legacy = new Map<string, Match>();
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
  // Reading a legacy board must not trigger a save. Fold successful matches
  // into the next native save, in a single pass, only for unchanged lines.
  remember(line: CanvasLine, anchor: LineTextAnchor) {
    const file = this.board.view.file;
    if (!file || this.board.readonly) return;
    if (!this.legacy.size && !this.watchSave()) return;
    this.legacy.set(line.id, {file, line, anchor});
  }

  private watchSave() {
    const c = this.board;
    let staged: ReturnType<typeof withAnchors>;
    return observeMethod(c, 'requestSave', this.cleanup, {
      before: () => {
        staged = withAnchors(c, this.legacy);
        if (staged) c.data = staged.next;
      },
      after: (_input, _replace, completed) => {
        const update = staged;
        staged = undefined;
        if (!completed) {
          if (update && c.data === update.next) c.data = update.previous;
          return;
        }
        this.legacy.clear();
        this.cleanup.dispose();
        // Obsidian rebuilds the top-level canvas record during requestSave.
        // The committed line field is the part this operation owns.
        if (!update || !sameData(c.data[field], update.next[field])) return;
        attempt('refresh anchored lines', () => this.refresh(new Set()));
        for (const peer of panes) {
          if (peer === this) continue;
          attempt('mirror line anchors', () => {
            if (peer.board.view.file !== c.view.file) return;
            const mirrored = withAnchors(peer.board, update.accepted);
            if (!mirrored) return;
            peer.board.data = mirrored.next;
            peer.refresh(new Set());
          });
        }
      },
    });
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
    this.cleanup.dispose();
    this.legacy.clear();
    panes.delete(this);
    this.stop();
  }
}
