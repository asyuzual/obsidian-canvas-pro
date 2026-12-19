import {sameData} from './json-data';
import {attempt} from './lifecycle';
import type {MarginAnchor} from './margin-anchor';

export interface MarginNote {
  id: string;
  quote: string;
  text: string;
  marginAnchor?: MarginAnchor;
}

// Identical words in different passages can have the same quote and draft.
// Changing the anchor invalidates an editor opened on the old passage.
export function sameComment(a: MarginNote | undefined, b: MarginNote) {
  return (
    a?.id === b.id &&
    a.quote === b.quote &&
    a.text === b.text &&
    sameData(a.marginAnchor, b.marginAnchor)
  );
}

interface CardData {
  id?: string;
  type: string;
  file?: string;
  canvasLodMarginNotes?: unknown;
}

interface Card {
  isEditing?: boolean;
  getData(): CardData;
  setData(data: CardData): void;
}

interface Board {
  view?: {file: unknown};
  data?: {nodes?: CardData[]};
  pushHistory?(snapshot: object): void;
  readonly: boolean;
  nodes: ReadonlyMap<string, Card>;
  requestPushHistory: {run(): void};
  requestSave(): void;
}

function valid(value: unknown): value is MarginNote {
  const note = value as Partial<MarginNote> | null;
  return (
    typeof note?.id === 'string' &&
    !!note.id.trim() &&
    typeof note.quote === 'string' &&
    !!note.quote.trim() &&
    typeof note.text === 'string'
  );
}

// Reject ambiguous IDs and unknown formats rather than overwriting them.
function read(card: Card) {
  const data = card?.getData?.();
  if (
    data?.type !== 'text' &&
    !(data?.type === 'file' && data.file?.toLowerCase().endsWith('.md'))
  )
    return;
  const {canvasLodMarginNotes: stored = []} = data;
  if (!Array.isArray(stored)) return;
  const notes: unknown[] = stored;
  if (!notes.every(valid)) return;
  if (new Set(notes.map(n => n.id)).size !== notes.length) return;
  return {data, notes};
}

export function getMarginNotes(node: unknown): MarginNote[] {
  return (
    attempt('read margin notes', () =>
      read(node as Card)?.notes.map(n => ({...n})),
    ) ?? []
  );
}

type Refresh = (id: string, notes: MarginNote[]) => void;
const panes = new Map<Board, Refresh>();

// A CanvasView saves its own snapshot after a debounce. Sharing only the
// editor text would let a second pane write back the first pane's old notes.
export function watchMarginPane(canvas: unknown, refresh: Refresh) {
  const board = canvas as Board;
  panes.set(board, refresh);
  return () => {
    if (panes.get(board) === refresh) panes.delete(board);
  };
}

function withNotes(data: CardData, notes: MarginNote[]) {
  const next = {...data};
  if (notes.length) next.canvasLodMarginNotes = notes;
  else delete next.canvasLodMarginNotes;
  return next;
}

// Consecutive autosaves usually hit the same card. Recheck its ID even
// when the host replaced or reordered the serialized node list.
const slots = new WeakMap<Board, number>();

function patchSnapshot(board: Board, id: string, notes: MarginNote[]) {
  const nodes = board.data?.nodes;
  if (!Array.isArray(nodes)) return;
  let index = slots.get(board);
  if (index === undefined || nodes[index]?.id !== id) {
    index = nodes.findIndex(n => n.id === id);
    if (index < 0) return;
    slots.set(board, index);
  }
  // Keep the peer's own edges, card content and undo entries intact. Do
  // not serialize its board, nor enqueue a second save of the same file.
  const copy = nodes.slice();
  copy[index] = withNotes(nodes[index], notes);
  return {...board.data, nodes: copy};
}

interface Write {
  board: Board;
  card: Card;
  data: CardData;
  refresh?: Refresh;
}

