import type {Vault} from 'obsidian';
import type {
  AllCanvasNodeData,
  CanvasData,
  CanvasFileData,
} from 'obsidian/canvas';
import {validNode} from './nested-extract';
import {sameData} from './json-data';
export {sameData} from './json-data';

export function isEntry(node: AllCanvasNodeData): node is CanvasFileData {
  return (
    node.type === 'file' &&
    node.canvasLodChild === true &&
    typeof node.file === 'string' &&
    /\.canvas$/i.test(node.file)
  );
}

export function childPath(parent: string, input: string) {
  const name = input
    .trim()
    .replace(/\.canvas$/i, '')
    .trim();
  if (
    !name ||
    /^[.]/.test(name) ||
    /[.]$|[\\/:*?"<>|#^[\]]/u.test(name) ||
    Array.from(name).some(ch => ch.charCodeAt(0) < 32)
  )
    return;
  return parent.slice(0, parent.lastIndexOf('/') + 1) + name + '.canvas';
}

export function parseCanvas(raw: string): CanvasData {
  const data = JSON.parse(raw.trim() || '{}') as CanvasData;
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    (data.nodes !== undefined && !Array.isArray(data.nodes)) ||
    (data.edges !== undefined && !Array.isArray(data.edges))
  ) {
    throw new Error('Unreadable canvas');
  }
  return data;
}

/** Filter a single source. Never follow another .canvas node. */
export function pinned(raw: string): AllCanvasNodeData[] {
  return (parseCanvas(raw).nodes ?? []).filter(node => {
    if (node?.canvasLodPreview !== true || typeof node.id !== 'string')
      return false;
    switch (node.type) {
      case 'file':
        return typeof node.file === 'string';
      case 'text':
        return typeof node.text === 'string';
      case 'link':
        return typeof node.url === 'string';
      case 'group':
        return (
          typeof node.label === 'string' || typeof node.background === 'string'
        );
      default:
        return false;
    }
  });
}

// Import may change stacking order. Index the detached plan once, then
// check both the live import and disk against it, including extensions.
// Return plan records in host order for the stricter rollback guard.
function indexRecords<T extends {id: string}>(records: T[]) {
  const index = new Map<string, T>();
  for (const item of records) index.set(item.id, item);
  return (actual: T[]) => {
    if (index.size !== records.length || actual.length !== records.length)
      return;
    const ordered: T[] = [];
    const seen = new Set<string>();
    for (const record of actual) {
      const item = index.get(record.id);
      if (!item || seen.has(record.id) || !sameData(item, record)) return;
      seen.add(record.id);
      ordered.push(item);
    }
    return ordered;
  };
}

function graphCheck(expected: CanvasData) {
  const {nodes, edges, ...extensions} = expected;
  const checkNodes = indexRecords(nodes ?? []);
  const checkEdges = indexRecords(edges ?? []);
  return (graph: CanvasData): CanvasData | undefined => {
    const {nodes, edges, ...extra} = graph;
    if (!sameData(extensions, extra)) return;
    const n = checkNodes(nodes ?? []);
    const e = n && checkEdges(edges ?? []);
    if (n && e) return {...extensions, nodes: n, edges: e};
    return;
  };
}

export function sameGraph(a: CanvasData, b: CanvasData) {
  return !!graphCheck(b)(a);
}

// Native fields can change while edits await autosave. Extensions, however,
// must survive the host's conversion from its loaded graph to live objects.
const nodeFields = new Set([
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
  'color',
  'file',
  'subpath',
  'text',
  'url',
  'label',
  'background',
  'backgroundStyle',
]);
const edgeFields = new Set([
  'id',
  'fromNode',
  'toNode',
  'fromSide',
  'toSide',
  'fromEnd',
  'toEnd',
  'label',
  'color',
]);

function checkExtensions(
  source: Record<string, unknown>,
  live: Record<string, unknown>,
  native: Set<string>,
) {
  for (const key of Object.keys(source)) {
    if (
      !native.has(key) &&
      source[key] !== live[key] &&
      !sameData(source[key], live[key])
    )
      throw new Error('Missing canvas extension');
  }
}

/** The view's text can match disk even when Canvas silently skipped records.
 * Validate the raw structure first, then check the loaded model against live
 * objects. The model already includes intentional edits waiting for autosave. */
