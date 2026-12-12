import {attempt} from './lifecycle';

type Box = {minX: number; minY: number; maxX: number; maxY: number};
interface Card {
  getBBox(): Box;
  getData(): {type: string};
}
interface Board {
  readonly: boolean;
  wrapperEl: HTMLElement;
  nodes: ReadonlyMap<string, Card>;
  edges: ReadonlyMap<string, unknown>;
  getIntersectingNodes(box: Box): Card[];
  importData(data: {nodes: object[]; edges: object[]}, replace: false): void;
  requestPushHistory: {run(): void};
  requestSave(): void;
  selectOnly(card: Card): void;
  panIntoView?(box: Box): void;
}

const WIDTH = 300;
const GAP = 40;

function placement(board: Board, source: Box, height: number) {
  const {minX, minY, maxX, maxY} = source;
  const area = (x: number, y: number) => ({
    minX: x,
    minY: y,
    maxX: x + WIDTH,
    maxY: y + height,
  });
  for (const [x, y, fromSide, toSide] of [
    [maxX + GAP, minY, 'right', 'left'],
    [minX - WIDTH - GAP, minY, 'left', 'right'],
    [minX, maxY + GAP, 'bottom', 'top'],
    [minX, minY - height - GAP, 'top', 'bottom'],
  ] as const) {
    const box = area(Math.round(x), Math.round(y));
    if (!board.getIntersectingNodes(box).length) return {box, fromSide, toSide};
  }
  // A dense group may occupy all four slots. Clear the entire row.
  let right = maxX;
  const y = Math.round(minY);
  for (const card of board.nodes.values()) {
    const box = card.getBBox();
    if (box.maxY >= y && box.minY <= y + height)
      right = Math.max(right, box.maxX);
  }
  return {
    box: area(Math.round(right + GAP), y),
    fromSide: 'right',
    toSide: 'left',
  };
}

/** Insert the quotation and its two-way connection in one undo step. */
export function addExcerpt(
  canvas: unknown,
  sourceId: string,
  text: string,
): boolean {
  const board = canvas as Board;
  if (
    !text.trim() ||
    board?.readonly !== false ||
    !board.wrapperEl?.isConnected ||
    board.wrapperEl.classList.contains('canvas-lod-inking') ||
    typeof board.nodes?.get !== 'function' ||
    typeof board.edges?.has !== 'function' ||
    typeof board.getIntersectingNodes !== 'function' ||
    typeof board.importData !== 'function' ||
    typeof board.requestSave !== 'function' ||
    typeof board.requestPushHistory?.run !== 'function'
  )
    return false;
  const source = board.nodes.get(sourceId);
  if (!source || !['text', 'file'].includes(source.getData().type))
    return false;
  const bounds = source.getBBox();
  if (
    ![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(
      Number.isFinite,
    ) ||
    bounds.maxX <= bounds.minX ||
    bounds.maxY <= bounds.minY
  )
    return false;
  const lines = text.split(/\r\n?|\n/u);
  const rows = lines.reduce(
    (count, line) => count + Math.max(1, Math.ceil(line.length / 18)),
    0,
  );
  const height = Math.min(360, Math.max(120, 56 + rows * 26));
  const {box, fromSide, toSide} = placement(board, bounds, height);
  if (!Object.values(box).every(Number.isSafeInteger)) return false;
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const edgeId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  if (
    id === edgeId ||
    [id, edgeId].some(key => board.nodes.has(key) || board.edges.has(key))
  )
    return false;
  const node = {
    id,
    type: 'text',
    x: box.minX,
    y: box.minY,
    width: WIDTH,
    height,
    text: lines.map(line => '> ' + line).join('\n'),
  };
  const edge = {
    id: edgeId,
    fromNode: sourceId,
    toNode: id,
    fromSide,
    toSide,
    fromEnd: 'arrow',
    toEnd: 'arrow',
  };

  board.requestPushHistory.run();
  attempt('insert excerpt', () =>
    board.importData({nodes: [node], edges: [edge]}, false),
  );
  // Some Canvas versions can throw after inserting. Never retry the import.
  const card = board.nodes.get(id);
  const connected = board.edges.has(edgeId);
  if (!card && !connected) return false;
  board.requestSave();
  board.requestPushHistory.run();
  if (!card || !connected) return false;
  attempt('show excerpt', () => {
    board.selectOnly(card);
    board.wrapperEl.focus({preventScroll: true});
    board.panIntoView?.(box);
  });
  return true;
}
