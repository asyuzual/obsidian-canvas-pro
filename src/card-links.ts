import {
  Notice,
  type App,
  type Plugin,
  type TFile,
  type WorkspaceLeaf,
  type View,
} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import {label} from './language';
import {attempt} from './lifecycle';
import {canvasFile} from './nested-history';
import type {NestedNavigation} from './nested-navigation';
import type {NativeCard, NestedBoard} from './nested-board';
import {
  assignIdentity,
  cardLink,
  cardEmbed,
  clearCopiedLinks,
  identity,
  ownsAddress,
  protocol,
  validCanvasPath,
  validLinkId,
} from './card-link-data';

import {
  Addresses,
  AmbiguousCard,
  Navigations,
  bindHistory,
  findAddress,
  Pending,
} from './card-addresses';
import {SavedCardIndexes} from './card-embed-cache';

class Directory {
  readonly addresses: Addresses;
  readonly saved: SavedCardIndexes<TFile>;
  readonly pending = new Pending<NativeCard, AllCanvasNodeData>();
  constructor(private app: App) {
    this.addresses = new Addresses(
      app,
      () =>
        new Notice(
          label(
            '卡片地址暂时只在本次会话有效。',
            'Card locations could only be cached for this session.',
          ),
        ),
    );
    this.saved = new SavedCardIndexes(file => app.vault.cachedRead(file));
  }
  async lookup(path: string) {
    const file = this.app.vault.getFileByPath(path);
    if (!file || file.extension.toLowerCase() !== 'canvas') return;
    return this.saved.get(file);
  }
  async resolve(id: string, path: string) {
    const cached = this.addresses.get(id);
    const paths = cached && cached.path !== path ? [cached.path, path] : [path];
    const match = await findAddress(id, paths, p => this.lookup(p));
    if (!match) throw Error('Card not found');
    if (this.addresses.get(id) !== cached) {
      const current = this.addresses.get(id);
      if (current?.path !== match.path || current.node !== match.node)
        throw Error('Address changed');
    }
    this.addresses.set(id, match);
    return match;
  }
}

const directories = new WeakMap<App, Directory>();
export function directory(app: App) {
  let state = directories.get(app);
  if (!state) directories.set(app, (state = new Directory(app)));
  return state;
}