export function checkParentSource(
  raw: string,
  viewText: string,
  before: CanvasData,
  loaded?: CanvasData,
) {
  const disk = parseCanvas(raw);
  if (raw !== viewText && !sameData(disk, before))
    throw new Error('External edit');
  const ids = new Set<string>();
  const reserve = (id: string) => {
    if (typeof id !== 'string' || !id.trim() || ids.has(id))
      throw new Error('Invalid canvas ID');
    ids.add(id);
  };
  for (const node of disk.nodes ?? []) {
    reserve(node.id);
    if (!validNode(node)) throw new Error('Unsupported source node');
  }
  for (const edge of disk.edges ?? []) {
    if (!ids.has(edge.fromNode) || !ids.has(edge.toNode))
      throw new Error('Dangling edge');
  }
  // Reserve edge IDs only once every endpoint has resolved to a node.
  for (const edge of disk.edges ?? []) reserve(edge.id);

  const model = Array.isArray(loaded?.nodes) ? loaded : disk;
  const nodes = new Map(before.nodes.map(n => [n.id, n]));
  const edges = new Map(before.edges.map(e => [e.id, e]));
  for (const node of model.nodes ?? []) {
    const current = nodes.get(node.id);
    if (!current || current.type !== node.type)
      throw new Error('Missing source node');
    checkExtensions(node, current, nodeFields);
  }
  for (const edge of model.edges ?? []) {
    const current = edges.get(edge.id);
    if (
      !current ||
      current.fromNode !== edge.fromNode ||
      current.toNode !== edge.toNode
    )
      throw new Error('Missing source edge');
    checkExtensions(edge, current, edgeFields);
  }
  checkExtensions(model, before, new Set(['nodes', 'edges']));
}

/** Use the returned check again after the parent save. A same-path file
 * created during synchronization is not the child we wrote. */
export async function createCheckedCanvas(
  vault: Pick<Vault, 'create' | 'read' | 'getAbstractFileByPath'>,
  path: string,
  data: string,
) {
  const child = await vault.create(path, data);
  const verify = async () => {
    if (
      (await vault.read(child)) !== data ||
      child.path !== path ||
      vault.getAbstractFileByPath(path) !== child
    )
      throw new Error('Child changed');
  };
  await verify();
  return verify;
}

export interface BoardEdit {
  current(): boolean;
  read(): CanvasData;
  begin?(): void;
  replace(data: CanvasData): void;
  save(restoring?: boolean): Promise<CanvasData>;
  verifyChild?(): Promise<void>;
  mayRestore?(written: CanvasData): Promise<boolean>;
  recover?(before: CanvasData): Promise<void>;
}

/** Two separate files cannot be committed atomically. The child must already
 * be durable. Roll back only our own write, never another view's later edit. */
export async function replaceParent(
  edit: BoardEdit,
  before: CanvasData,
  after: CanvasData,
) {
  if (!edit.current() || !sameData(edit.read(), before))
    throw new Error('Canvas changed');
  edit.begin?.();
  if (!edit.current() || !sameData(edit.read(), before))
    throw Error('Canvas changed during history flush');
  let written: CanvasData | undefined;
  try {
    edit.replace(structuredClone(after));
    const check = graphCheck(after);
    written = check(edit.read());
    if (!written) throw new Error('Incomplete import');
    if (!check(await edit.save())) throw new Error('Save did not match');
    await edit.verifyChild?.();
  } catch (error) {
    // A partial synchronous import cannot have interleaved with user input.
    // Once saving has started, check both the disk and the live board again.
    let restored = false;
    try {
      const unchanged =
        !written || !edit.mayRestore || (await edit.mayRestore(written));
      if (
        unchanged &&
        edit.current() &&
        (!written || sameData(edit.read(), written))
      ) {
        edit.replace(structuredClone(before));
        // A second incomplete import must never overwrite a good original.
        if (
          !sameGraph(edit.read(), before) ||
          !sameGraph(await edit.save(true), before)
        )
          throw new Error('Check original canvas');
        restored = true;
      }
    } finally {
      if (!restored) await edit.recover?.(before);
    }
    throw error;
  }
}
