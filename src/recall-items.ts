import {cellContext} from './table-context';
import type {LegacyPrompt} from './recall-memory';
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

/** Resolve the captured IDs against the current board. A selected round
 * never needs to enumerate cards outside its scope, even on first paint. */
export function reviewCards(
  board: RecallBoard,
  selection: ReadonlySet<string> | null,
) {
  const owners = new WeakMap<HTMLElement, string>();
  function index(initial?: Note[]) {
    function add(node: Note) {
      if (!node.nodeEl) return;
      owners.set(node.nodeEl, node.id);
      if (initial && node.nodeEl.parentElement === board.canvasEl)
        initial.push(node);
    }
    if (selection) {
      for (const id of selection) {
        const node = board.nodes.get(id);
        if (node?.id === id) add(node);
      }
    } else {
      for (const node of board.nodes.values()) add(node);
    }
  }
  function owner(el: HTMLElement) {
    const id = owners.get(el);
    const node = id === undefined ? undefined : board.nodes.get(id);
    return node?.nodeEl === el && node.id === id ? node : undefined;
  }
  return (elements?: Iterable<HTMLElement>) => {
    const cards: Note[] = [];
    if (!elements) {
      index(cards);
      return cards;
    }
    let indexed = false;
    for (const el of elements) {
      if (el.parentElement !== board.canvasEl) continue;
      let node = owner(el);
      // Undo can transfer a reused element to a different node. A stale
      // association is a cache miss even when the element is still mounted.
      if (!node && !indexed) {
        index();
        indexed = true;
        node = owner(el);
      }
      if (node) cards.push(node);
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
  add: (mark: HTMLElement, key: string, legacy?: LegacyPrompt) => void,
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
  const sourceId = JSON.stringify(source);
  const occurrences = new Map<string, number>();
  const tableCounts = new Map<string, number>();
  const ordered: (() => void)[] = [];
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
    const cell = mark.closest<HTMLTableCellElement>('td,th');
    const row = cell && cellContext(cell);
    if (!row) {
      const key = recallKey(sourceId, context, answer, occurrence);
      ordered.push(() => add(mark, key));
      continue;
    }
    const question = JSON.stringify([row, context, answer]);
    const index = tableCounts.get(question) ?? 0;
    tableCounts.set(question, index + 1);
    const originalContext = context;
    ordered.push(() => {
      // Identical rows cannot be distinguished after deletion. Keep their
      // schedules separate from a later, unambiguous single occurrence.
      const key = recallKey(
        sourceId,
        JSON.stringify(['table', question, tableCounts.get(question)]),
        answer,
        index,
      );
      const legacy =
        occurrences.get(signature) === 1
          ? {
              first: recallKey(sourceId, originalContext, answer, 0),
              second: recallKey(sourceId, originalContext, answer, 1),
            }
          : undefined;
      add(mark, key, legacy);
    });
  }
  for (const emit of ordered) emit();
}
