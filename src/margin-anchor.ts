import type {MarginNote} from './margin-notes';
import {describeQuote, locateText} from './text-anchor';

// The original quote already lives on the note. Store just enough surrounding
// text to identify its occurrence after a reflow or insertion.
export type MarginAnchor = Pick<
  ReturnType<typeof describeQuote>,
  'prefix' | 'suffix' | 'guard'
>;

function plain(value: string) {
  return value
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/gm, '')
    .replace(/^[ \t]*>+/gm, '')
    .replace(/\*+|`+|~~|==|__|(?<!\w)_|_(?!\w)|[\s\u200B]/gu, '');
}

export function marginAnchor(
  markdown: string,
  from: number,
  to: number,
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
  const quote = plain(markdown.slice(from, to).trim());
  if (!quote) return;
  const before = plain(markdown.slice(0, from));
  const after = plain(markdown.slice(to));
  const {prefix, suffix, guard} = describeQuote(
    before + quote + after,
    before.length,
    before.length + quote.length,
  );
  return guard ? {prefix, suffix, guard} : {prefix, suffix};
}

function valid(anchor: MarginAnchor) {
  const {prefix, suffix, guard} = anchor;
  return (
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
): readonly [start: number, end: number] | undefined {
  const anchor = note.marginAnchor;
  if (anchor !== undefined && (!anchor || !valid(anchor))) return;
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
  return start === undefined ? undefined : [start, start + quote.length];
}
