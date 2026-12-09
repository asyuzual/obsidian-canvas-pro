interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Card {
  id: string;
  isEditing?: boolean;
  getBBox(): Box;
  getData(): {type: string};
}

interface SelectionData {
  nodes: {id: string; x: number; y: number; width: number; height: number}[];
  edges: {id: string; fromNode: string; toNode: string}[];
}

interface SelectableCanvas {
  readonly: boolean;
  wrapperEl: HTMLElement;
  selection: ReadonlySet<Card>;
  nodes: ReadonlyMap<string, Card>;
  getContainingNodes?(box: Box): Card[];
  getSelectionData?(nodes: Set<Card>): SelectionData;
  selectAll?(nodes: Set<Card>): void;
}

export interface CardCanvas extends SelectableCanvas {
  getSelectionData(nodes: Set<Card>): SelectionData;
  getIntersectingNodes(box: Box): Card[];
  cloneData(data: SelectionData, offset: {x: number; y: number}): SelectionData;
  importData(data: SelectionData, replace: false): Set<Card>;
  selectAll(nodes: Set<Card>): void;
  requestSave(): void;
  requestPushHistory: {run(): void};
  panIntoView?(box: Box): void;
}

function supportsSelection(value: unknown): value is SelectableCanvas {
  const c = value as Partial<SelectableCanvas> | undefined;
  return (
    typeof c?.readonly === 'boolean' &&
    typeof c.wrapperEl?.classList?.contains === 'function' &&
    typeof c.selection?.has === 'function' &&
    typeof c.selection[Symbol.iterator] === 'function' &&
    typeof c.nodes?.get === 'function'
  );
}

/** Check only the active selection. Clipboard and mutation APIs vary separately. */
export function canUseCards(c: unknown): c is SelectableCanvas {
  try {
    if (
      !supportsSelection(c) ||
      !c.wrapperEl.isConnected ||
      c.readonly ||
      c.wrapperEl.classList.contains('canvas-lod-inking') ||
      !c.selection.size
    )
      return false;
    let canExpand = false;
    try {
      canExpand = typeof c.getContainingNodes === 'function';
    } catch {
      // Only group selections depend on this private getter.
    }
    let found = false;
    for (const item of c.selection) {
      if (item.isEditing) return false;
      if (c.nodes.get(item.id) !== item) continue;
      if (typeof item.getData !== 'function') return false;
      // Never copy a group without its children on an older host.
      if (
        (!canExpand || typeof item.getBBox !== 'function') &&
        item.getData().type === 'group'
      )
        return false;
      found = true;
    }
    return found;
  } catch {
    return false;
  }
}

export function supportsCardDuplicate(value: unknown): value is CardCanvas {
  const c = value as Partial<CardCanvas>;
  try {
    return (
      supportsSelection(value) &&
      typeof structuredClone === 'function' &&
      typeof value.nodes.has === 'function' &&
      typeof value.nodes.values === 'function' &&
      typeof c.getSelectionData === 'function' &&
      typeof c.cloneData === 'function' &&
      typeof c.importData === 'function' &&
      typeof c.getIntersectingNodes === 'function' &&
      typeof c.selectAll === 'function' &&
      typeof c.requestSave === 'function' &&
      typeof c.requestPushHistory?.run === 'function'
    );
  } catch {
    return false;
  }
}

export function canDuplicateCards(value: unknown): value is CardCanvas {
  return supportsCardDuplicate(value) && canUseCards(value);
}

// Match native modifier-drag, including cards inside a selected group.
// Let Canvas serialize custom fields, the selection center and internal edges.
function selectedCards(c: SelectableCanvas) {
  const cards = new Set<Card>();
  for (const item of c.selection) {
    if (c.nodes.get(item.id) !== item) continue;
    cards.add(item);
    if (item.getData().type === 'group') {
      if (!c.getContainingNodes) return;
      for (const child of c.getContainingNodes(item.getBBox()))
        cards.add(child);
    }
  }
  for (const card of cards) if (card.isEditing) return;
  return cards;
}

function snapshot(c: SelectableCanvas, cards: Set<Card>) {
  const data = c.getSelectionData?.(cards);
  if (data?.nodes?.length && Array.isArray(data.edges)) return data;
  return undefined;
}

interface DesktopWindow extends Window {
  electron?: {remote?: {getCurrentWebContents?(): {copy?(): void}}};
}

function desktopBridge(doc: Document) {
  try {
    const remote = (doc.defaultView as DesktopWindow | null)?.electron?.remote;
    return remote?.getCurrentWebContents?.bind(remote);
  } catch {
    return undefined;
  }
}

