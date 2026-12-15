import type {
  AllCanvasNodeData,
  CanvasData,
  CanvasFileData,
} from 'obsidian/canvas';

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

/** Filter a single source. Never follow another .canvas node. */
export function pinned(raw: string): AllCanvasNodeData[] {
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
  return (data.nodes ?? []).filter(node => {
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

// Compare JSON values, allowing the host to reorder fields or omit undefined.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const fields = item as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(fields)
          .sort()
          .map(k => [k, fields[k]]),
      );
    }
    return item;
  });
}

export function sameData(a: unknown, b: unknown) {
  return canonical(a) === canonical(b);
}

// Native import can change stacking order. Verify every node, edge and extension.
export function sameGraph(a: CanvasData, b: CanvasData) {
  const byId = (x: {id: string}, y: {id: string}) =>
    x.id < y.id ? -1 : x.id === y.id ? 0 : 1;
  const ordered = (d: CanvasData) => ({
    ...d,
    nodes: [...(d.nodes ?? [])].sort(byId),
    edges: [...(d.edges ?? [])].sort(byId),
  });
  return sameData(ordered(a), ordered(b));
}

export interface BoardEdit {
  current(): boolean;
  read(): CanvasData;
  begin?(): void;
  replace(data: CanvasData): void;
  save(): Promise<CanvasData>;
  mayRestore?(written: CanvasData): Promise<boolean>;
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
  let written: CanvasData | undefined;
  try {
    edit.replace(structuredClone(after));
    if (!sameGraph(edit.read(), after)) throw new Error('Incomplete import');
    written = structuredClone(edit.read());
    if (!sameGraph(await edit.save(), written))
      throw new Error('Save did not match');
  } catch (error) {
    // A partial synchronous import cannot have interleaved with user input.
    // Once saving has started, check both the disk and the live board again.
    if (written && edit.mayRestore && !(await edit.mayRestore(written)))
      throw error;
    if (edit.current() && (!written || sameData(edit.read(), written))) {
      edit.replace(structuredClone(before));
      if (!sameGraph(await edit.save(), before))
        throw new Error('Check original canvas');
    }
    throw error;
  }
}
