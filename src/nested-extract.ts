import type {CanvasData, CanvasFileData} from 'obsidian/canvas';

function identifier(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function canvasPath(value: unknown): value is string {
  return identifier(value) && /\.canvas$/i.test(value);
}

export function validNode(node: CanvasData['nodes'][number]) {
  const {x, y, width, height} = node;
  if (
    ![x, y, width, height, x + width, y + height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  )
    return false;
  switch (node.type) {
    case 'text':
      return typeof node.text === 'string';
    case 'file':
      return identifier(node.file);
    case 'link':
      return typeof node.url === 'string';
    case 'group':
      return true;
    default:
      return false;
  }
}

/** Both endpoints can move, even on separate extractions. Record the path
 * down through the replaced nodes, nearest child first, on each side. */
function redirect(
  edge: CanvasData['edges'][number],
  from: boolean,
  entryId: string,
) {
  const field = from ? 'canvasLodFromNodes' : 'canvasLodToNodes';
  const end = from ? 'fromNode' : 'toNode';
  const previous: unknown = edge[field];
  const path = [edge[end]];
  if (previous !== undefined) {
    if (!Array.isArray(previous)) throw new Error('Invalid endpoint history');
    for (const id of previous) {
      if (!identifier(id)) throw new Error('Invalid endpoint ID');
      path.push(id);
    }
  }
  edge[field] = path;
  edge[end] = entryId;
}

/** The name dialog only needs counts. Build and validate both graphs once
 * after confirmation, when the final path and stacking order are known. */
export function extractionCounts(
  source: CanvasData,
  selected: ReadonlySet<string>,
) {
  let internal = 0;
  let crossing = 0;
  for (const edge of source.edges) {
    const from = selected.has(edge.fromNode);
    const to = selected.has(edge.toNode);
    if (from && to) internal++;
    else if (from !== to) crossing++;
  }
  return {nodes: selected.size, internal, crossing};
}

/** Work on a detached snapshot. Native import may mutate its argument, and
 * the caller still needs the exact original for conflict checks and undo. */
export function extractPlan(
  source: CanvasData,
  selected: ReadonlySet<string>,
  entry: CanvasFileData,
  sourcePath: string,
  existing = false,
  recallSource = sourcePath,
): {parent: CanvasData; child: CanvasData; crossing: number} {
  if (
    !Array.isArray(source.nodes) ||
    !Array.isArray(source.edges) ||
    !selected.size ||
    !canvasPath(sourcePath) ||
    entry.type !== 'file' ||
    entry.canvasLodChild !== true ||
    !validNode(entry) ||
    !canvasPath(entry.file) ||
    entry.file === sourcePath
  )
    throw new Error('Invalid extraction');

  const used = new Set<string>();
  function reserve(id: string) {
    if (!identifier(id) || used.has(id)) throw new Error('Invalid canvas ID');
    used.add(id);
  }
  if (!existing) reserve(entry.id);
  else if (
    selected.has(entry.id) ||
    !source.nodes.some(
      n =>
        n.id === entry.id &&
        n.type === 'file' &&
        n.file === entry.file &&
        n.canvasLodChild === true,
    )
  )
    throw Error('Child entrance changed');
  const {nodes, edges, ...metadata} = structuredClone(source);
  const portal = structuredClone(entry);
  const child: CanvasData = {nodes: [], edges: []};
  const parent: CanvasData = {...metadata, nodes: [], edges: []};
  const nodeIds = new Set<string>();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    reserve(node.id);
    nodeIds.add(node.id);
    if (!validNode(node)) throw new Error('Invalid canvas node');
    if (!selected.has(node.id)) {
      parent.nodes.push(node);
      continue;
    }
    if (!existing && !child.nodes.length) parent.nodes.push(portal);
    child.nodes.push(node);
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
    if (node.type === 'text') {
      // Keep the original FSRS identity across successive extractions.
      if (node.canvasLodRecallSource === undefined)
        node.canvasLodRecallSource = recallSource;
      else if (!canvasPath(node.canvasLodRecallSource))
        throw new Error('Invalid recall source');
    }
  }
  if (child.nodes.length !== selected.size)
    throw new Error('Selection has changed');
  portal.x = Math.round((minX + maxX - portal.width) / 2);
  portal.y = Math.round((minY + maxY - portal.height) / 2);
  if (!validNode(portal)) throw new Error('Invalid extraction position');

  let crossing = 0;
  for (const edge of edges) {
    reserve(edge.id);
    if (!nodeIds.has(edge.fromNode) || !nodeIds.has(edge.toNode))
      throw new Error('Dangling edge');
    const from = selected.has(edge.fromNode);
    const to = selected.has(edge.toNode);
    if (from !== to) {
      // The other endpoint may have crossed this same portal on an
      // earlier drop. Peel off exactly one hop, retaining deeper paths.
      const other = from ? 'toNode' : 'fromNode';
      const key = from ? 'canvasLodToNodes' : 'canvasLodFromNodes';
      const route: unknown = edge[key];
      if (existing && edge[other] === portal.id && route !== undefined) {
        if (!Array.isArray(route) || !route.length || !route.every(identifier))
          throw Error('Invalid return route');
        edge[other] = route[0];
        if (route.length > 1) edge[key] = route.slice(1);
        else delete edge[key];
        child.edges.push(edge);
        continue;
      }
      redirect(edge, from, portal.id);
      crossing++;
    }
    (from && to ? child : parent).edges.push(edge);
  }
  return {parent, child, crossing};
}