export function supportsCardCopy(value: unknown): value is SelectableCanvas {
  try {
    if (!supportsSelection(value)) return false;
    const doc = value.wrapperEl.ownerDocument;
    return (
      typeof value.wrapperEl.focus === 'function' &&
      (!!desktopBridge(doc) ||
        (typeof value.getSelectionData === 'function' &&
          typeof doc.execCommand === 'function' &&
          typeof doc.addEventListener === 'function' &&
          typeof doc.removeEventListener === 'function'))
    );
  } catch {
    return false;
  }
}

export function canCopyCards(value: unknown): value is SelectableCanvas {
  return supportsCardCopy(value) && canUseCards(value);
}

/** Native macOS menus can fire after Chromium's user gesture has expired.
 * Use the same copy route as the built-in desktop selection menu. */
export function copyCards(c: unknown): boolean {
  if (!canCopyCards(c)) return false;
  const cards = selectedCards(c);
  if (!cards?.size) return false;
  const host = c.wrapperEl;
  const doc = host.ownerDocument;
  host.focus({preventScroll: true});
  if (doc.activeElement !== host) return false;
  try {
    const contents = desktopBridge(doc)?.();
    if (typeof contents?.copy === 'function') {
      const expand = [...cards].some(card => !c.selection.has(card));
      if (!expand || typeof c.selectAll === 'function') {
        if (expand) c.selectAll?.(cards);
        contents.copy();
        return true;
      }
    }
  } catch {
    // A restricted desktop bridge may exist but deny access. Use the same
    // native Canvas payload as a browser host, never a plain-text fallback.
  }

  // Scope the listener to this command so it cannot intercept later text.
  if (typeof doc.execCommand !== 'function') return false;
  const data = snapshot(c, cards);
  if (!data) return false;
  const payload = JSON.stringify(data);
  let copied = false;
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData || event.defaultPrevented) return;
    event.clipboardData.setData('obsidian/canvas', payload);
    event.preventDefault();
    copied = true;
  };
  doc.addEventListener('copy', write, {capture: true, once: true});
  try {
    return doc.execCommand('copy') && copied;
  } finally {
    doc.removeEventListener('copy', write, true);
  }
}

function bounds(data: SelectionData): Box {
  const b = {minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity};
  for (const {x, y, width, height} of data.nodes) {
    b.minX = Math.min(b.minX, x);
    b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x + width);
    b.maxY = Math.max(b.maxY, y + height);
  }
  return b;
}

function placement(c: CardCanvas, box: Box) {
  const dx = box.maxX - box.minX + 40;
  const dy = box.maxY - box.minY + 40;
  for (const [x, y] of [
    [dx, 0],
    [0, dy],
    [-dx, 0],
    [0, -dy],
  ]) {
    const area = {
      minX: box.minX + x,
      maxX: box.maxX + x,
      minY: box.minY + y,
      maxY: box.maxY + y,
    };
    if (!c.getIntersectingNodes(area).length) return {x, y};
  }
  // A dense board may have no free adjacent spot. Find the end of this row.
  let right = box.maxX;
  for (const card of c.nodes.values()) {
    const other = card.getBBox();
    if (other.maxY >= box.minY && other.minY <= box.maxY)
      right = Math.max(right, other.maxX);
  }
  return {x: right - box.minX + 40, y: 0};
}

export function duplicateCards(c: unknown) {
  if (!canDuplicateCards(c)) return false;
  const cards = selectedCards(c);
  if (!cards?.size) return false;
  const data = snapshot(c, cards);
  if (!data) return false;
  const box = bounds(data);
  if (!Object.values(box).every(Number.isFinite)) return false;
  // Native cloneData rewrites IDs and coordinates in place.
  const clone = c.cloneData(structuredClone(data), placement(c, box));
  // Reject changed native return formats before touching history or the board.
  if (
    !Array.isArray(clone?.nodes) ||
    clone.nodes.length !== data.nodes.length ||
    !Array.isArray(clone.edges) ||
    !Object.values(bounds(clone)).every(Number.isFinite)
  )
    return false;
  const ids = new Set<string>();
  for (const {id} of clone.nodes) {
    if (typeof id !== 'string' || !id || ids.has(id) || c.nodes.has(id))
      return false;
    ids.add(id);
  }
  c.requestPushHistory.run();
  const added = c.importData(clone, false);
  if (!added?.size) return false;
  c.requestSave();
  c.requestPushHistory.run();
  // The edit is already saved. An incompatible viewport method must not make
  // this look like a failed duplication and prompt a second insertion.
  try {
    c.selectAll(added);
    c.wrapperEl.focus({preventScroll: true});
    c.panIntoView?.(bounds(clone));
  } catch (error) {
    console.warn('[canvas-lod] Could not reveal duplicated cards', error);
  }
  return true;
}
