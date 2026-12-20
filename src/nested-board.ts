import type {TextFileView, View} from 'obsidian';
import type {AllCanvasNodeData, CanvasData} from 'obsidian/canvas';
import {canUseCards} from './card-actions';
import {attempt} from './lifecycle';
import {isEntry} from './nested-data';

export interface NativeCard {
  id: string;
  isEditing?: boolean;
  nodeEl: HTMLElement;
  getData(): AllCanvasNodeData;
  setData(data: AllCanvasNodeData): void;
  getBBox(): {minX: number; minY: number; maxX: number; maxY: number};
}

export interface NestedBoard {
  view: TextFileView;
  data?: CanvasData;
  readonly: boolean;
  nodes: ReadonlyMap<string, NativeCard>;
  selection: ReadonlySet<NativeCard>;
  canvasEl: HTMLElement;
  wrapperEl: HTMLElement;
  cardMenuEl?: HTMLElement;
  posCenter(): {x: number; y: number};
  getData(): CanvasData;
  importData(data: CanvasData, replace: boolean): void;
  requestPushHistory: {run(): void};
  requestSave(pushHistory?: boolean): void;
  history?: {data: unknown[]; current: number};
  updateHistoryUI?(): void;
  selectOnly?(card: NativeCard): void;
}

export function nestedHost(value: unknown, view: View): value is NestedBoard {
  const c = value as Partial<NestedBoard> | undefined;
  return !!(
    c &&
    c.view === view &&
    c.wrapperEl?.ownerDocument.defaultView?.MutationObserver &&
    c.canvasEl?.classList &&
    typeof c.nodes?.get === 'function' &&
    typeof c.nodes.values === 'function' &&
    typeof c.selection?.has === 'function'
  );
}

export function writable(c: NestedBoard) {
  return (
    c.readonly === false &&
    c.wrapperEl.isConnected &&
    !!c.view.file &&
    !c.wrapperEl.classList.contains('canvas-lod-inking') &&
    !c.wrapperEl.classList.contains('canvas-lod-comment-editing') &&
    typeof c.getData === 'function' &&
    typeof c.importData === 'function' &&
    typeof c.requestSave === 'function' &&
    typeof c.requestPushHistory?.run === 'function'
  );
}

export function selected(c: NestedBoard, expand = false) {
  const cards = new Set<NativeCard>();
  if (!writable(c) || !canUseCards(c, expand ? cards : undefined)) return [];
  if (!expand) {
    for (const n of c.selection) if (c.nodes.get(n.id) === n) cards.add(n);
  }
  return [...cards];
}

export function pinSelection(c: NestedBoard) {
  return pinChange(c, selected(c));
}

/** A badge belongs to one card, even with a different active selection. */
export function unpinCard(c: NestedBoard, card: NativeCard) {
  if (!writable(c) || card.isEditing || c.nodes.get(card.id) !== card) return;
  const change = pinChange(c, [card], true);
  return change?.pin === false ? change : undefined;
}

function pinSnapshot(cards: NativeCard[]) {
  if (!cards.length) return;
  const changes = cards.map(card => ({card, data: card.getData()}));
  if (
    changes.some(
      ({card, data}) =>
        typeof card.setData !== 'function' ||
        (data.canvasLodPreview !== undefined &&
          typeof data.canvasLodPreview !== 'boolean') ||
        (data.type === 'group' &&
          !data.canvasLodPreview &&
          !data.label &&
          !data.background),
    )
  )
    return;
  const pin = changes.some(({data}) => data.canvasLodPreview !== true);
  return {pin, changes};
}

function pinChange(c: NestedBoard, cards: NativeCard[], badge = false) {
  const pin = pinSnapshot(cards)?.pin;
  if (pin === undefined) return;
  const file = c.view.file;
  return {
    pin,
    nodes: cards,
    run: () => {
      c.requestPushHistory.run();
      if (c.view.file !== file || !writable(c)) return;
      const current = badge ? cards : selected(c);
      if (
        current.length !== cards.length ||
        current.some(
          (card, i) =>
            card !== cards[i] ||
            card.isEditing ||
            c.nodes.get(card.id) !== card,
        )
      )
        return;
      const snapshot = pinSnapshot(current);
      if (!snapshot || snapshot.pin !== pin) return;
      const {changes} = snapshot;
      const touched: typeof changes = [];
      try {
        for (const {card, data} of changes) {
          if (pin && data.canvasLodPreview === true) continue;
          const next = {...data};
          if (pin) next.canvasLodPreview = true;
          else delete next.canvasLodPreview;
          touched.push({card, data});
          card.setData(next);
        }
        c.requestSave();
        c.requestPushHistory.run();
      } catch (error) {
        // A failing setter may reject the rollback as well. Restore the
        // remaining cards independently and preserve the original error.
        for (const {card, data} of touched.reverse())
          attempt('restore preview pin', () => card.setData(data));
        throw error;
      }
    },
  };
}

export function entryFor(card: NativeCard) {
  const data = card.getData();
  return isEntry(data) ? data : undefined;
}
