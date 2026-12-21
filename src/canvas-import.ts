import {observeMethod} from './canvas-method';
import {attempt, Cleanup} from './lifecycle';

type Listener = (input: unknown, replace: boolean) => void;
interface Watch {
  listeners: Set<Listener>;
  cleanup: Cleanup;
}

const watches = new WeakMap<object, Watch>();

function after(
  target: object,
  key: string,
  notify: Listener,
  cleanup: Cleanup,
) {
  return observeMethod(target, key, cleanup, {after: notify});
}

function install(board: object) {
  const cleanup = new Cleanup();
  const listeners = new Set<Listener>();
  const publish = (input: unknown, replace: boolean) => {
    for (const listener of listeners)
      attempt('canvas import', () => listener(input, replace));
  };
  const imported = attempt('watch imports', () =>
    after(board, 'importData', publish, cleanup),
  );
  // Native addNode runs before setData. Flush changed IDs once the batch
  // settles. Some hosts expose only the node map, so watch that instance
  // when the board method is unavailable. Never patch a shared prototype.
  const ids = new Set<string>();
  let scheduled = false;
  let reconcile = false;
  const queue = (node: unknown) => {
    if (!listeners.size) return;
    const id = typeof node === 'string' ? node : (node as {id?: unknown})?.id;
    if (typeof id === 'string') ids.add(id);
    else reconcile = true;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const nodes = Array.from(ids, id => ({id}));
      ids.clear();
      const replace = reconcile;
      reconcile = false;
      publish({nodes}, replace);
    });
  };
  // Undo can reuse the native node object and only call its setData.
  // Merge the snapshot IDs with any add/remove notifications from that
  // same operation. A missing snapshot still reconciles existing marks.
  const history = (input: unknown) => {
    if (!listeners.size) return;
    const snapshot = (input as {nodes?: {id: string}[]})?.nodes;
    if (Array.isArray(snapshot)) {
      for (const node of snapshot)
        if (typeof node?.id === 'string') ids.add(node.id);
    }
    queue(undefined);
  };
  if (!imported)
    attempt('watch history', () =>
      after(board, 'applyHistory', history, cleanup),
    );
  const nodes = (board as {nodes?: object}).nodes;
  for (const [key, fallback] of [
    ['addNode', 'set'],
    ['removeNode', 'delete'],
    ['clear', 'clear'],
  ]) {
    // Native deletion and clear do not necessarily go through importData.
    // Even when imports are available, publish removed IDs in one batch.
    if (imported && key === 'addNode') continue;
    if (!attempt(key, () => after(board, key, queue, cleanup)) && nodes)
      attempt('node ' + fallback, () => after(nodes, fallback, queue, cleanup));
  }
  return {cleanup, listeners};
}

/** One observer per board, shared by independent features. */
export function onCanvasImport(board: object, listener: Listener) {
  let watch = watches.get(board);
  if (!watch) watches.set(board, (watch = install(board)));
  watch.listeners.add(listener);
  return () => {
    if (watch.listeners.delete(listener) && !watch.listeners.size) {
      watches.delete(board);
      watch.cleanup.dispose();
    }
  };
}

function readCard<T>(card: {getData(): T}): Readonly<T> {
  return card.getData();
}

type Visit = (id: string, read: typeof readCard) => void;

/** Batch only the first read-only preview pass. The snapshot lives for one
 * card, never across imports, retries or editor changes. */
export class InitialCards {
  private visitors: Set<Visit> | undefined = new Set();
  private nodes?: ReadonlyMap<string, {id: string}>;

  add(nodes: ReadonlyMap<string, {id: string}>, visit: Visit) {
    if (!this.visitors || (this.nodes && this.nodes !== nodes)) return;
    this.nodes = nodes;
    this.visitors.add(visit);
    const visitors = this.visitors;
    return () => visitors.delete(visit);
  }

  flush() {
    const {nodes, visitors} = this;
    this.nodes = undefined;
    this.visitors = undefined;
    if (!nodes || !visitors) return;
    try {
      for (const {id} of nodes.values()) {
        let current: object | undefined;
        let snapshot: unknown;
        function read<T>(card: {getData(): T}): T {
          if (current !== card) {
            snapshot = card.getData();
            current = card;
          }
          return snapshot as T;
        }
        for (const visit of visitors)
          attempt('initial card', () => visit(id, read));
      }
    } finally {
      visitors.clear();
    }
  }
}

export function watchImportedCards<T extends {id: string}>(
  board: {nodes: ReadonlyMap<string, T>},
  render: (card: T, read: typeof readCard) => void,
  {
    changed,
    missing,
    initial,
  }: {
    changed?: (replace: boolean) => void;
    missing?: (id: string) => void;
    initial?: InitialCards;
  } = {},
) {
  function refresh(input?: unknown) {
    const data = input as {nodes?: {id: string}[]} | undefined;
    const entries = Array.isArray(data?.nodes)
      ? data.nodes
      : board.nodes.values();
    for (const {id} of entries) {
      const card = board.nodes.get(id);
      if (card) attempt('imported card', () => render(card, readCard));
      else if (missing) attempt('removed card', () => missing(id));
    }
  }
  const cancel = initial?.add(board.nodes, (id, read) => {
    const card = board.nodes.get(id);
    if (card) render(card, read);
  });
  if (!cancel) refresh();
  const stop = onCanvasImport(board, (input, replace) => {
    refresh(input);
    changed?.(replace);
  });
  if (!cancel) return stop;
  return () => {
    cancel();
    stop();
  };
}

interface Card {
  id: string;
  getData(): {canvasLodMarginNotes?: unknown};
}

export function watchMarginNotes(
  value: unknown,
  mark: (id: string, notes: unknown) => void,
  initial?: InitialCards,
) {
  const board = value as {nodes: ReadonlyMap<string, Card>};
  return watchImportedCards(
    board,
    (card, read) => mark(card.id, read(card).canvasLodMarginNotes),
    {initial},
  );
}