// Called only after the destination and the parent have both been verified.
export function rehome(
  app: App,
  path: string,
  nodes: AllCanvasNodeData[],
  source = path,
) {
  for (const data of nodes) {
    const id = identity(data);
    if (!id) continue;
    const map = directory(app).addresses;
    const prior = map.get(id);
    if (!ownsAddress(prior, source, data.id)) continue;
    if (prior?.path === path && prior.node === data.id) continue;
    map.set(id, {path, node: data.id});
  }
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

async function ensureIdentity(
  app: App,
  board: NestedBoard,
  card: NativeCard,
  file: TFile,
) {
  const state = directory(app);
  const path = file.path;
  const current = () =>
    board.view.file === file && file.path === path && selected(board) === card;
  if (!current()) throw Error('Changed');
  const old = identity(card.getData());
  const prior = old && state.addresses.get(old);
  let id = old;
  // A rename missed while disabled leaves a stale cache. Only split the
  // identity if the previous owner still exists (undo or a copied file).
  if (old && prior && !ownsAddress(prior, path, card.id)) {
    const other = await state.lookup(prior.path);
    if (other?.ambiguous?.(old)) throw Error('Ambiguous ownership');
    if (other?.(old)) id = undefined;
  }
  if (!current() || identity(card.getData()) !== old)
    throw Error('Stale source');
  if (id) {
    const disk = await state.lookup(path);
    if (!current() || identity(card.getData()) !== id) throw Error('Changed');
    if (disk?.ambiguous?.(id)) throw Error('Duplicate UUID');
    if (disk?.(id, card.id)) {
      state.addresses.set(id, {path, node: card.id});
      return card.getData();
    }
  }
  if (board.readonly) throw Error('Locked');
  board.requestPushHistory.run();
  if (!current() || board.readonly || identity(card.getData()) !== old)
    throw Error('Changed');
  if (!id) {
    id = crypto.randomUUID();
    card.setData(assignIdentity(card.getData(), id));
  }
  if (identity(card.getData()) !== id) throw Error('Missing ID');
  // Identity is metadata, not a separate undo step. The same branch also
  // retries a failed write when only the live node has the UUID.
  board.requestSave(false);
  await board.view.save();
  state.saved.invalidate(path);
  const disk = await state.saved.get(file, () => app.vault.read(file));
  if (
    !disk(id, card.id) ||
    board.view.file !== file ||
    file.path !== path ||
    board.nodes.get(card.id) !== card ||
    identity(card.getData()) !== id
  )
    throw Error('Unconfirmed link');
  bindHistory(board.history, card.getData(), old);
  state.addresses.set(id, {path, node: card.id});
  return card.getData();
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
    const data = await directory(app).pending.run(card, () =>
      ensureIdentity(app, board, card, file),
    );
    if (
      board.view.file !== file ||
      selected(board) !== card ||
      identity(card.getData()) !== identity(data)
    )
      throw Error('Changed');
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
  const state = directory(app);
  const tickets = new Navigations();
  const opening = new WeakMap<WorkspaceLeaf, Promise<unknown>>();
  let stopped = false;
  plugin.register(() => {
    stopped = true;
    state.addresses.flush();
    directories.delete(app);
  });
  const invalidate = (file: {path: string}) =>
    state.saved.invalidate(file.path);
  plugin.registerEvent(vault.on('modify', invalidate));
  plugin.registerEvent(vault.on('delete', invalidate));
  plugin.registerEvent(
    vault.on('rename', (file, old) => {
      if (!old.toLowerCase().endsWith('.canvas') && 'extension' in file) return;
      state.saved.invalidate(old);
      invalidate(file);
      state.addresses.rename(old, file.path);
    }),
  );

  async function jump(params: Record<string, string>, newTab = false) {
    const {id} = params;
    if (params.vault !== vault.getName() || !validLinkId(id)) return;
    if (!validCanvasPath(params.path)) throw Error('Bad path');
    // Reserve a new tab only when it can be opened synchronously. Obsidian
    // may otherwise hand a second request the same empty leaf.
    const ready = newTab ? await state.resolve(id, params.path) : undefined;
    if (stopped) return;
    const leaf = workspace.getLeaf(newTab ? 'tab' : false);
    const latest = tickets.start(leaf);
    const active = () => !stopped && latest();
    const known = state.addresses.get(id);
    const here = canvasFile(leaf.view);
    // Intra-canvas links can use the live native map immediately, even
    // while an edit is waiting for autosave. Always verify both IDs.
    const local = known ?? {path: params.path, node: params.node};
    if (
      !newTab &&
      here?.path === local.path &&
      local.node &&
      !opening.has(leaf) &&
      focusCard(leaf.view, local.node, id)
    )
      return;
    const target = ready ?? (await state.resolve(id, params.path));
    if (!active()) return;
    const previous = opening.get(leaf);
    if (previous) await previous;
    if (!active()) return;
    const file = vault.getFileByPath(target.path);
    if (!file) throw Error('Missing canvas');
    const from = leaf.view;
    if (canvasFile(from) !== file) {
      const job = canvasFile(from)
        ? nav.open(from, file)
        : leaf.openFile(file, {active: true});
      opening.set(leaf, job);
      try {
        await job;
      } finally {
        if (opening.get(leaf) === job) opening.delete(leaf);
      }
    }
    // Canvas can attach nodes a few frames after openFile resolves.
    for (let i = 0; i < 35; i++) {
      if (!active() || canvasFile(leaf.view) !== file) return;
      if (focusCard(leaf.view, target.node, id)) return;
      await new Promise<void>(done => window.setTimeout(done, 32));
    }
    throw Error('Missing card');
  }
  function open(params: Record<string, string>, newTab = false) {
    void jump(params, newTab).catch(
      (error: unknown) =>
        new Notice(
          error instanceof AmbiguousCard
            ? label(
                '发现多个匹配的卡片，请核对原卡和副本。',
                'Multiple cards match this link. Check the original and its copies.',
              )
            : label(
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
