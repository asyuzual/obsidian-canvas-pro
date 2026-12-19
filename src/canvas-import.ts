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
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor ? !descriptor.configurable : !Object.isExtensible(target))
    return false;
  const previous: unknown = Reflect.get(target, key);
  if (typeof previous !== 'function') return false;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    try {
      return Reflect.apply(previous, this, args) as unknown;
    } finally {
      attempt('import notification', () => notify(args[0], args[1] !== false));
    }
  };
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value: wrapped,
  });
  const restore = () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== wrapped)
      return false;
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
    return true;
  };
  cleanup.add(() => {
    // Arrow history can wrap applyHistory later and unwind after us on
    // unload. Retry once, without replacing another plugin's live wrapper.
    if (!restore())
      queueMicrotask(() => attempt('restore import hook', restore));
  });
  return true;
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

/** Only the first mount needs to enumerate existing cards. */
export function watchImportedCards<T extends {id: string}>(
  board: {nodes: ReadonlyMap<string, T>},
  render: (card: T) => void,
  changed?: (replace: boolean) => void,
  missing?: (id: string) => void,
) {
  function refresh(input?: unknown) {
    const data = input as {nodes?: {id: string}[]} | undefined;
    const entries = Array.isArray(data?.nodes)
      ? data.nodes
      : board.nodes.values();
    for (const {id} of entries) {
      const card = board.nodes.get(id);
      if (card) attempt('imported card', () => render(card));
      else if (missing) attempt('removed card', () => missing(id));
    }
  }
  refresh();
  return onCanvasImport(board, (input, replace) => {
    refresh(input);
    changed?.(replace);
  });
}

interface Card {
  id: string;
  getData(): {canvasLodMarginNotes?: unknown};
}

export function watchMarginNotes(
  value: unknown,
  mark: (id: string, notes: unknown) => void,
) {
  const board = value as {nodes: ReadonlyMap<string, Card>};
  return watchImportedCards(board, card =>
    mark(card.id, card.getData().canvasLodMarginNotes),
  );
}
