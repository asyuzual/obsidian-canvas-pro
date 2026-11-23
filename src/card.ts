/**
 * Card model: what the overlay needs to know about one canvas node.
 *
 * Everything here is pure and has no Obsidian imports, so it can be unit
 * tested in plain Node. Geometry comes from the .canvas file (JSON Canvas
 * spec); text comes from the card itself.
 */

/** A node as stored in a .canvas file (subset of the JSON Canvas spec). */
export interface CanvasNodeData {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  /** group nodes only */
  label?: string;
}

/** A .canvas file's top-level shape (edges are not needed here). */
export interface CanvasFileData {
  nodes?: CanvasNodeData[];
}

/** What a note card can tell us, looked up from Obsidian's metadataCache. */
export interface NoteMeta {
  /** frontmatter `title`, if any */
  title?: string;
  /** frontmatter `summary`, if any */
  summary?: string;
  /** first paragraph of the note body, if known */
  firstParagraph?: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Card {
  id: string;
  kind: 'text' | 'file';
  rect: Rect;
  title: string;
  summary?: string;
  color?: string;
}

/** Longest summary we keep, in characters. The overlay clamps it to the
 * lines a card can hold anyway. */
export const SUMMARY_MAX = 200;

/** Removes Markdown markup, keeping the words a reader would see. */
export function stripMarkdown(s: string): string {
  return (
    s
      // [[target|alias]] → alias, [[target]] → target
      .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/!?\[\[([^\]]+)\]\]/g, (_m, target: string) =>
        target.replace(/\.(md|canvas)$/, '').replace(/^.*\//, ''),
      )
      // [text](url) → text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      // emphasis and inline code
      .replace(/(\*\*|__|\*|_|~~|==|`)/g, '')
      // heading, quote and list markers at line start
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
      .replace(/[ \t]+/g, ' ')
      .trim()
  );
}

/** Cuts a string to at most `max` characters, adding an ellipsis. */
export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max - 1).join('') + '…';
}

/**
 * Splits a text card into title and summary.
 *
 * Title = the first heading, or else the first non-empty line.
 * Summary = the first paragraph after the title.
 */
export function deriveFromText(text: string): {
  title: string;
  summary?: string;
} {
  const lines = text.split(/\r?\n/);
  let titleIdx = lines.findIndex(l => /^\s{0,3}#{1,6}\s+\S/.test(l));
  if (titleIdx < 0) titleIdx = lines.findIndex(l => l.trim() !== '');
  if (titleIdx < 0) return {title: ''};

  const title = stripMarkdown(lines[titleIdx]);

  // Skip blank lines after the title, then take lines until the paragraph
  // ends (a blank line) or a new heading starts.
  const rest = lines.slice(titleIdx + 1);
  let i = 0;
  while (i < rest.length && rest[i].trim() === '') i++;
  const para: string[] = [];
  for (; i < rest.length; i++) {
    const line = rest[i];
    if (line.trim() === '' || /^\s{0,3}#{1,6}\s/.test(line)) break;
    para.push(line.trim());
  }
  const summary = stripMarkdown(para.join(' '));
  return summary ? {title, summary: truncate(summary, SUMMARY_MAX)} : {title};
}

/** File name without folders or extension. */
export function baseName(path: string): string {
  return path.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
}

/**
 * Builds cards from a parsed .canvas file.
 *
 * Groups, links and other node types are skipped: Obsidian already keeps
 * group labels visible, and the MVP only handles text and note cards.
 */
export function cardsFromCanvas(
  data: CanvasFileData,
  lookupNote: (path: string) => NoteMeta | undefined,
): Card[] {
  const cards: Card[] = [];
  for (const n of data.nodes ?? []) {
    const rect = {x: n.x, y: n.y, width: n.width, height: n.height};
    if (n.type === 'text') {
      const {title, summary} = deriveFromText(n.text ?? '');
      if (!title) continue;
      cards.push({
        id: n.id,
        kind: 'text',
        rect,
        title,
        summary,
        color: n.color,
      });
    } else if (n.type === 'file' && n.file) {
      const meta = lookupNote(n.file) ?? {};
      const rawSummary = meta.summary ?? meta.firstParagraph;
      const summary = rawSummary
        ? truncate(stripMarkdown(rawSummary), SUMMARY_MAX)
        : undefined;
      cards.push({
        id: n.id,
        kind: 'file',
        rect,
        title: meta.title ?? baseName(n.file),
        summary,
        color: n.color,
      });
    }
  }
  return cards;
}

export interface Group {
  id: string;
  rect: Rect;
  label: string;
  color?: string;
}

/** Groups that have a label; unlabelled groups have nothing to show. */
export function groupsFromCanvas(data: CanvasFileData): Group[] {
  const groups: Group[] = [];
  for (const n of data.nodes ?? []) {
    const label = n.type === 'group' ? n.label?.trim() : undefined;
    if (!label) continue;
    groups.push({
      id: n.id,
      rect: {x: n.x, y: n.y, width: n.width, height: n.height},
      label,
      color: n.color,
    });
  }
  return groups;
}

/**
 * The group each card belongs to: the smallest group containing the
 * card's centre. Cards outside every group are left out.
 */
export function groupOfCards(
  cards: Card[],
  groups: Group[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of cards) {
    const cx = c.rect.x + c.rect.width / 2;
    const cy = c.rect.y + c.rect.height / 2;
    let best: Group | undefined;
    for (const g of groups) {
      const r = g.rect;
      const inside =
        cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height;
      if (inside && (!best || r.width * r.height < area(best.rect))) best = g;
    }
    if (best) out.set(c.id, best.id);
  }
  return out;
}

function area(r: Rect): number {
  return r.width * r.height;
}
