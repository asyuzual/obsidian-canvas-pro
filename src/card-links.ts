import {Notice, type App, type Plugin, type View} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import {label} from './language';
import {attempt} from './lifecycle';
import {canvasFile} from './nested-history';
import type {NestedNavigation} from './nested-navigation';
import type {NativeCard, NestedBoard} from './nested-board';
import {
  type Address,
  assignIdentity,
  cardLink,
  cardEmbed,
  clearCopiedLinks,
  identity,
  ownsAddress,
  protocol,
  validAddress,
  validLinkId,
} from './card-link-data';

const cacheKey = 'canvas-lod:card-links:1';
const indexes = new WeakMap<App, Map<string, Address>>();

function index(app: App) {
  let map = indexes.get(app);
  if (!map) {
    map = new Map();
    const raw: unknown = attempt(
      'card link cache',
      () => app.loadLocalStorage(cacheKey) as unknown,
    );
    if (Array.isArray(raw))
      for (const row of raw as unknown[]) {
        if (Array.isArray(row) && validLinkId(row[0]) && validAddress(row[1]))
          map.set(row[0], row[1]);
      }
    indexes.set(app, map);
  }
  return map;
}

// Notify mounted embeds only after the address book has been updated.
const listeners = new WeakMap<App, () => void>();

export function observeAddresses(plugin: Plugin, refresh: () => void) {
  listeners.set(plugin.app, refresh);
  plugin.register(() => {
    if (listeners.get(plugin.app) === refresh) listeners.delete(plugin.app);
  });
}

export function cardAddress(app: App, id: string) {
  return index(app).get(id);
}

function persist(app: App) {
  attempt('refresh card addresses', () => listeners.get(app)?.());
  if (
    !attempt('save card addresses', () => {
      app.saveLocalStorage(cacheKey, [...index(app)]);
      return true;
    })
  )
    new Notice(
      label(
        '卡片地址暂时只在本次会话有效。',
        'Card locations could only be cached for this session.',
      ),
    );
}

// Called only after the destination and the parent have both been verified.
export function rehome(
  app: App,
  path: string,
  nodes: AllCanvasNodeData[],
  source = path,
) {
  let changed = false;
  for (const data of nodes) {
    const id = identity(data);
    if (!id) continue;
    const map = index(app);
    const prior = map.get(id);
    if (!ownsAddress(prior, source, data.id)) continue;
    if (prior?.path === path && prior.node === data.id) continue;
    map.set(id, {path, node: data.id});
    changed = true;
  }
  if (changed) persist(app);
}

type Clone = (
  data: unknown,
  ...args: unknown[]
) => {nodes?: AllCanvasNodeData[]};
export function installCloneGuard(value: unknown) {
  const board = value as {cloneData?: Clone};
  const clone = board?.cloneData;
  if (typeof clone !== 'function') return null;
  const prior = Object.getOwnPropertyDescriptor(board, 'cloneData');
  if (prior && !prior.configurable) return null;
  function wrap(this: unknown, ...args: Parameters<Clone>) {
    const result = clone!.apply(this, args);
    attempt('copied link identity', () => clearCopiedLinks(result));
    return result;
  }
  Object.defineProperty(board, 'cloneData', {
    configurable: true,
    writable: true,
    value: wrap,
  });
  return () => {
    if (board.cloneData !== wrap) return;
    if (prior) Object.defineProperty(board, 'cloneData', prior);
    else Reflect.deleteProperty(board, 'cloneData');
  };
}

function selected(board: NestedBoard) {
  if (
    board?.selection?.size !== 1 ||
    !board.view?.file ||
    !board.wrapperEl?.isConnected
  )
    return;
  const [card] = board.selection;
  if (!card || card.isEditing || board.nodes?.get(card.id) !== card) return;
  return card;
}

export function canLink(value: unknown) {
  const board = value as NestedBoard;
  const card = selected(board);
  return (
    !!card &&
    (!!identity(card.getData()) ||
      (!board.readonly &&
        typeof card.setData === 'function' &&
        typeof board.requestSave === 'function' &&
        typeof board.requestPushHistory?.run === 'function'))
  );
}

export function canEmbed(value: unknown) {
  const board = value as NestedBoard;
  const data = selected(board)?.getData();
  return !!data && data.type !== 'group' && canLink(value);
}

