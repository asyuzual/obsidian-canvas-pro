import {resolveSubpath, setIcon, TFile} from 'obsidian';
import type {App, TAbstractFile} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import type {NativeCard, NestedBoard} from './nested-board';
import {entryFor} from './nested-board';
import {isEntry, pinned} from './nested-data';
import {attempt, Cleanup} from './lifecycle';
import {label} from './language';
import {iconButton} from './tool-button';

interface Display {
  card: NativeCard;
  path: string;
  el: HTMLElement;
  dependencies: Set<string>;
  version: number;
}

interface Actions {
  unpin(card: NativeCard): void;
  open(card: NativeCard, file: TFile): void;
  relink(card: NativeCard): void;
  remove(card: NativeCard): void;
}

function button(parent: HTMLElement, name: string, action: () => void) {
  const el = parent.createEl('button', {
    attr: {type: 'button', 'aria-label': name, title: name},
  });
  el.addEventListener('pointerdown', event => event.stopPropagation());
  el.addEventListener('mousedown', event => event.stopPropagation());
  el.addEventListener('click', event => {
    event.stopPropagation();
    action();
  });
  return el;
}

/** Read only selected content. No Markdown renderer, iframe or implicit embeds. */
async function row(
  app: App,
  display: Display,
  parent: HTMLElement,
  source: AllCanvasNodeData,
) {
  const item = parent.createDiv({cls: 'canvas-lod-preview-item'});
  item.dataset.sourceId = source.id;
  if (source.type === 'text') return item.setText(source.text);
  if (source.type === 'link') return item.setText(source.url);
  if (source.type === 'group')
    return item.setText(source.label || source.background || '');
  const {file: path, subpath} = source;
  item.setText(path + (subpath || ''));
  // Even a pinned entrance is a terminal reference.
  if (/\.canvas$/i.test(path)) return;
  display.dependencies.add(path);
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  if (/^(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.extension)) {
    item.empty();
    item.createEl('img', {
      attr: {src: app.vault.getResourcePath(file), alt: path},
    });
  } else if (file.extension === 'md') {
    const text = await app.vault.cachedRead(file);
    if (!subpath) return item.setText(text);
    const cache = app.metadataCache.getFileCache(file);
    const range = cache && resolveSubpath(cache, subpath);
    if (range) item.setText(text.slice(range.start.offset, range.end?.offset));
  }
}

export class NestedPreview {
  private readonly cleanup = new Cleanup();
  private readonly entries = new Map<string, Display>();
  private readonly badges = new Map<string, HTMLElement>();
  private readonly loading = new Map<TFile, Promise<AllCanvasNodeData[]>>();
  private parent?: TFile | null;
  private closed = false;

