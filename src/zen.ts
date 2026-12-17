import {attempt} from './lifecycle';

const CAPTURE = {capture: true};
const MODE = 'canvas-lod-zen';
const NEAR = 'data-canvas-lod-zen-near';

interface Card {
  id: string;
  nodeEl: HTMLElement;
  isEditing?: boolean;
  setIsEditing?(editing: boolean): void;
  getBBox(): unknown;
}

interface Edge {
  id: string;
  from: {node: Card};
  to: {node: Card};
  lineGroupEl: Element;
  lineEndGroupEl: Element;
  labelElement?: {wrapperEl: HTMLElement};
}

interface Board {
  canvasEl: HTMLElement;
  selection: ReadonlySet<Card | Edge>;
  nodes: ReadonlyMap<string, Card>;
  edges: ReadonlyMap<string, Edge>;
  view?: {file: unknown};
  getEdgesForNode(node: Card): Edge[];
  getContainingNodes(box: unknown): Card[];
}

type Target = {kind: 'nodes' | 'edges'; id: string};

/** Only expand the original selection. In a cycle the newly visible
 * neighbors must not recursively reveal the whole connected component. */
function neighborhood(board: Board, targets: Target[]) {
  const seeds = new Set<Card>();
  const bright = new Set<Element>();
  function include(edge: Edge) {
    bright.add(edge.from.node.nodeEl);
    bright.add(edge.to.node.nodeEl);
    bright.add(edge.lineGroupEl);
    bright.add(edge.lineEndGroupEl);
    const label = edge.labelElement?.wrapperEl;
    if (label) bright.add(label);
  }
  for (const {kind, id} of targets) {
    const item = board[kind]?.get(id);
    if (!item) continue;
    if (!('nodeEl' in item)) {
      include(item);
      continue;
    }
    seeds.add(item);
    if (item.nodeEl.classList.contains('canvas-node-group')) {
      for (const child of board.getContainingNodes(item.getBBox()))
        seeds.add(child);
    }
  }
  for (const card of seeds) {
    bright.add(card.nodeEl);
    for (const edge of board.getEdgesForNode(card)) include(edge);
  }
  for (const el of bright) if (!el?.setAttribute) return;
  return bright;
}

/** Observe selection changes only while Zen is active. Canvas reuses node
 * and line elements offscreen, but creates labels lazily as they enter view. */
export function installZen(value: unknown, wrapper?: HTMLElement) {
  const board = value as Board;
  const layer = board?.canvasEl;
  const win = wrapper?.ownerDocument.defaultView;
  if (
    !wrapper ||
    !win?.MutationObserver ||
    !layer?.classList ||
    typeof board.selection?.[Symbol.iterator] !== 'function' ||
    typeof board.getEdgesForNode !== 'function'
  )
    return null;

  let destroyed = false;
  let targets: Target[] = [];
  let file: unknown;
  let bright = new Set<Element>();
  let observer: MutationObserver | undefined;
  const stop = () => {
    observer?.disconnect();
    observer = undefined;
    wrapper.removeEventListener('keydown', onKey, CAPTURE);
    win.removeEventListener('keydown', onEditorEscape, CAPTURE);
    targets = [];
    file = undefined;
    layer.classList.remove(MODE);
    wrapper.classList.remove('canvas-lod-zen-active');
    for (const el of bright) el.removeAttribute(NEAR);
    bright.clear();
  };
  // Canvas can remove the editor iframe on Escape but leave its card in
  // editing mode with focus on the document body. Let the editor handle
  // Escape first, then recover only if that exact editor has gone away.
  const onEditorEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented)
      return;
    const doc = wrapper.ownerDocument;
    const frame = doc.activeElement;
    if (
      !frame?.matches('iframe.embed-iframe.is-controlled') ||
      !layer.contains(frame)
    )
      return;
    const session = observer;
    for (const card of board.selection) {
      if (!('nodeEl' in card) || !card.nodeEl.contains(frame)) continue;
      win.requestAnimationFrame(() => {
        if (
          !session ||
          session !== observer ||
          board.view?.file !== file ||
          frame.isConnected ||
          doc.activeElement !== doc.body ||
          !board.selection.has(card) ||
          !card.nodeEl.isConnected ||
          card.nodeEl.querySelector('iframe.embed-iframe.is-controlled') ||
          doc.querySelector('.modal-container, .menu')
        )
          return;
        if (card.isEditing)
          attempt('finish Zen edit', () => card.setIsEditing?.(false));
        wrapper.focus({preventScroll: true});
      });
      break;
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (
      (event.key !== 'Escape' && event.key !== 'Enter') ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      (event.target as Element)?.closest?.(
        'input,textarea,[contenteditable],.canvas-lod-margin-panel,.canvas-lod-selection-tools',
      ) ||
      layer.querySelector(':scope > .canvas-node.is-editing') ||
      wrapper.ownerDocument.querySelector('.modal-container, .menu')
    )
      return;
    // Enter on a link, review prompt or button still belongs to that control.
    if (event.key === 'Enter') {
      if (event.target !== wrapper) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    stop();
  };
  const refresh = () => {
    if (
      board.view?.file !== file ||
      wrapper.classList.contains('canvas-lod-inking')
    )
      return stop();
    // Canvas clears selection on blur and blank clicks. Remember only the
    // anchors, so deleting one or changing its links still updates the view.
    const next = attempt('Zen selection', () => {
      if (board.selection.size) {
        targets = Array.from(board.selection, item => ({
          kind: 'nodeEl' in item ? 'nodes' : 'edges',
          id: item.id,
        }));
      }
      return neighborhood(board, targets);
    });
    if (!next?.size) return stop();
    for (const el of bright) if (!next.has(el)) el.removeAttribute(NEAR);
    for (const el of next) if (!bright.has(el)) el.setAttribute(NEAR, '');
    bright = next;
  };
  function relevant(record: MutationRecord) {
    const target = record.target as Element;
    // The native menu detaches on deselection, even if the focused card
    // itself has already scrolled offscreen. Ignore menu moves during zoom.
    if (target === wrapper)
      return record.type === 'attributes' || !board.selection.size;
    return (
      target === layer ||
      target.classList.contains('canvas-edges') ||
      (record.type === 'attributes' &&
        (target.parentElement === layer ||
          target.parentElement?.classList.contains('canvas-edges')))
    );
  }
  return {
    get active() {
      return !!observer;
    },
    toggle() {
      if (destroyed) return;
      if (observer) return stop();
      try {
        file = board.view?.file;
        refresh();
        if (!bright.size) return;
        // Hiding the focused button would send key events to the document
        // body. Keep shortcuts on this canvas without scrolling it or its cards.
        const focused = wrapper.ownerDocument.activeElement;
        if (
          focused &&
          (focused === wrapper.ownerDocument.body ||
            focused.closest(
              '.canvas-menu-container, .canvas-controls, .canvas-card-menu',
            ))
        )
          wrapper.focus({preventScroll: true});
        layer.classList.add(MODE);
        wrapper.classList.add('canvas-lod-zen-active');
        wrapper.addEventListener('keydown', onKey, CAPTURE);
        win.addEventListener('keydown', onEditorEscape, CAPTURE);
        const classes = {attributes: true, attributeFilter: ['class']};
        observer = new win.MutationObserver(records => {
          if (records.some(relevant)) refresh();
        });
        observer.observe(wrapper, {...classes, childList: true});
        observer.observe(layer, {...classes, childList: true, subtree: true});
      } catch (error) {
        stop();
        throw error;
      }
    },
    destroy() {
      destroyed = true;
      stop();
    },
  };
}
