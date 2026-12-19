import type {ChangeDesc, Text} from '@codemirror/state';

export interface TableHeader {
  line: number;
  row: boolean;
  column: boolean;
}

// Never overwrite ambiguous settings or a format from a newer plugin.
export function readHeaders(raw: unknown): TableHeader[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return;
  const seen = new Set<number>();
  const headers: TableHeader[] = [];
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 3)
      return;
    const {line, row, column} = entry as Partial<TableHeader>;
    if (
      typeof line !== 'number' ||
      !Number.isSafeInteger(line) ||
      line < 0 ||
      seen.has(line) ||
      typeof row !== 'boolean' ||
      typeof column !== 'boolean'
    )
      return;
    seen.add(line);
    headers.push({line, row, column});
  }
  return headers;
}

export function toggleHeader(
  headers: readonly TableHeader[],
  line: number,
  axis: 'row' | 'column',
): TableHeader[] {
  const old = headers.find(h => h.line === line) ?? {
    line,
    row: true,
    column: false,
  };
  const next = {...old, [axis]: !old[axis]};
  const result = headers.filter(h => h.line !== line);
  if (!next.row || next.column) result.push(next);
  return result;
}

function divider(text: string) {
  const row = text.trim();
  return (
    row.includes('|') &&
    row
      .replace(/^\||\|$/g, '')
      .split('|')
      .every(cell => /^:?-+:?$/.test(cell.trim()))
  );
}

// Use the pipe divider, not the first cell or the visible table index.
// The native editor may replace an entire table while formatting one cell.
function mapHeader(
  header: TableHeader,
  before: Text,
  after: Text,
  changes: ChangeDesc,
) {
  if (header.line + 2 > before.lines) return;
  const anchor = before.line(header.line + 2);
  const from = changes.mapPos(anchor.from, -1);
  const to = changes.mapPos(anchor.to, 1);
  // A deletion collapses the span at the start of the *next* block.
  if (from >= to || !divider(anchor.text)) return;
  const first = after.lineAt(from);
  const sameLine = divider(first.text);
  const line = first.number - (sameLine ? 2 : 1);
  if (line < 0 || line + 2 > after.lines) return;
  if (!sameLine) {
    const mapped = after.line(line + 2);
    if (mapped.from >= to || !divider(mapped.text)) return;
  }
  if (!after.line(line + 1).text.includes('|')) return;
  if (changes.touchesRange(before.line(header.line + 1).from) === 'cover')
    return;
  return line === header.line ? header : {...header, line};
}

export function remapHeaders(
  headers: readonly TableHeader[],
  before: Text,
  after: Text,
  changes: ChangeDesc,
): TableHeader[] {
  const result: TableHeader[] = [];
  for (const header of headers) {
    const mapped = mapHeader(header, before, after, changes);
    if (mapped) result.push(mapped);
  }
  return result;
}

// One undo can reverse several adjacent deletions. Retain the original
// settings by reference for each affected revision in this editing session.
// The host records only text changes. CodeMirror texts share rope nodes.
export function headerHistory() {
  const removed: {doc: Text; headers: TableHeader[]}[] = [];
  return (
    headers: TableHeader[],
    before: Text,
    after: Text,
    changes: ChangeDesc,
    history: boolean,
  ) => {
    if (!headers.length && !history) return headers;
    const next = remapHeaders(headers, before, after, changes);
    if (next.length < headers.length) {
      removed.unshift({doc: before, headers});
      if (removed.length > 16) removed.pop();
    }
    if (history) {
      const match = removed.findIndex(saved => after.eq(saved.doc));
      if (match >= 0) {
        // An absent override can also mean the user reset a surviving
        // table to native headers. Restore only tables lost in this edit.
        const occupied = new Set(next.map(h => h.line));
        const reverse = changes.invertedDesc;
        for (const h of removed.splice(match, 1)[0].headers) {
          if (occupied.has(h.line)) continue;
          if (before.lines < 2 || !mapHeader(h, after, before, reverse))
            next.push(h);
        }
      }
    }
    return next;
  };
}

const blank = '|     |     |     |';
const starter = [blank, '| --- | --- | --- |', blank, blank].join('\n');

export function tableInsertion(doc: Text, at: number) {
  const left = doc.sliceString(Math.max(0, at - 2), at);
  const right = doc.sliceString(at, Math.min(doc.length, at + 2));
  const prefix =
    !left || left === '\n' || left.endsWith('\n\n')
      ? ''
      : left.endsWith('\n')
        ? '\n'
        : '\n\n';
  const suffix =
    !right || right === '\n' || right.startsWith('\n\n')
      ? ''
      : right.startsWith('\n')
        ? '\n'
        : '\n\n';
  return {insert: prefix + starter + suffix, cursor: at + prefix.length + 2};
}