export async function copyLink(app: App, value: unknown, embed = false) {
  const board = value as NestedBoard;
  try {
    const card = selected(board);
    const file = board.view.file;
    if (!card || !file || !canLink(board)) throw Error('Stale selection');
    if (embed && (!canEmbed(board) || /[#|[\]\r\n]/.test(file.path))) {
      new Notice(
        label(
          '请选择单张卡片，并检查画布路径中的特殊字符。',
          'Select one card and check the canvas path for special characters.',
        ),
      );
      return false;
    }
    let data = card.getData();
    const id = identity(data);
    // A restored copy left by a native undo may share both IDs with
    // the moved card. Never redirect already issued links to that copy.
    if (!id || !ownsAddress(index(app).get(id), file.path, data.id)) {
      if (board.readonly) throw Error('Locked');
      board.requestPushHistory.run();
      if (
        board.view.file !== file ||
        board.readonly ||
        selected(board) !== card
      )
        throw Error('Changed');
      const fresh = crypto.randomUUID();
      card.setData(assignIdentity(card.getData(), fresh));
      data = card.getData();
      if (identity(data) !== fresh) throw Error('Missing ID');
      board.requestSave();
      board.requestPushHistory.run();
      await board.view.save();
      if (
        board.view.file !== file ||
        board.nodes.get(card.id) !== card ||
        identity(card.getData()) !== fresh
      )
        throw Error('Stale link');
    }
    rehome(app, file.path, [data]);
    const text = embed
      ? cardEmbed(file.path, identity(data)!)
      : cardLink(app.vault.getName(), file.path, data);
    await board.wrapperEl.ownerDocument.defaultView!.navigator.clipboard.writeText(
      text,
    );
    new Notice(
      embed
        ? label('已复制卡片嵌入链接', 'Card embed copied')
        : label('已复制卡片链接', 'Card link copied'),
    );
    return true;
  } catch {
    new Notice(
      label(
        '未能复制链接，请检查选区、画布锁定状态和剪贴板。',
        'Could not copy the link. Check selection, canvas lock and clipboard.',
      ),
    );
    return false;
  }
}

function focusCard(view: View, node: string, id: string) {
  const board = (
    view as View & {
      canvas?: NestedBoard & {
        zoom?: number;
        setViewport?(x: number, y: number, z: number): void;
        requestFrame?(): void;
        panIntoView?(box: ReturnType<NativeCard['getBBox']>): void;
      };
    }
  ).canvas;
  const card = board?.nodes?.get(node);
  if (!board || !card || identity(card.getData()) !== id) return false;
  const {minX, minY, maxX, maxY} = card.getBBox();
  const w = board.wrapperEl;
  const zoom = Math.log2(
    Math.min(
      1,
      Math.max(1, w.clientWidth - 100) / (maxX - minX),
      Math.max(1, w.clientHeight - 120) / (maxY - minY),
    ),
  );
  if (board.setViewport && Number.isFinite(zoom)) {
    board.setViewport((minX + maxX) / 2, (minY + maxY) / 2, zoom);
    board.requestFrame?.();
  } else board.panIntoView?.(card.getBBox());
  board.selectOnly?.(card);
  return true;
}

export function registerLinks(plugin: Plugin, nav: NestedNavigation) {
  const {app} = plugin;
  const {workspace, vault} = app;
  let sequence = 0;
  plugin.register(() => {
    sequence++;
  });
  plugin.registerEvent(
    vault.on('rename', (file, oldPath) => {
      if (!oldPath.toLowerCase().endsWith('.canvas') && 'extension' in file)
        return;
      let changed = false;
      for (const entry of index(app).values()) {
        if (entry.path === oldPath || entry.path.startsWith(oldPath + '/')) {
          entry.path = file.path + entry.path.slice(oldPath.length);
          changed = true;
        }
      }
      if (changed) persist(app);
    }),
  );

  async function jump(params: Record<string, string>, newTab = false) {
    const {id} = params;
    if (params.vault !== vault.getName() || !validLinkId(id)) return;
    const target = index(app).get(id) ?? {
      path: params.path,
      node: params.node,
    };
    if (!validAddress(target)) return;
    const file = vault.getFileByPath(target.path);
    if (!file || file.extension.toLowerCase() !== 'canvas')
      throw Error('Missing canvas');
    const ticket = ++sequence;
    const leaf = workspace.getLeaf(newTab ? 'tab' : false);
    const from = leaf.view;
    if (canvasFile(from) !== file) {
      if (canvasFile(from)) await nav.open(from, file);
      else await leaf.openFile(file, {active: true});
    }
    // Canvas can attach nodes a few frames after openFile resolves.
    for (let i = 0; i < 35; i++) {
      if (ticket !== sequence || canvasFile(leaf.view) !== file) return;
      if (focusCard(leaf.view, target.node, id)) return;
      await new Promise<void>(done => window.setTimeout(done, 32));
    }
    throw Error('Missing card');
  }
  function open(params: Record<string, string>, newTab = false) {
    void jump(params, newTab).catch(
      () =>
        new Notice(
          label(
            '找不到目标卡片，请检查画布或卡片是否已删除。',
            'Card unavailable. Check whether the canvas or card was deleted.',
          ),
        ),
    );
  }
  plugin.registerObsidianProtocolHandler(protocol, params => open(params));
  // Keep rendered links inside the same window. Editor links and links
  // launched outside the app still work through the protocol handler.
  const docs = new WeakSet<Document>();
  function listen(doc: Document) {
    if (docs.has(doc)) return;
    docs.add(doc);
    plugin.registerDomEvent(
      doc,
      'click',
      e => {
        if (e.defaultPrevented || e.button !== 0) return;
        const anchor = (
          e.target as Element | null
        )?.closest?.<HTMLAnchorElement>(
          'a[href^="obsidian://canvas-pro-card?"]',
        );
        if (!anchor) return;
        const params = Object.fromEntries(new URL(anchor.href).searchParams);
        if (params.vault !== vault.getName() || !validLinkId(params.id)) return;
        e.preventDefault();
        e.stopPropagation();
        open(params, e.metaKey || e.ctrlKey);
      },
      true,
    );
  }
  listen(activeDocument);
  workspace.iterateAllLeaves(leaf =>
    listen(leaf.view.containerEl.ownerDocument),
  );
  plugin.registerEvent(
    workspace.on('window-open', (_, win) => listen(win.document)),
  );
  return open;
}
