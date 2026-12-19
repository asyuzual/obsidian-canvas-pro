import {createHash} from 'node:crypto';
import {cellContext, type CellRange} from './table-context';
import type {MarginNote} from './margin-notes';
import {describeQuote, locateText} from './text-anchor';

// The original quote already lives on the note. Store just enough surrounding
// text to identify its occurrence after a reflow or insertion.
export type MarginAnchor = Pick<
  ReturnType<typeof describeQuote>,
  'prefix' | 'suffix' | 'guard'
> & {cell?: string};

function plain(value: string) {
  return value
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/gm, '')
    .replace(/^[ \t]*>+/gm, '')
    .replace(/\*+|`+|~~|==|__|(?<!\w)_|_(?!\w)|[\s\u200B]/gu, '');
}

function cellText(text: string) {
  return plain(
    text
      .replace(/\\\|/g, '|')
      .replace(/\[\[([^\]]+)\]\]/g, (_, link: string) =>
        link.slice(link.lastIndexOf('|') + 1),
      )
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'),
  );
}

function cellId(cell: HTMLTableCellElement) {
  const context = cellContext(cell);
  return context && createHash('sha256').update(context).digest('hex');
}

export function indexCells(cells: CellRange[]) {
  const index = new Map<string, CellRange[]>();
  for (const range of cells) {
    const id = cellId(range.cell);
    if (!id) continue;
    let group = index.get(id);
    if (!group) index.set(id, (group = []));
    group.push(range);
  }
  return {index, ranges: cells};
}

export function needsCellIndex(note: MarginNote): boolean {
  const anchor = note.marginAnchor;
  return (
    !!anchor &&
    valid(anchor) &&
    (!!anchor.cell ||
      (anchor.prefix.endsWith('|') && anchor.suffix.startsWith('|')))
  );
}

// Before cell-aware anchors, a whole-cell selection recorded both pipe
// delimiters and sometimes the divider row. Recover only an exact visible
// context and a complete cell. Never move an old note to a prose match.
function legacyCell(
  text: string,
  note: MarginNote,
  cells: CellRange[],
): readonly [number, number] | undefined {
  const anchor = note.marginAnchor;
  if (!anchor) return;
  const visible = (value: string) =>
    cellText(
      value.replace(/(?<=\|):?-+:?(?=\|)/g, '').replace(/(?<!\\)\|/g, ''),
    );
  const prefix = visible(anchor.prefix);
  const suffix = visible(anchor.suffix);
  const quote = cellText(note.quote);
  if (!prefix && !suffix) return;
  const at = locateText(text, {...anchor, quote, prefix, suffix, offset: 0});
  if (
    at === undefined ||
    at < prefix.length ||
    !text.startsWith(prefix + quote + suffix, at - prefix.length)
  )
    return;
  const end = at + quote.length;
  if (!cells.some(cell => cell.start === at && cell.end === end)) return;
  return [at, end];
}

export function marginAnchor(
  markdown: string,
  from: number,
  to: number,
  cell?: HTMLTableCellElement,
): MarginAnchor | undefined {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    from >= to ||
    to > markdown.length
  )
    return;
  // Split before removing formatting. Editor offsets count Markdown delimiters
  // and whitespace while the preview's text runs omit them.
  const normalize = cell ? cellText : plain;
  const quote = normalize(markdown.slice(from, to).trim());
  if (!quote) return;
  const before = normalize(markdown.slice(0, from));
  const after = normalize(markdown.slice(to));
  const {prefix, suffix, guard} = describeQuote(
    before + quote + after,
    before.length,
    before.length + quote.length,
  );
  const anchor: MarginAnchor = guard
    ? {prefix, suffix, guard}
    : {prefix, suffix};
  if (cell) anchor.cell = cellId(cell);
  return anchor;
}

function valid(anchor: MarginAnchor) {
  const {prefix, suffix, guard} = anchor;
  return (
    (anchor.cell === undefined ||
      (typeof anchor.cell === 'string' &&
        /^[0-9a-f]{64}$/.test(anchor.cell))) &&
    typeof prefix === 'string' &&
    prefix.length <= 64 &&
    typeof suffix === 'string' &&
    suffix.length <= 64 &&
    (guard === undefined ||
      (Array.isArray(guard) &&
        guard.length === 3 &&
        Array.from(guard).every(n => Number.isInteger(n) && n >= 1 && n <= 65)))
  );
}

export function locateMargin(
  text: string,
  note: MarginNote,
  cells?: ReturnType<typeof indexCells>,
): readonly [start: number, end: number] | undefined {
  const anchor = note.marginAnchor;
  if (anchor !== undefined && (!anchor || !valid(anchor))) return;
  if (anchor?.cell) {
    const candidates = cells?.index.get(anchor.cell);
    if (!candidates) return;
    let match: readonly [number, number] | undefined;
    for (const {start, end} of candidates) {
      const value = text.slice(start, end);
      const raw = note.quote.replace(/[\s\u200B]/gu, '');
      const quote = value.includes(raw) ? raw : cellText(note.quote);
      const at = locateText(value, {...anchor, quote, offset: 0});
      if (at === undefined) continue;
      if (match) return;
      match = [start + at, start + at + quote.length];
    }
    return match;
  }
  // Prefer a literal match for operators and code such as "A == B".
  const raw = note.quote.replace(/[\s\u200B]/gu, '');
  const quote = text.includes(raw) ? raw : plain(note.quote.trim());
  // Without context, every exact match ties. This leaves an ambiguous legacy
  // note accessible through the fallback instead of marking the first copy.
  const start = locateText(text, {
    prefix: '',
    suffix: '',
    ...anchor,
    quote,
    offset: 0,
  });
  if (start !== undefined) return [start, start + quote.length];
  if (!cells || !needsCellIndex(note)) return;
  return legacyCell(text, note, cells.ranges);
}
