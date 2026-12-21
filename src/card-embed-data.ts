import type {AllCanvasNodeData} from 'obsidian/canvas';
import {identity} from './card-link-data';
import type {CardIndex} from './card-addresses';
import {readHeaders, type TableHeader} from './table-headers';
import {isEntry, parseCanvas} from './nested-data';

export type Lookup = (
  id: string,
  node?: string,
) => AllCanvasNodeData | undefined;

// A copied card or a reused node ID must never resolve to someone else's text.
export function liveCards(
  get: (node: string) => AllCanvasNodeData | undefined,
): Lookup {
  return (id, node) => {
    if (!node) return;
    const card = get(node);
    if (card?.id === node && identity(card) === id) return card;
    return;
  };
}

// Read once per file revision, even when a note embeds many different cards.
// A repeated UUID with no clear owner is ambiguous. Never pick the last match.
export function savedCards(raw: string): CardIndex {
  const children: string[] = [];
  const byId = new Map<string, AllCanvasNodeData | undefined>();
  for (const card of parseCanvas(raw).nodes ?? []) {
    if (card && isEntry(card)) children.push(card.file);
    const id = card && identity(card);
    if (id) byId.set(id, byId.has(id) ? undefined : card);
  }
  const lookup: CardIndex = (id, node) => {
    const card = byId.get(id);
    return !node || card?.id === node ? card : undefined;
  };
  lookup.children = children;
  lookup.ambiguous = id => byId.has(id) && !byId.get(id);
  return lookup;
}

export interface Excerpt {
  title: string;
  markdown: string;
  color?: string;
  headers?: TableHeader[];
}

export function excerpt(card: AllCanvasNodeData): Excerpt | undefined {
  const color =
    typeof card.color === 'string' &&
    /^(?:[1-6]|#[a-f0-9]{6})$/i.test(card.color)
      ? card.color
      : undefined;
  if (card.type === 'text' && typeof card.text === 'string') {
    const headers = readHeaders(card.canvasLodTableHeaders);
    const layout = (offset: number) =>
      headers?.length
        ? {headers: headers.map(h => ({...h, line: h.line - offset}))}
        : {};
    // Promote a plain heading. Leave rich headings and code fences to Markdown.
    const first = /^#{1,6}[ \t]+([^\r\n]+)(?:\r?\n|$)/.exec(card.text);
    if (first && !/[*_\x60~$<>[\]\\=]/.test(first[1]))
      return {
        ...layout(1),
        title: first[1].trim(),
        markdown: card.text.slice(first[0].length),
        color,
      };
    return {...layout(0), title: '', markdown: card.text, color};
  }
  if (card.type === 'file' && typeof card.file === 'string') {
    const title = card.file.split('/').pop() ?? '';
    const path = card.file + (card.subpath ?? '');
    if (/[|[\]\r\n]/.test(path)) return {title, markdown: '', color};
    // Never expand an entire canvas recursively.
    const prefix = /\.canvas$/i.test(card.file) ? '' : '!';
    return {title, markdown: prefix + '[[' + path + ']]', color};
  }
  if (card.type === 'link' && typeof card.url === 'string') {
    const markdown = /^https?:\/\/[^\s<>]+$/i.test(card.url)
      ? '<' + card.url + '>'
      : '';
    return {title: markdown ? '' : card.url, markdown, color};
  }
  return;
}
