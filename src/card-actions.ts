import {attempt} from './lifecycle';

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

interface EdgeData {
  id: string;
  fromNode: string;
  toNode: string;
}

interface SelectionData {
  nodes: {id: string; x: number; y: number; width: number; height: number}[];
  edges: EdgeData[];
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
  // Canvas versions may return a collection, nothing, or throw after inserting.
  importData(data: SelectionData, replace: false): unknown;
  edges?: ReadonlyMap<string, EdgeData | {getData(): EdgeData}>;
  selectAll(nodes: Set<Card>): void;
  requestSave(): void;
  requestPushHistory: {run(): void};
  panIntoView?(box: Box): void;
}

// Host getters may throw. Keep each capability check independent.
function supported(test: () => boolean) {
  try {
    return test();
  } catch {
    return false;
  }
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

/** Menu probes never serialize healthy cards or expand groups. */
export function canUseCards(
  c: unknown,
  collect?: Set<Card>,
): c is SelectableCanvas {
  return supported(() => {
    if (
      !supportsSelection(c) ||
      !c.wrapperEl.isConnected ||
      c.readonly ||
      c.wrapperEl.classList.contains('canvas-lod-inking') ||
      !c.selection.size
    )
      return false;
    const canExpand = supported(
      () => typeof c.getContainingNodes === 'function',
    );
    let found = false;
    for (const item of c.selection) {
      if (item.isEditing) return false;
      if (c.nodes.get(item.id) !== item) continue;
      if (typeof item.getData !== 'function') return false;
      found = true;
      collect?.add(item);
      const expandable = canExpand && typeof item.getBBox === 'function';
      if (!collect && expandable) continue;
      if (item.getData().type !== 'group') continue;
      if (!expandable) return false;
      if (collect) {
        for (const child of c.getContainingNodes!(item.getBBox())) {
          if (child.isEditing || c.nodes.get(child.id) !== child) return false;
          collect.add(child);
        }
      }
    }
    return found;
  });
}

export function supportsCardDuplicate(value: unknown): value is CardCanvas {
  const c = value as Partial<CardCanvas>;
  return supported(
    () =>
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
      typeof c.requestPushHistory?.run === 'function',
  );
}

export function canDuplicateCards(value: unknown): value is CardCanvas {
  return supportsCardDuplicate(value) && canUseCards(value);
}

function validId(id: string) {
  return typeof id === 'string' && id.trim().length > 0;
}

function snapshot(c: SelectableCanvas, cards: Set<Card>) {
  const data = c.getSelectionData?.(cards);
  if (
    !Array.isArray(data?.nodes) ||
    data.nodes.length !== cards.size ||
    !Array.isArray(data.edges)
  )
    return;
  const ids = new Set(data.nodes.map(n => n.id));
  for (const {id} of cards) if (!validId(id) || !ids.has(id)) return;
  const edges = new Set<string>();
  for (const {id, fromNode, toNode} of data.edges) {
    if (!validId(id) || ids.has(id) || edges.has(id)) return;
    if (!ids.has(fromNode) || !ids.has(toNode)) return;
    edges.add(id);
  }
  return data;
}

interface DesktopWindow extends Window {
  electron?: {remote?: {getCurrentWebContents?(): {copy?(): void}}};
}

function desktopCopy(doc: Document) {
  const remote = (doc.defaultView as DesktopWindow | null)?.electron?.remote;
  const contents = remote?.getCurrentWebContents?.();
  return contents?.copy?.bind(contents);
}

// Canvas paste requires an exact "obsidian/canvas" clipboard format. The
// async Clipboard API prefixes custom formats with "web ", so retain the
// optional native copy event as a fallback for hosts without Electron.
interface CopyTarget extends EventTarget {
  execCommand?(command: 'copy'): boolean;
}

function browserCopy(c: SelectableCanvas, doc: CopyTarget) {
  try {
    if (
      typeof c.getSelectionData === 'function' &&
      typeof doc.execCommand === 'function' &&
      typeof doc.addEventListener === 'function' &&
      typeof doc.removeEventListener === 'function'
    )
      return doc.execCommand.bind(doc, 'copy');
  } catch {
    // Browser access can be restricted even on desktop.
  }
  return;
}

export function supportsCardCopy(value: unknown): value is SelectableCanvas {
  return supported(() => {
    if (!supportsSelection(value)) return false;
    const {wrapperEl: host} = value;
    return (
      typeof host.focus === 'function' &&
      (!!browserCopy(value, host.ownerDocument) ||
        !!desktopCopy(host.ownerDocument))
    );
  });
}

export function canCopyCards(value: unknown): value is SelectableCanvas {
  return supportsCardCopy(value) && canUseCards(value);
}

/** Native macOS menus can fire after Chromium's user gesture has expired.
 * Use the same copy route as the built-in desktop selection menu. */
export function copyCards(c: unknown): boolean {
  const cards = new Set<Card>();
  if (!supportsCardCopy(c) || !canUseCards(c, cards)) return false;
  const host = c.wrapperEl;
  const doc = host.ownerDocument;
  host.focus({preventScroll: true});
  if (doc.activeElement !== host) return false;
  try {
    const copy = desktopCopy(doc);
    if (copy) {
      const expand = [...cards].some(card => !c.selection.has(card));
      if (!expand || typeof c.selectAll === 'function') {
        if (expand) c.selectAll?.(cards);
        copy();
        return true;
      }
    }
  } catch {
    // A restricted desktop bridge may exist but deny access. Use the same
    // native Canvas payload as a browser host, never a plain-text fallback.
  }

  // Scope the listener to this command so it cannot intercept later text.
  const copy = browserCopy(c, doc);
  if (!copy) return false;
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
    return copy() && copied;
  } finally {
    doc.removeEventListener('copy', write, true);
  }
}

