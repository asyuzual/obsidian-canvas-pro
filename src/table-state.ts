import type {EditorState, Text, Transaction} from '@codemirror/state';
import {
  readHeaders,
  isTable,
  remapHeaders,
  sameHeaders,
  toggleHeader,
  type TableHeader,
} from './table-headers';

type StateModule = typeof import('@codemirror/state');
type Commands = Pick<typeof import('@codemirror/commands'), 'invertedEffects'>;

// Use the host's CodeMirror instance. Only the outer editor on a Canvas text
// card receives a seed. Other notes and the inner cell editors stay inert.
export function tableState(cm: StateModule, commands?: Commands) {
  const seed = cm.StateEffect.define<TableHeader[]>();
  const toggle = cm.StateEffect.define<{
    line: number;
    axis: 'row' | 'column';
  }>();
  // The history extension maps later inverses through the earlier changes in
  // an undo group. Store divider offsets in that coordinate system, never
  // copies of the Markdown or a lookup by the document's contents.
  const restore = cm.StateEffect.define<{at: number; header: TableHeader}[]>({
    map: (items, change) =>
      items.map(({at, header}) => ({at: change.mapPos(at, 1), header})),
  });
  function update(previous: TableHeader[] | undefined, tr: Transaction) {
    let headers = previous;
    if (headers && tr.docChanged)
      headers = remapHeaders(headers, tr.startState.doc, tr.newDoc, tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(seed)) headers = effect.value;
      else if (headers && effect.is(toggle))
        headers = toggleHeader(headers, effect.value.line, effect.value.axis);
      else if (headers && effect.is(restore)) {
        const byLine = new Map<number, TableHeader>();
        for (const {at, header} of effect.value) {
          if (at > tr.newDoc.length) continue;
          const line = tr.newDoc.lineAt(at).number - 2;
          if (isTable(tr.newDoc, line)) byLine.set(line, {...header, line});
        }
        headers = [...byLine.values()];
      }
    }
    return headers;
  }
  const field = cm.StateField.define<TableHeader[] | undefined>({
    create: () => undefined,
    update,
  });
  const read = (state: EditorState) => state.field(field, false);
  const inverse = commands?.invertedEffects?.of(tr => {
    const start = read(tr.startState);
    if (!start || (!tr.docChanged && !tr.effects.length)) return [];
    const end = read(tr.state);
    if (!end || start === end || sameHeaders(start, end)) return [];
    const positions = start
      .filter(h => isTable(tr.startState.doc, h.line))
      .map(header => ({
        at: tr.startState.doc.line(header.line + 2).from,
        header,
      }));
    return [restore.of(positions)];
  });
  return {
    extension: inverse ? [field, inverse] : [field],
    read,
    seed: (headers: TableHeader[]) => ({
      effects: seed.of(headers),
      annotations: cm.Transaction.addToHistory.of(false),
    }),
    toggle: (line: number, axis: 'row' | 'column') => toggle.of({line, axis}),
  };
}

interface CardData {
  type: string;
  text?: string;
  canvasLodTableHeaders?: unknown;
}

interface HeaderHost {
  getData(): CardData;
  setData(data: CardData): void;
  save(): void;
  history(): void;
  refresh(): void;
  writable(): boolean;
}

/** Canvas can keep the previous text until editing ends. Update only the
 * metadata, and remember the save separately from the editor's dirty flag. */
export class HeaderWriter {
  private pending = false;

  constructor(
    private host: HeaderHost,
    private expected: TableHeader[],
    private text: string | undefined,
  ) {}

  sync(headers: TableHeader[], doc: Text, previous?: Text): boolean {
    const changed = !sameHeaders(this.expected, headers);
    if (!changed && !this.pending && !previous) return true;
    const host = this.host;
    if (!host.writable()) return false;
    // Flushing a Canvas history entry can synchronously update or replace
    // the card. Validate the result before merging our metadata into it.
    if (changed && !this.pending) {
      host.history();
      if (!host.writable()) return false;
    }
    const current = host.getData();
    // Canvas autosaves in the middle of a long edit. Accept a new baseline
    // only if this editor has just advanced from that exact text.
    if (
      previous &&
      current.text !== this.text &&
      current.text?.length === previous.length &&
      current.text === previous.toString()
    )
      this.text = current.text;
    if (!changed && !this.pending) return true;
    const stored = readHeaders(current.canvasLodTableHeaders);
    if (
      current.type !== 'text' ||
      !stored ||
      !sameHeaders(stored, this.expected)
    )
      return false;
    const aligned =
      current.text?.length === doc.length && current.text === doc.toString();
    if (!aligned && current.text !== this.text) return false;
    if (changed) {
      const data = {...current};
      if (headers.length) data.canvasLodTableHeaders = headers;
      else delete data.canvasLodTableHeaders;
      host.setData(data);
      const check = readHeaders(host.getData().canvasLodTableHeaders);
      if (!check || !sameHeaders(check, headers)) return false;
      this.expected = headers;
      this.pending = true;
      host.refresh();
    }
    if (aligned && this.pending) {
      host.save();
      host.history();
      this.pending = false;
      this.text = current.text;
    }
    return true;
  }
}
