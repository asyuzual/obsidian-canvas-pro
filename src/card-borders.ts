import {canUseCards} from './card-actions';
import {watchImportedCards, type InitialCards} from './canvas-import';
import {attempt} from './lifecycle';

export const STICKY = 'canvas-lod-sticky';
export const BORDERLESS = 'canvas-lod-borderless';

interface CardData {
  type: string;
  canvasLodBorderless?: boolean;
  canvasLodSticky?: boolean;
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
  initial?: InitialCards,
) {
  const canvas = value as Board;
  if (
    mounted.has(canvas) ||
    typeof canvas?.nodes?.values !== 'function' ||
    typeof canvas.nodes.get !== 'function'
  )
    return null;
  const notify = () => attempt('border button', () => onChange?.());
  let stop: (() => void) | undefined;
  const dispose = () => {
    if (mounted.get(canvas) !== notify) return;
    mounted.delete(canvas);
    stop?.();
    for (const card of canvas.nodes.values())
      attempt('remove border style', () =>
        card.nodeEl?.classList.remove(BORDERLESS, STICKY),
      );
  };
  mounted.set(canvas, notify);
  try {
    stop = watchImportedCards(
      canvas,
      (card, read) => render(card, read(card)),
      {changed: notify, initial},
    );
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
  const target = selection(value);
  if (!target) return false;
  const {canvas, hide} = target;
  const selected = new Set(canvas.selection);
  canvas.requestPushHistory.run();
  const cards: Change[] = [];
  if (
    canvas.selection.size !== selected.size ||
    [...selected].some(card => !canvas.selection.has(card)) ||
    selection(value, cards)?.hide !== hide
  )
    return false;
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