function bounds(data: SelectionData) {
  const b = {minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity};
  for (const {x, y, width, height} of data.nodes) {
    if (
      ![x, y, width, height].every(Number.isFinite) ||
      x + width <= x ||
      y + height <= y
    )
      return;
    b.minX = Math.min(b.minX, x);
    b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x + width);
    b.maxY = Math.max(b.maxY, y + height);
  }
  return Object.values(b).every(Number.isFinite) ? b : undefined;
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
    if (
      Object.values(area).every(Number.isFinite) &&
      !c.getIntersectingNodes(area).length
    )
      return {x, y};
  }
  // A dense board may have no free adjacent spot. Find the end of this row.
  let right = box.maxX;
  for (const card of c.nodes.values()) {
    const other = card.getBBox();
    if (other.maxY >= box.minY && other.minY <= box.maxY)
      right = Math.max(right, other.maxX);
  }
  const x = right - box.minX + 40;
  if (!Number.isFinite(box.maxX + x) || box.minX + x <= right) return;
  return {x, y: 0};
}

/** Keep the expected IDs separate from the mutable object passed to Canvas.
 * Cards and edges must not reuse any original or previously allocated ID. */
function checkClone(
  c: CardCanvas,
  source: SelectionData,
  clone: SelectionData,
) {
  if (
    !Array.isArray(clone?.nodes) ||
    clone.nodes.length !== source.nodes.length ||
    !Array.isArray(clone.edges) ||
    clone.edges.length !== source.edges.length
  )
    return;
  const box = bounds(clone);
  if (!box) return;
  const used = new Set(source.edges.map(edge => edge.id));
  function reserve(id: string) {
    if (!validId(id) || used.has(id)) return false;
    used.add(id);
    return !c.nodes.has(id) && !c.edges?.has?.(id);
  }
  // Native cloneData rewrites IDs in place. Verify each original directed
  // connection, including parallel edges and loops, before mutating Canvas.
  const nodes = new Map<string, string>();
  for (const [i, {id}] of clone.nodes.entries()) {
    if (!reserve(id)) return;
    nodes.set(source.nodes[i].id, id);
  }
  const edges: EdgeData[] = [];
  for (const [i, {id, fromNode, toNode}] of clone.edges.entries()) {
    const original = source.edges[i];
    if (
      !reserve(id) ||
      nodes.get(original.fromNode) !== fromNode ||
      nodes.get(original.toNode) !== toNode
    )
      return;
    edges.push({id, fromNode, toNode});
  }
  return {nodes, edges, box};
}

function insertedEdges(c: CardCanvas, added: Set<Card>, expected: EdgeData[]) {
  if (!expected.length) return 0;
  // Older hosts may only expose the internal edges of a selection.
  const edges =
    typeof c.edges?.get === 'function'
      ? c.edges
      : new Map(c.getSelectionData(added).edges.map(edge => [edge.id, edge]));
  let count = 0;
  for (const {id, fromNode, toNode} of expected) {
    const edge = edges.get(id);
    if (!edge) continue;
    const data = 'getData' in edge ? edge.getData() : edge;
    if (data.id === id && data.fromNode === fromNode && data.toNode === toNode)
      count++;
  }
  return count;
}

export function duplicateCards(
  c: unknown,
): boolean | 'partial' | 'unconfirmed' {
  const cards = new Set<Card>();
  if (!supportsCardDuplicate(c) || !canUseCards(c, cards)) return false;
  const data = snapshot(c, cards);
  if (!data) return false;
  const box = bounds(data);
  if (!box) return false;
  // Native cloneData rewrites IDs and coordinates in place.
  const offset = placement(c, box);
  if (!offset) return false;
  const clone = c.cloneData(structuredClone(data), offset);
  const expected = checkClone(c, data, clone);
  if (!expected) return false;

  c.requestPushHistory.run();
  attempt('import copies', () => c.importData(clone, false));
  // A return value is not proof of insertion. Inspect only the new IDs,
  // even if importData threw, so an existing edit is never blindly retried.
  const added = new Set<Card>();
  const edges = attempt('verify copies', () => {
    for (const id of expected.nodes.values()) {
      const node = c.nodes.get(id);
      if (node && node.id !== id) throw new Error('Inconsistent card index');
      if (node) added.add(node);
    }
    return insertedEdges(c, added, expected.edges);
  });
  if (!added.size && edges === 0) return false;
  const saved = attempt('save copies', () => {
    c.requestSave();
    return true;
  });
  const recorded = attempt('record copies', () => {
    c.requestPushHistory.run();
    return true;
  });
  if (added.size)
    attempt('reveal copies', () => {
      c.selectAll(added);
      c.wrapperEl.focus({preventScroll: true});
      c.panIntoView?.(expected.box);
    });
  if (!saved || !recorded || edges === undefined) return 'unconfirmed';
  return added.size === expected.nodes.size && edges === expected.edges.length
    ? true
    : 'partial';
}
