import {cardPreview} from './native-zoom';
import {recallKey} from './recall-memory';

interface Note {
  id: string;
  nodeEl: HTMLElement;
  getBBox(): unknown;
  getData(): {
    type: string;
    file?: string;
    canvasLodRecallSource?: unknown;
    canvasLodChild?: unknown;
  };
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

/** Resolve cards by the IDs captured when review was requested. Canvas can
 * replace a card and its element on undo. Reindex at most once per batch. */
export function reviewCards(
  board: RecallBoard,
  selection: ReadonlySet<string> | null,
) {
  const owners = new WeakMap<HTMLElement, string>();
  return (elements: Iterable<HTMLElement>) => {
    const cards: Note[] = [];
    let indexed = false;
    for (const el of elements) {
      if (el.parentElement !== board.canvasEl) continue;
      if (!indexed && !owners.has(el)) {
        for (const node of board.nodes.values())
          if (node.nodeEl) owners.set(node.nodeEl, node.id);
        indexed = true;
      }
      const id = owners.get(el);
      if (id === undefined || (selection && !selection.has(id))) continue;
      const node = board.nodes.get(id);
      if (node?.nodeEl === el) cards.push(node);
    }
    return cards;
  };
}

/** Capture before Zen without intercepting another pane's shortcuts.
 * Hiding the grade buttons can temporarily leave focus on the body. */
export function isReviewKey(wrapper: HTMLElement, event: KeyboardEvent) {
  if (
    !['Escape', 'Enter', ' '].includes(event.key) ||
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return false;
  const target = event.target as Element | null;
  if (
    !target?.closest ||
    target.closest(
      'input, textarea, select, [contenteditable], [role="textbox"], .canvas-lod-margin-panel',
    )
  )
    return false;
  const doc = wrapper.ownerDocument;
  const fallback =
    target === doc.body &&
    doc.activeElement === doc.body &&
    wrapper.closest('.workspace-leaf.mod-active');
  return (
    (wrapper.contains(target) || !!fallback) &&
    !doc.querySelector('.modal-container, .menu')
  );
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
  if (data.type === 'file' && data.canvasLodChild === true) return;
  // A moved text card retains its original canvas and node ID. A native
  // duplicate gets a fresh node ID, so it still has independent progress.
  const origin = data.canvasLodRecallSource;
  const original =
    typeof origin === 'string' && /\.canvas$/i.test(origin) ? origin : path;
  const source = data.file ? ['file', data.file] : ['text', original, node.id];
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
