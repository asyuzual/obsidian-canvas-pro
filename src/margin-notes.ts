import {attempt} from './lifecycle';

export interface MarginNote {
  id: string;
  quote: string;
  text: string;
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

function valid(note: MarginNote) {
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
  if (!Array.isArray(stored) || !stored.every(valid)) return;
  const notes: MarginNote[] = stored;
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
      if (!note.text.trim()) {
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
