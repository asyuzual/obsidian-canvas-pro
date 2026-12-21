import type {AllCanvasNodeData} from 'obsidian/canvas';

export const protocol = 'canvas-pro-card';
export const linkKey = 'canvasProId';
const ownerKey = 'canvasProNode';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export interface Address {
  path: string;
  node: string;
}

export function validAddress(value: unknown): value is Address {
  const a = value as Partial<Address> | null;
  return (
    typeof a?.node === 'string' && !!a.node.trim() && validCanvasPath(a.path)
  );
}
export function validCanvasPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    /\.canvas$/i.test(path) &&
    !path.split('/').some(part => !part || part === '.' || part === '..') &&
    !/[\\\0]/.test(path)
  );
}

export function validLinkId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

// Copies inherit extension fields but get a new native node ID. A copied
// marker is inert, even on hosts that bypass cloneData when pasting.
export function identity(data: AllCanvasNodeData) {
  const id: unknown = data[linkKey];
  return validLinkId(id) && data[ownerKey] === data.id ? id : undefined;
}

// Native undo restores the old source without removing the destination.
// Only the current owner may redirect an existing link on the next move.
export function ownsAddress(
  prior: Address | undefined,
  path: string,
  node: string,
) {
  return !prior || (prior.path === path && prior.node === node);
}

export function assignIdentity(data: AllCanvasNodeData, id: string) {
  if (!validLinkId(id)) throw Error('Invalid link ID');
  return {...data, [linkKey]: id, [ownerKey]: data.id};
}

export function clearCopiedLinks(data: {nodes?: AllCanvasNodeData[]}) {
  if (!Array.isArray(data?.nodes)) return;
  for (const item of data.nodes) {
    if (!item || !validLinkId(item[linkKey]) || item[ownerKey] === item.id)
      continue;
    delete item[linkKey];
    delete item[ownerKey];
  }
}

export function cardLink(vault: string, path: string, data: AllCanvasNodeData) {
  const id = identity(data);
  if (!id) throw Error('Unlinked card');
  const label =
    (data.type === 'text'
      ? data.text
      : data.type === 'group'
        ? data.label
        : data.type === 'file'
          ? data.file.split('/').pop()
          : data.url) || '';
  const short = label
    .slice(0, 180)
    .trim()
    .split(/\r?\n/, 1)[0]
    .replace(/^#{1,6}\s+/, '');
  const title =
    Array.from(short || path.split('/').pop()!.slice(0, -7))
      .slice(0, 64)
      .join('')
      .replace(/[[\]\\*_~`|<>]/g, '\\$&')
      .replace(/^!/, '\\!') || 'Card';
  const params = new URLSearchParams({vault, id, path, node: data.id});
  return (
    '[' +
    title +
    '](obsidian://' +
    protocol +
    '?' +
    params.toString().replace(/\+/g, '%20') +
    ')'
  );
}

const embedPrefix = '#^cp-';

export function embedId(subpath: string | undefined) {
  if (!subpath?.startsWith(embedPrefix)) return;
  const value = subpath.slice(embedPrefix.length);
  return validLinkId(value) ? value : undefined;
}

export function cardEmbed(path: string, id: string) {
  if (!validLinkId(id) || !/\.canvas$/i.test(path) || /[#|[\]\r\n]/.test(path))
    throw Error('Invalid card embed');
  return '![[' + path + embedPrefix + id + ']]';
}
