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

export interface CardCanvas {
  readonly: boolean;
  wrapperEl: HTMLElement;
  selection: ReadonlySet<Card>;
  nodes: ReadonlyMap<string, Card>;
  getSelectionData(nodes: Set<Card>): SelectionData;
  getContainingNodes(box: Box): Card[];
  getIntersectingNodes(box: Box): Card[];
  cloneData(data: SelectionData, offset: {x: number; y: number}): SelectionData;
  importData(data: SelectionData, replace: false): Set<Card>;
  selectAll(nodes: Set<Card>): void;
  requestSave(): void;
  requestPushHistory: {run(): void};
  panIntoView?(box: Box): void;
}

/** A selection can contain edges. Only actual cards can be duplicated. */
export function canUseCards(value: unknown): value is CardCanvas {
  const c = value as Partial<CardCanvas> | undefined;
  if (
    !c?.wrapperEl?.isConnected ||
    c.readonly !== false ||
    c.wrapperEl.classList.contains('canvas-lod-inking') ||
    !c.selection?.size ||
    typeof c.nodes?.get !== 'function' ||
    typeof c.getSelectionData !== 'function' ||
    typeof c.cloneData !== 'function' ||
    typeof c.importData !== 'function' ||
    typeof c.getContainingNodes !== 'function' ||
    typeof c.getIntersectingNodes !== 'function' ||
    typeof c.selectAll !== 'function' ||
    typeof c.requestSave !== 'function' ||
    typeof c.requestPushHistory?.run !== 'function'
  )
    return false;
  let found = false;
  for (const item of c.selection) {
    if (item.isEditing) return false;
    if (c.nodes.get(item.id) === item) found = true;
  }
  return found;
}

// Match native modifier-drag, including cards inside a selected group.
// Let Canvas serialize custom fields, the selection center and internal edges.
function selectedCards(c: CardCanvas) {
  const cards = new Set<Card>();
  for (const item of c.selection) {
    if (c.nodes.get(item.id) !== item) continue;
    cards.add(item);
    if (item.getData().type === 'group')
      for (const child of c.getContainingNodes(item.getBBox()))
        cards.add(child);
  }
  for (const card of cards) if (card.isEditing) return;
  return cards;
}

function snapshot(c: CardCanvas, cards: Set<Card>) {
  const data = c.getSelectionData(cards);
  if (data?.nodes?.length && Array.isArray(data.edges)) return data;
  return undefined;
}

interface DesktopWindow extends Window {
  electron?: {remote?: {getCurrentWebContents?(): {copy?(): void}}};
}

/** Native macOS menus can fire after Chromium's user gesture has expired.
 * Use the same copy route as the built-in desktop selection menu. */
export function copyCards(c: CardCanvas): boolean {
  if (!canUseCards(c)) return false;
  const cards = selectedCards(c);
  if (!cards?.size) return false;
  const host = c.wrapperEl;
  const doc = host.ownerDocument;
  host.focus({preventScroll: true});
  if (doc.activeElement !== host) return false;
  const win = doc.defaultView as DesktopWindow | null;
  const contents = win?.electron?.remote?.getCurrentWebContents?.();
  if (typeof contents?.copy === 'function') {
    // Make the native selection include a group's children before copying.
    if ([...cards].some(card => !c.selection.has(card))) c.selectAll(cards);
    contents.copy();
    return true;
  }

  // Older hosts may lack the desktop bridge. Scope the fallback listener
  // to this explicit command so it cannot intercept the next text copy.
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

export function duplicateCards(c: CardCanvas) {
  if (!canUseCards(c)) return false;
  const cards = selectedCards(c);
  if (!cards?.size) return false;
  const data = snapshot(c, cards);
  if (!data) return false;
  const box = bounds(data);
  if (!Object.values(box).every(Number.isFinite)) return false;
  // Native cloneData rewrites IDs and coordinates in place.
  const clone = c.cloneData(structuredClone(data), placement(c, box));
  if (!clone?.nodes?.length || clone.nodes.some(n => c.nodes.has(n.id)))
    return false;
  c.requestPushHistory.run();
  const added = c.importData(clone, false);
  if (!added?.size) return false;
  c.requestSave();
  c.requestPushHistory.run();
  c.selectAll(added);
  c.wrapperEl.focus({preventScroll: true});
  c.panIntoView?.(bounds(clone));
  return true;
}
