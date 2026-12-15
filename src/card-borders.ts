import {canUseCards} from './card-actions';
import {attempt} from './lifecycle';

export const STICKY = 'canvas-lod-sticky';
export const BORDERLESS = 'canvas-lod-borderless';

interface CardData {
  type: string;
  canvasLodBorderless?: boolean;
  canvasLodSticky?: boolean;
  canvasLodMarginNotes?: unknown;
}

interface Card {
  id: string;
  nodeEl: HTMLElement;
  getData(): CardData;
  setData(data: CardData): void;
}

interface Board {
  nodes: ReadonlyMap<string, Card>;
  selection: ReadonlySet<Card>;
  importData(...args: unknown[]): unknown;
  requestSave(): void;
  requestPushHistory: {run(): void};
}

const mounted = new WeakMap<Board, () => void>();

function render(card: Card, data = card.getData()) {
  card.nodeEl?.classList.toggle(
    STICKY,
    data.type === 'text' && data.canvasLodSticky === true,
  );
  card.nodeEl?.classList.toggle(
    BORDERLESS,
    data.type !== 'group' && data.canvasLodBorderless === true,
  );
}

/** Canvas reuses node elements for undo/redo. Reapply the saved flag after
 * imports, including pasted cards, without observing pan, zoom or saves. */
export function installCardBorders(
  value: unknown,
  onChange?: () => void,
  onCard?: (id: string, notes: unknown) => void,
  onImport?: (data: unknown) => void,
) {
  const canvas = value as Board;
  if (
    mounted.has(canvas) ||
    typeof canvas?.nodes?.values !== 'function' ||
    typeof canvas.nodes.get !== 'function' ||
    typeof canvas.importData !== 'function'
  )
    return null;
  const descriptor = Object.getOwnPropertyDescriptor(canvas, 'importData');
  if (descriptor ? !descriptor.configurable : !Object.isExtensible(canvas))
    return null;

  function refresh(input?: unknown) {
    const data = input as {nodes?: {id: string}[]} | undefined;
    // Restrict paste and undo work to imported IDs when provided.
    const entries = Array.isArray(data?.nodes)
      ? data.nodes
      : canvas.nodes.values();
    for (const {id} of entries) {
      const card = canvas.nodes.get(id);
      if (card)
        attempt('card appearance', () => {
          const current = card.getData();
          render(card, current);
          onCard?.(id, current.canvasLodMarginNotes);
        });
    }
  }
  const notify = () => attempt('border button', () => onChange?.());
  const previous = canvas.importData;
  const wrapped = (...args: unknown[]) => {
    try {
      return previous.apply(canvas, args);
    } finally {
      // Another plugin can retain this wrapper across unload and reload.
      if (mounted.get(canvas) === notify) {
        attempt('import borders', () => refresh(args[0]));
        if (onImport) attempt('import previews', () => onImport(args[0]));
        notify();
      }
    }
  };
  Object.defineProperty(canvas, 'importData', {
    configurable: true,
    writable: true,
    value: wrapped,
  });
  const dispose = () => {
    if (mounted.get(canvas) !== notify) return;
    mounted.delete(canvas);
    if (
      Object.getOwnPropertyDescriptor(canvas, 'importData')?.value === wrapped
    ) {
      if (descriptor) Object.defineProperty(canvas, 'importData', descriptor);
      else Reflect.deleteProperty(canvas, 'importData');
    }
    for (const card of canvas.nodes.values())
      attempt('remove border style', () =>
        card.nodeEl?.classList.remove(BORDERLESS, STICKY),
      );
  };
  mounted.set(canvas, notify);
  try {
    refresh();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

// A mixed selection becomes uniformly borderless on the first toggle.
// Never expand a group or write to an edge, even if selected with a card.
type Change = {card: Card; before: CardData};
function selection(value: unknown, cards?: Change[]) {
  const canvas = value as Board;
  if (
    !mounted.has(canvas) ||
    !canUseCards(value) ||
    typeof canvas.requestSave !== 'function' ||
    typeof canvas.requestPushHistory?.run !== 'function'
  )
    return;
  let hide: boolean | undefined;
  for (const card of canvas.selection) {
    if (canvas.nodes.get(card.id) !== card) continue;
    const before = card.getData();
    if (before.type === 'group') continue;
    if (
      typeof card.setData !== 'function' ||
      !card.nodeEl?.classList ||
      (before.canvasLodBorderless !== undefined &&
        typeof before.canvasLodBorderless !== 'boolean')
    )
      return;
    hide = hide || !before.canvasLodBorderless;
    cards?.push({card, before});
  }
  return hide === undefined ? undefined : {canvas, hide};
}

export function canToggleCardBorders(value: unknown): value is Board {
  return !!attempt('check card borders', () => selection(value));
}

export function willHideBorders(value: unknown) {
  return selection(value)?.hide;
}

export function toggleCardBorders(value: unknown) {
  const cards: Change[] = [];
  const target = selection(value, cards);
  if (!target) return false;
  const {canvas, hide} = target;
  canvas.requestPushHistory.run();
  const changed: Change[] = [];
  try {
    for (const entry of cards) {
      const {card, before} = entry;
      if (!!before.canvasLodBorderless === hide) continue;
      const next = {...before};
      if (hide) next.canvasLodBorderless = true;
      else delete next.canvasLodBorderless;
      changed.push(entry);
      card.setData(next);
      render(card, next);
    }
  } catch (error) {
    for (const {card, before} of changed.reverse())
      attempt('undo border change', () => {
        card.setData(before);
        render(card, before);
      });
    throw error;
  }
  canvas.requestSave();
  canvas.requestPushHistory.run();
  mounted.get(canvas)?.();
  return true;
}
