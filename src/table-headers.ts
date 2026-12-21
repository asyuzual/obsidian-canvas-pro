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

export function sameHeaders(a: TableHeader[], b: TableHeader[]) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every(
        (x, i) =>
          x.line === b[i].line &&
          x.column === b[i].column &&
          x.row === b[i].row,
      ))
  );
}

export function isTable(doc: Text, line: number) {
  return (
    line >= 0 &&
    line + 2 <= doc.lines &&
    doc.line(line + 1).text.includes('|') &&
    divider(doc.line(line + 2).text)
  );
}

// A bulk paste maps every covered divider to the same two boundaries.
// Compare complete blocks, including tables without overrides, so a default
// table cannot accidentally inherit another table's configuration.
function blocks(doc: Text, from: number, to: number) {
  const result = new Map<number, string>();
  const last = doc.lineAt(to).number;
  for (
    let i = Math.max(0, doc.lineAt(from).number - 2);
    i < last && i + 2 <= doc.lines;
    i++
  ) {
    const separator = doc.line(i + 2);
    if (separator.to <= from || separator.from >= to || !isTable(doc, i))
      continue;
    const line = i;
    i += 2;
    while (
      i < doc.lines &&
      doc.line(i + 1).text.includes('|') &&
      !isTable(doc, i)
    )
      i++;
    result.set(
      line,
      doc.sliceString(doc.line(line + 1).from, doc.line(i).to).trim(),
    );
    i--;
  }
  return result;
}

function uniqueLines(tables: Map<number, string>) {
  const lines = new Map<string, number | undefined>();
  for (const [line, key] of tables)
    lines.set(key, lines.has(key) ? undefined : line);
  return lines;
}

function replacements(before: Text, after: Text, changes: ChangeDesc) {
  const matches = new Map<number, number | undefined>();
  changes.iterChangedRanges((a, b, c, d) => {
    if (
      b - a < 3 ||
      d === c ||
      before.lineAt(a).number === before.lineAt(b).number
    )
      return;
    const prior = blocks(before, a, b);
    if (!prior.size) return;
    const next = blocks(after, c, d);
    if (prior.size === 1 && next.size === 1) {
      // Native cell edits can rewrite every character of a single table.
      const [line] = prior.keys();
      const [target] = next.keys();
      if (a >= before.line(line + 1).from && c >= after.line(target + 1).from)
        return;
    }
    const left = uniqueLines(prior);
    const right = uniqueLines(next);
    for (const [line, key] of prior) {
      matches.set(line, left.get(key) === line ? right.get(key) : undefined);
    }
  });
  return matches;
}

export function remapHeaders(
  headers: TableHeader[],
  before: Text,
  after: Text,
  changes: ChangeDesc,
): TableHeader[] {
  if (!headers.length || before.eq(after)) return headers;
  const replaced = replacements(before, after, changes);
  const result: TableHeader[] = [];
  const used = new Set<number>();
  const ambiguous = new Set<number>();
  for (const header of headers) {
    const target = replaced.get(header.line);
    const mapped = replaced.has(header.line)
      ? target === undefined
        ? undefined
        : {...header, line: target}
      : mapHeader(header, before, after, changes);
    if (!mapped) continue;
    if (used.has(mapped.line)) ambiguous.add(mapped.line);
    used.add(mapped.line);
    result.push(mapped);
  }
  if (ambiguous.size) return result.filter(h => !ambiguous.has(h.line));
  return sameHeaders(headers, result) ? headers : result;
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
  return {
    insert: prefix + starter + suffix,
    cursor: at + prefix.length + 2,
    line: doc.lineAt(at).number - 1 + prefix.length,
  };
}

/** Standalone MarkdownRenderer surfaces have no section metadata. Match
 * complete tables in source order, excluding examples inside code blocks. */
export function tableLines(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const result: number[] = [];
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const delimiter = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (delimiter?.startsWith(fence) && line === delimiter) fence = '';
    } else if (delimiter) fence = delimiter;
    else if (line.includes('|') && divider(lines[i + 1] ?? '')) result.push(i);
  }
  return result;
}
