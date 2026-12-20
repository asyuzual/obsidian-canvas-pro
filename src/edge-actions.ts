import type {CanvasEdgeData, NodeSide} from 'obsidian/canvas';
import {attempt} from './lifecycle';
import {sameData} from './json-data';

interface End {
  node: {id: string};
  side: NodeSide;
  end: 'arrow' | 'none';
}

interface Edge {
  id: string;
  labelElement?: {isEditing?: boolean};
  from: End;
  to: End;
  getData(): CanvasEdgeData;
  setData(data: CanvasEdgeData): void;
  update(from: End, to: End): void;
}

interface Board {
  readonly: boolean;
  wrapperEl: HTMLElement;
  selection: ReadonlySet<Edge>;
  edges: ReadonlyMap<string, Edge>;
  nodes: ReadonlyMap<string, End['node']>;
  requestPushHistory: {run(): void};
  requestSave(): void;
  markDirty?(edge: Edge): void;
  applyHistory?: (this: Board, data: unknown) => unknown;
  edgeFrom?: EdgeIndex;
  edgeTo?: EdgeIndex;
}

export function reversibleEdge(value: unknown) {
  const c = value as Board;
  if (
    c?.readonly !== false ||
    c.selection?.size !== 1 ||
    !c.wrapperEl?.isConnected ||
    c.wrapperEl.classList.contains('canvas-lod-inking') ||
    typeof c.requestSave !== 'function' ||
    typeof c.requestPushHistory?.run !== 'function'
  )
    return;
  const [edge] = c.selection;
  if (
    !edge ||
    c.edges?.get(edge.id) !== edge ||
    edge.labelElement?.isEditing ||
    typeof edge.update !== 'function' ||
    typeof edge.getData !== 'function' ||
    typeof edge.setData !== 'function'
  )
    return;
  const {from, to} = edge;
  if (
    !from?.node ||
    !to?.node ||
    c.nodes?.get(from.node.id) !== from.node ||
    c.nodes.get(to.node.id) !== to.node
  )
    return;
  if (
    (from.end === 'none' && to.end === 'arrow') ||
    (from.end === 'arrow' && to.end === 'none')
  )
    return edge;
  return;
}

// The native direction picker treats *any* arrow at the start as
// bidirectional. Keep the single arrow at the end and reverse the route.
// An imported arrow already pointing backwards just needs normalization.
export function reverseArrow(value: unknown, edge: Edge) {
  const c = value as Board;
  if (!edge || reversibleEdge(c) !== edge) return false;
  c.requestPushHistory.run();
  if (reversibleEdge(c) !== edge) return false;
  // Keep the original endpoints and metadata independent of host setters
  // that may mutate their arguments or the objects returned by getData().
  const from = {...edge.from};
  const to = {...edge.to};
  const before = structuredClone(edge.getData());
  const swap = from.end === 'none';
  const start = swap ? to : from;
  const finish = swap ? from : to;
  const next: CanvasEdgeData = {
    ...before,
    fromNode: start.node.id,
    fromSide: start.side,
    toNode: finish.node.id,
    toSide: finish.side,
    fromEnd: 'none',
    toEnd: 'arrow',
  };
  if (swap) {
    // A nested path belongs to the physical endpoint, even after reversal.
    delete next.canvasLodFromNodes;
    delete next.canvasLodToNodes;
    const fromPath: unknown = before.canvasLodFromNodes;
    const toPath: unknown = before.canvasLodToNodes;
    if (fromPath !== undefined) next.canvasLodToNodes = fromPath;
    if (toPath !== undefined) next.canvasLodFromNodes = toPath;
  }
  try {
    // update maintains the native edge indexes. setData alone does not.
    edge.update({...start, end: 'none'}, {...finish, end: 'arrow'});
    edge.setData(structuredClone(next));
    const saved = edge.getData();
    if (!sameData({fromEnd: 'none', toEnd: 'arrow', ...saved}, next))
      throw new Error('Incomplete edge update');
    c.markDirty?.(edge);
    c.requestSave();
  } catch (error) {
    attempt('restore connection', () => edge.update(from, to));
    attempt('restore edge data', () => edge.setData(before));
    throw error;
  }
  c.requestPushHistory.run();
  // The native direction popup can leave keyboard focus on the document.
  attempt('focus canvas', () => c.wrapperEl.focus({preventScroll: true}));
  return true;
}

interface EdgeIndex {
  add(node: End['node'], edge: Edge): void;
  delete(node: End['node'], edge: Edge): void;
}

// Canvas 1.15 restores existing edges via setData, which can move their
// endpoints without updating the two incident-edge indexes. Watch only
// reversed IDs on undo/redo. Recreated edges are indexed by Canvas itself.
export function trackArrowHistory(value: unknown) {
  const c = value as Board;
  const ids = new Set<string>();
  let dispose: (() => void) | undefined;
  function install() {
    const {applyHistory, edgeFrom, edgeTo} = c;
    if (
      typeof applyHistory !== 'function' ||
      typeof edgeFrom?.add !== 'function' ||
      typeof edgeFrom.delete !== 'function' ||
      typeof edgeTo?.add !== 'function' ||
      typeof edgeTo.delete !== 'function'
    )
      return;
    const prior = Object.getOwnPropertyDescriptor(c, 'applyHistory');
    if (prior ? !prior.configurable : !Object.isExtensible(c)) return;
    const wrapped = function (this: Board, ...args: [unknown]) {
      const old = new Map<Edge, End['node'][]>();
      attempt('read edge indexes', () => {
        for (const id of ids) {
          const edge = c.edges.get(id);
          if (edge) old.set(edge, [edge.from.node, edge.to.node]);
        }
      });
      const result = applyHistory.apply(this, args);
      for (const [edge, [from, to]] of old) {
        attempt('restore edge indexes', () => {
          if (c.edges.get(edge.id) !== edge) return;
          if (from !== edge.from.node) {
            edgeFrom.delete(from, edge);
            edgeFrom.add(edge.from.node, edge);
          }
          if (to !== edge.to.node) {
            edgeTo.delete(to, edge);
            edgeTo.add(edge.to.node, edge);
          }
        });
      }
      return result;
    };
    Object.defineProperty(c, 'applyHistory', {
      configurable: true,
      writable: true,
      value: wrapped,
    });
    dispose = () => {
      if (Object.getOwnPropertyDescriptor(c, 'applyHistory')?.value !== wrapped)
        return;
      if (prior) Object.defineProperty(c, 'applyHistory', prior);
      else Reflect.deleteProperty(c, 'applyHistory');
    };
  }
  return {
    remember(edge: Edge) {
      if (!dispose) attempt('arrow history', install);
      if (dispose) ids.add(edge.id);
    },
    destroy() {
      ids.clear();
      dispose?.();
    },
  };
}