  /** Canvas places transparent resize handles above the top edge of a card.
   * Forward a click through that handle only where a visible pin sits. */
  private watchHandles() {
    const layer = this.board.canvasEl;
    const doc = layer.ownerDocument;
    const win = doc.defaultView!;
    const listeners = new win.AbortController();
    const options = {capture: true, signal: listeners.signal};
    let hovered: {handle: HTMLElement; pin: HTMLButtonElement} | undefined;
    let pressed: HTMLButtonElement | undefined;
    const clear = () => {
      hovered?.handle.classList.remove('canvas-lod-over-pin');
      hovered?.pin.classList.remove('canvas-lod-over-pin');
      hovered = undefined;
    };
    this.cleanup.add(() => {
      listeners.abort();
      clear();
    });
    const forward = (event: MouseEvent) => {
      if (event.type === 'pointerdown') pressed = undefined;
      const handle = event.target;
      if (
        !this.badges.size ||
        !(handle instanceof win.HTMLElement) ||
        !handle.classList.contains('canvas-node-resizer')
      )
        return;
      const pin = doc
        .elementsFromPoint(event.clientX, event.clientY)
        .find(
          el =>
            !handle.contains(el) &&
            !el.closest('.canvas-node-interaction-layer'),
        )
        ?.closest<HTMLButtonElement>('button.canvas-lod-preview-pin');
      if (!pin || !layer.contains(pin)) {
        clear();
        return;
      }
      if (event.type === 'pointermove' || event.type === 'pointerover') {
        if (handle !== hovered?.handle || pin !== hovered.pin) {
          clear();
          hovered = {handle, pin};
          handle.classList.add('canvas-lod-over-pin');
          pin.classList.add('canvas-lod-over-pin');
        }
        return;
      }
      if (event.button !== 0) return;
      // Releasing a resize drag over a badge must not unpin the card.
      if (event.type === 'pointerdown') pressed = pin;
      if (pressed !== pin) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click') {
        pressed = undefined;
        clear();
        pin.click();
      }
    };
    for (const name of [
      'pointerdown',
      'mousedown',
      'click',
      'pointerover',
      'pointermove',
    ] as const)
      layer.addEventListener(name, forward, options);
    layer.addEventListener(
      'pointerout',
      event => {
        if (event.target === hovered?.handle) clear();
      },
      options,
    );
  }

  constructor(
    private app: App,
    private board: NestedBoard,
    private actions: Actions,
  ) {
    const {vault, metadataCache} = app;
    const changed = (file: TAbstractFile) =>
      attempt('preview update', () => this.invalidate(file));
    try {
      for (const ref of [
        vault.on('modify', changed),
        vault.on('create', changed),
        vault.on('delete', changed),
      ]) {
        this.cleanup.add(() => vault.offref(ref));
      }
      const rename = vault.on('rename', (file, old) => {
        // Give the native file node time to adopt the new path.
        queueMicrotask(() =>
          attempt('preview rename', () => this.invalidate(file, old)),
        );
      });
      this.cleanup.add(() => vault.offref(rename));
      const meta = metadataCache.on('changed', changed);
      this.cleanup.add(() => metadataCache.offref(meta));
      this.watchHandles();
      this.sync();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  sync() {
    if (this.closed || this.parent === this.board.view.file) return;
    this.parent = this.board.view.file;
    this.refresh();
  }

  // A native delete or Swap file may save without importing. Check just
  // the marked nodes, never serialize a whole board on normal saves.
  private reconcile() {
    const changed = new Set<string>();
    for (const [id, entry] of this.entries) {
      const card = this.board.nodes.get(id);
      if (
        card !== entry.card ||
        entry.el.parentElement !== card.nodeEl ||
        entryFor(card)?.file !== entry.path
      ) {
        this.drop(id);
        if (card) changed.add(id);
      }
    }
    for (const [id, badge] of this.badges) {
      const card = this.board.nodes.get(id);
      if (
        !card ||
        card.nodeEl !== badge.parentElement ||
        card.getData().canvasLodPreview !== true
      ) {
        badge.remove();
        this.badges.delete(id);
        if (card) changed.add(id);
      }
    }
    return changed;
  }

  // Undo, reload and paste pass the affected nodes to importData.
  refresh(input?: unknown) {
    if (this.closed) return;
    const ids = this.reconcile();
    const batch = (input as {nodes?: {id: string}[]} | undefined)?.nodes;
    if (Array.isArray(batch)) {
      for (const node of batch) ids.add(node.id);
    }
    const nodes = Array.isArray(batch) ? ids : this.board.nodes.keys();
    for (const id of nodes) {
      attempt('preview card', () => {
        const card = this.board.nodes.get(id);
        if (!card) return;
        const el = card.nodeEl;
        if (!el || typeof card.getData !== 'function') return;
        const data = card.getData();
        if (data.canvasLodPreview === true && !this.badges.has(card.id)) {
          const badge = iconButton(
            el,
            'pin',
            label('取消预览固定', 'Unpin from preview'),
            () => {
              if (!this.closed && this.badges.get(id) === badge)
                this.actions.unpin(card);
            },
          );
          badge.classList.add('canvas-lod-preview-pin');
          this.badges.set(card.id, badge);
        }
        if (this.entries.has(card.id) || !isEntry(data)) return;
        const root = el.createDiv({cls: 'canvas-lod-child'});
        root.addEventListener('dblclick', e => e.stopPropagation());
        const entry = {
          card,
          path: data.file,
          el: root,
          dependencies: new Set<string>(),
          version: 0,
        };
        this.entries.set(card.id, entry);
        el.classList.add('canvas-lod-entry');
        this.render(entry);
      });
    }
  }

  private invalidate(file: TAbstractFile, old?: string) {
    if (this.closed) return;
    if (file instanceof TFile) this.loading.delete(file);
    if (old || file === this.board.view.file) this.refresh({nodes: []});
    for (const entry of this.entries.values()) {
      if (
        entry.path === file.path ||
        entry.path === old ||
        entry.dependencies.has(file.path) ||
        (old && entry.dependencies.has(old))
      )
        this.render(entry);
    }
  }

  private read(file: TFile) {
    const pending = this.loading.get(file);
    if (pending) return pending;
    const read = this.app.vault
      .cachedRead(file)
      .then(pinned)
      .finally(() => {
        if (this.loading.get(file) === read) this.loading.delete(file);
      });
    this.loading.set(file, read);
    return read;
  }

  private render(entry: Display) {
    const {el, path, card} = entry;
    const version = ++entry.version;
    const file = this.app.vault.getAbstractFileByPath(path);
    const current = () =>
      !this.closed &&
      entry.version === version &&
      this.entries.get(card.id) === entry &&
      this.board.nodes.get(card.id) === card &&
      entryFor(card)?.file === path;
    entry.dependencies.clear();
    const header = el.ownerDocument.createElement('div');
    header.className = 'canvas-lod-child-heading';
    const broken = (message: string) => {
      if (!current()) return;
      header.createSpan({
        text: path
          .split('/')
          .pop()
          ?.replace(/\.canvas$/i, ''),
        attr: {title: path},
      });
      const box = el.ownerDocument.createElement('div');
      box.className = 'canvas-lod-child-error';
      box.createSpan({text: message});
      const relink = label('重新关联', 'Relink');
      const remove = label('移除入口', 'Remove entry');
      button(box, relink, () => current() && this.actions.relink(card)).setText(
        relink,
      );
      button(box, remove, () => current() && this.actions.remove(card)).setText(
        remove,
      );
      el.replaceChildren(header, box);
    };
    if (!(file instanceof TFile))
      return broken(label('找不到子画布', 'Canvas not found'));
    const show = async () => {
      const sources = await this.read(file);
      if (!current()) return;
      const list = el.ownerDocument.createElement('div');
      list.className = 'canvas-lod-previews';
      list.addEventListener('wheel', e => {
        if (!e.ctrlKey && !e.metaKey && list.scrollHeight > list.clientHeight)
          e.stopPropagation();
      });
      await Promise.all(
        sources.map(s => row(this.app, entry, list, s).catch(() => {})),
      );
      if (!current()) return;
      const open = button(
        header,
        label('打开子画布', 'Open child canvas') + ' · ' + file.path,
        () => {
          if (current()) this.actions.open(card, file);
        },
      );
      open.className = 'canvas-lod-child-open';
      setIcon(open.createSpan(), 'panels-top-left');
      open.createSpan({text: file.basename});
      setIcon(open.createSpan(), 'arrow-up-right');
      list.scrollTop = 0;
      const scroll = el.querySelector('.canvas-lod-previews')?.scrollTop ?? 0;
      el.replaceChildren(header);
      if (sources.length) {
        el.appendChild(list);
        list.scrollTop = scroll;
      }
    };
    void show().catch(() =>
      attempt('preview error', () =>
        broken(label('无法读取子画布', 'Cannot read canvas')),
      ),
    );
  }

  private drop(id: string) {
    const entry = this.entries.get(id);
    entry?.el.remove();
    entry?.card.nodeEl?.classList.remove('canvas-lod-entry');
    this.entries.delete(id);
  }

  destroy() {
    this.closed = true;
    this.cleanup.dispose();
    for (const id of this.entries.keys()) this.drop(id);
    for (const badge of this.badges.values()) badge.remove();
    this.badges.clear();
    this.loading.clear();
  }
}
