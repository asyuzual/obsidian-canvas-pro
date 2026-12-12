import {cardPreview} from './native-zoom';
import {recallKey} from './recall-memory';

interface Note {
  id: string;
  nodeEl: HTMLElement;
  getBBox(): unknown;
  getData(): {type: string; file?: string};
}

export interface RecallBoard {
  canvasEl: HTMLElement;
  wrapperEl: HTMLElement;
  nodes: ReadonlyMap<string, Note>;
  selection: ReadonlySet<Note>;
  getContainingNodes?(box: unknown): Note[];
  view: {file: {path: string} | null};
  isHoldingSpace?: boolean;
}

/** A round uses the selection at entry. Following a link or panning must
 * never silently change a selection-scoped round to a whole-board one. */
export function scope(board: RecallBoard) {
  const set = new Set<string>();
  if (!board.selection.size) return null;
  for (const node of board.selection) {
    if (board.nodes.get(node.id) !== node) continue;
    set.add(node.id);
    if (node.nodeEl.classList.contains('canvas-node-group')) {
      for (const child of board.getContainingNodes?.(node.getBBox()) ?? [])
        set.add(child.id);
    }
  }
  return set;
}

function plain(el: Element) {
  return (el.textContent ?? '').trim().replace(/\s+/gu, ' ');
}

/** Only visit the host note. Search results, nested embeds and widgets
 * belong to other sources and should never become recall items. */
export function addHighlights(
  node: Note,
  path: string,
  add: (mark: HTMLElement, key: string) => void,
) {
  const root = cardPreview(node.nodeEl);
  if (!root) return;
  const marks = root.querySelectorAll<HTMLElement>('mark');
  if (!marks.length) return;
  const data = node.getData();
  if (data.type !== 'text' && data.type !== 'file') return;
  const source = data.file ? ['file', data.file] : ['text', path, node.id];
  const occurrences = new Map<string, number>();
  const paragraphs = new Map<Element, string>();
  for (const mark of Array.from(marks)) {
    if (
      mark.closest('.markdown-preview-view') !== root ||
      mark.closest(
        'pre,code,.internal-embed,.search-result-container,.is-collapsed .callout-content',
      ) ||
      mark.matches('[role],[tabindex],[aria-label]') ||
      mark.querySelector('mark,input,button,svg,img,iframe')
    )
      continue;
    const answer = plain(mark);
    if (!answer) continue;
    const block =
      mark.closest('p,li,td,th,h1,h2,h3,h4,h5,h6') ?? mark.parentElement!;
    let context = paragraphs.get(block);
    if (context === undefined) {
      context = plain(block);
      paragraphs.set(block, context);
    }
    const signature = JSON.stringify([context, answer]);
    const occurrence = occurrences.get(signature) ?? 0;
    occurrences.set(signature, occurrence + 1);
    add(mark, recallKey(JSON.stringify(source), context, answer, occurrence));
  }
}
