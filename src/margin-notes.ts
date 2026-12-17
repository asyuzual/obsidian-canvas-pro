import {attempt} from './lifecycle';
import type {MarginAnchor} from './margin-anchor';

export interface MarginNote {
  id: string;
  quote: string;
  text: string;
  marginAnchor?: MarginAnchor;
}

interface CardData {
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
        if (
          old?.id !== previous.id ||
          old.quote !== previous.quote ||
          old.text !== previous.text ||
          note.quote !== previous.quote
        )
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
      const next = {...data};
      if (updated.length) next.canvasLodMarginNotes = updated;
      else delete next.canvasLodMarginNotes;
      board.requestPushHistory.run();
      try {
        card.setData(next);
      } catch (error) {
        attempt('undo margin note', () => card.setData(data));
        throw error;
      }
      board.requestSave();
      board.requestPushHistory.run();
      return true;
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
      return (
        !saved ||
        (validSource() &&
          saveMarginNote(canvas, sourceId, {...saved, text: ''}, saved))
      );
    },
    get exists() {
      return !!saved;
    },
    get latest() {
      return saved;
    },
  };
}