// Validate all writable copies before modifying any of them. Only the
// originating pane schedules disk I/O. Locked views follow the file update.
function commit(
  source: Write,
  id: string,
  before: MarginNote[],
  notes: MarginNote[],
) {
  const {board} = source;
  const file = board.view?.file;
  const writes = [source];
  if (file && panes.has(board)) {
    for (const [peer, refresh] of panes) {
      if (peer === board || peer.view?.file !== file || peer.readonly) continue;
      const card = peer.nodes.get(id);
      // A second pane may have deleted this card before its save reached disk.
      if (!card) return false;
      const current = read(card);
      if (card.isEditing || !current || !sameData(current.notes, before))
        return false;
      writes.push({board: peer, card, data: current.data, refresh});
    }
  }
  for (const w of writes) w.board.requestPushHistory.run();
  const applied: Write[] = [];
  const snapshot = board.data;
  try {
    for (const w of writes) {
      const current = read(w.card);
      if (
        !current ||
        w.board.nodes.get(id) !== w.card ||
        w.board.view?.file !== file ||
        w.card.isEditing ||
        w.board.readonly ||
        !sameData(current.notes, before)
      )
        throw Error('Comment target changed');
      // Flushing history can settle unrelated card changes synchronously.
      w.data = current.data;
      applied.push(w);
      w.card.setData(withNotes(w.data, notes));
      if (
        w.board.view?.file !== file ||
        w.board.nodes.get(id) !== w.card ||
        !sameData(read(w.card)?.notes, notes)
      )
        throw Error('Comment update rejected');
    }
    board.requestSave();
  } catch (error) {
    for (const w of applied.reverse()) {
      attempt('undo margin note', () => {
        if (w.board.view?.file !== file || w.board.nodes.get(id) !== w.card)
          return;
        const now = read(w.card);
        if (!now || !sameData(now.notes, notes)) return;
        // Only undo this write, never a later host edit.
        w.card.setData(
          sameData(now.data, withNotes(w.data, notes))
            ? w.data
            : withNotes(now.data, before),
        );
        if (w === source && board.data !== snapshot) {
          const stored = board.data?.nodes?.find(n => n.id === id);
          if (stored && sameData(stored.canvasLodMarginNotes ?? [], notes))
            board.data = patchSnapshot(board, id, before) ?? board.data;
        }
      });
    }
    throw error;
  }
  // Once the save was requested, a failing history/UI hook cannot make the
  // next keystroke conflict with the editor's own successful write.
  attempt('comment history', () => board.requestPushHistory.run());
  for (const w of writes) {
    if (w === source) continue;
    attempt('comment snapshot', () => {
      const next = patchSnapshot(w.board, id, notes);
      if (next) {
        w.board.data = next;
        w.board.pushHistory?.(next);
      }
    });
    attempt('comment sync', () => w.refresh?.(id, notes));
  }
  return true;
}

/** Keep the note on this particular card, including for a linked file.
 * Without a previous note this is a create. For edits and deletes the
 * displayed note must still match, even after a sync or a local undo. */
export function saveMarginNote(
  canvas: unknown,
  sourceId: string,
  note: MarginNote,
  previous?: MarginNote,
  empty: 'remove' | 'keep' = 'remove',
): boolean {
  const board = canvas as Board;
  return (
    attempt('save margin note', () => {
      if (
        board?.readonly !== false ||
        typeof board.requestPushHistory?.run !== 'function' ||
        typeof board.requestSave !== 'function' ||
        !valid(note)
      )
        return false;
      const card = board.nodes?.get(sourceId);
      if (!card || card.isEditing || typeof card.setData !== 'function')
        return false;
      const current = read(card);
      if (!current) return false;
      const {data, notes} = current;
      const index = notes.findIndex(n => n.id === note.id);
      const old = notes[index];
      if (previous) {
        if (!sameComment(old, previous) || note.quote !== previous.quote)
          return false;
      } else if (old) return false;
      const updated = notes.slice();
      if (!note.text.trim() && empty === 'remove') {
        if (index < 0) return false;
        updated.splice(index, 1);
      } else if (index < 0) updated.push({...note});
      else {
        if (old.text === note.text) return true;
        updated[index] = {...old, text: note.text};
      }
      return commit({board, card, data}, sourceId, notes, updated);
    }) ?? false
  );
}

/** Advance the optimistic write check after each successful autosave.
 * Clearing an existing note keeps the marker until an explicit delete. */
export function marginWriter(
  canvas: unknown,
  sourceId: string,
  note: MarginNote,
  fresh: boolean,
  validSource: () => boolean,
) {
  let saved = fresh ? undefined : note;
  return {
    save(text: string) {
      if (saved ? text === saved.text : !text.trim()) return true;
      const next = {...note, text};
      if (
        !validSource() ||
        !saveMarginNote(canvas, sourceId, next, saved, 'keep')
      )
        return false;
      saved = next;
      return true;
    },
    remove() {
      if (!saved) return true;
      if (
        !validSource() ||
        !saveMarginNote(canvas, sourceId, {...saved, text: ''}, saved)
      )
        return false;
      saved = undefined;
      return true;
    },
    get exists() {
      return !!saved;
    },
    get latest() {
      return saved;
    },
  };
}
