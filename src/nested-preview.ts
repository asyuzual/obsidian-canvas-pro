import {resolveSubpath, setIcon, TFile} from 'obsidian';
import type {App, TAbstractFile} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import type {NativeCard, NestedBoard} from './nested-board';
import {entryFor} from './nested-board';
import {previewTitle} from './nested-title';
import {PreviewViewport} from './preview-viewport';
import {PreviewFiles} from './nested-preview-files';
import {onCanvasImport} from './canvas-import';
import {isEntry, pinned} from './nested-data';
import {attempt, Cleanup} from './lifecycle';
import {label} from './language';
import {iconButton} from './tool-button';

interface Display {
  card: NativeCard;
  path: string;
  el: HTMLElement;
  dependencies: Cleanup;
  version: number;
  release?: number;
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

type Content = {image: string} | {file: TFile; text: string};

async function content(app: App, path: string): Promise<Content | undefined> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  if (/^(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.extension))
    return {image: app.vault.getResourcePath(file)};
  if (file.extension === 'md')
    return {file, text: await app.vault.cachedRead(file)};
  return;
}

export class NestedPreview {
  private readonly cleanup = new Cleanup();
  private readonly viewport: PreviewViewport;
  private readonly files: PreviewFiles<Content>;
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
      const handle = event.targetNode;
      if (
        !this.badges.size ||
        !handle?.instanceOf(win.HTMLElement) ||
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
    this.files = new PreviewFiles(path => content(app, path));
    const {vault, metadataCache} = app;
    const changed = (file: TAbstractFile) =>
      attempt('preview update', () => this.invalidate(file));
    try {
      const listen = (ref: ReturnType<typeof vault.on>) =>
        this.cleanup.add(() => vault.offref(ref));
      listen(vault.on('modify', changed));
      listen(vault.on('create', changed));
      listen(vault.on('delete', changed));
      const rename = vault.on('rename', (file, old) => {
        // Give the native file node time to adopt the new path.
        queueMicrotask(() =>
          attempt('preview rename', () => this.invalidate(file, old)),
        );
      });
      listen(rename);
      const meta = metadataCache.on('changed', file =>
        this.files.invalidate(file.path, true),
      );
      this.cleanup.add(() => metadataCache.offref(meta));
      this.cleanup.add(
        onCanvasImport(board, (input, replace) => this.refresh(input, replace)),
      );
      this.viewport = new PreviewViewport(
        board.canvasEl,
        board.wrapperEl,
        (id, visible) => {
          if (visible) this.refreshCard(id);
          else this.suspend(id);
        },
      );
      this.cleanup.add(() => this.viewport.destroy());
      this.watchHandles();
      this.sync();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  get hasVisibleEntries() {
    return this.entries.size > 0;
  }

  sync() {
    if (this.closed || this.parent === this.board.view.file) return;
    this.parent = this.board.view.file;
    this.refresh(undefined, true);
  }

  // Incremental edits touch only their IDs. A replacement or a save can
  // also remove nodes, so reconcile existing previews and pins in that case.
  refresh(input?: unknown, replace = false) {
    if (this.closed) return;
    const batch = (input as {nodes?: {id: string}[]} | undefined)?.nodes;
    const ids = new Set<string>();
    if (Array.isArray(batch)) {
      for (const node of batch) ids.add(node.id);
    } else {
      for (const id of this.board.nodes.keys()) ids.add(id);
    }
    if (replace) for (const id of this.viewport.keys()) ids.add(id);
    if (replace || !batch?.length) {
      for (const id of this.entries.keys()) ids.add(id);
      for (const id of this.badges.keys()) ids.add(id);
    }
    for (const id of ids) attempt('preview card', () => this.refreshCard(id));
  }

  private refreshCard(id: string) {
    const card = this.board.nodes.get(id);
    const el = card?.nodeEl;
    const data = card?.getData?.();
    this.viewport.track(id, data && isEntry(data) ? el : undefined);
    const previous = this.entries.get(id);
    if (
      previous &&
      (card !== previous.card ||
        previous.el.parentElement !== el ||
        !data ||
        !isEntry(data) ||
        data.file !== previous.path)
    )
      this.drop(id);
    const pin = this.badges.get(id);
    if (pin && (pin.parentElement !== el || data?.canvasLodPreview !== true)) {
      pin.remove();
      this.badges.delete(id);
    }
    if (!card || !el || !data) return;
    if (data.canvasLodPreview === true && !this.badges.has(card.id)) {
      const badge = iconButton(
        el,
        'pin',
        label('取消预览固定', 'Unpin from preview'),
        () => {
          const owner = this.board.nodes.get(id);
          if (
            !this.closed &&
            this.badges.get(id) === badge &&
            owner &&
            owner.nodeEl === badge.parentElement
          )
            this.actions.unpin(owner);
        },
      );
      badge.classList.add('canvas-lod-preview-pin');
      this.badges.set(card.id, badge);
    }
    if (!isEntry(data) || !this.viewport.has(id)) return;
    const display = this.entries.get(id);
    if (display) {
      if (display.release !== undefined) {
        el.win.clearTimeout(display.release);
        display.release = undefined;
        this.render(display);
      }
      return;
    }
    const root = el.createDiv({cls: 'canvas-lod-child'});
    root.dataset.cifEntry = card.id;
    root.addEventListener('dblclick', e => e.stopPropagation());
    const entry = {
      card,
      path: data.file,
      el: root,
      dependencies: new Cleanup(),
      version: 0,
    };
    this.entries.set(card.id, entry);
    el.classList.add('canvas-lod-entry');
    this.render(entry);
  }

  private invalidate(file: TAbstractFile, old?: string) {
    if (this.closed) return;
    if (file instanceof TFile) this.loading.delete(file);
    if (old || file === this.board.view.file) this.refresh({nodes: []}, !!old);
    this.files.invalidate(file.path);
    if (old) this.files.invalidate(old);
    if (!/\.canvas$/i.test(file.path) && !(old && /\.canvas$/i.test(old)))
      return;
    for (const entry of this.entries.values()) {
      if (
        this.viewport.has(entry.card.id) &&
        (entry.path === file.path || entry.path === old)
      )
        this.render(entry);
    }
  }

  /** Only reload the rows that point to a changed file. Keep the existing
   * list, scroll offset and open button live throughout a Markdown read. */
  private row(entry: Display, list: HTMLElement, source: AllCanvasNodeData) {
    const item = list.createDiv({cls: 'canvas-lod-preview-item'});
    item.dataset.sourceId = source.id;
    const showTitle = (markdown: string) => {
      const title = previewTitle(markdown);
      item.hidden = !title;
      item.setText(title);
      item.title = title;
    };
    if (source.type === 'text') return showTitle(source.text);
    if (source.type === 'link') return item.setText(source.url);
    if (source.type === 'group')
      return item.setText(source.label || source.background || '');
    const {file: path, subpath} = source;
    const fallback = path + (subpath || '');
    const markdown = /\.md$/i.test(path);
    if (markdown) item.hidden = true;
    else item.setText(fallback);
    // Even a pinned entrance is a terminal reference.
    if (/\.canvas$/i.test(path)) return;
    entry.dependencies.add(
      this.files.watch(path, !!subpath, value => {
        if (!value) return markdown ? showTitle('') : item.setText(fallback);
        if ('image' in value) {
          item.empty();
          item.createEl('img', {attr: {src: value.image, alt: path}});
          return;
        }
        if (!subpath) return showTitle(value.text);
        const cache = this.app.metadataCache.getFileCache(value.file);
        const range = cache && resolveSubpath(cache, subpath);
        showTitle(
          range ? value.text.slice(range.start.offset, range.end?.offset) : '',
        );
      }),
    );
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
      this.viewport.has(card.id) &&
      this.entries.get(card.id) === entry &&
      this.board.nodes.get(card.id) === card &&
      entryFor(card)?.file === path;
    entry.dependencies.dispose();
    const header = createDiv('canvas-lod-child-heading');
    const broken = (message: string) => {
      if (!current()) return;
      header.replaceChildren();
      header.createSpan({
        text: path
          .split('/')
          .pop()
          ?.replace(/\.canvas$/i, ''),
        attr: {title: path},
      });
      const box = createDiv('canvas-lod-child-error');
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
    const scroll = el.querySelector('.canvas-lod-previews')?.scrollTop ?? 0;
    el.replaceChildren(header);
    const show = async () => {
      const sources = await this.read(file);
      if (!current()) return;
      const list = createDiv('canvas-lod-previews');
      list.addEventListener('wheel', e => {
        if (!e.ctrlKey && !e.metaKey && list.scrollHeight > list.clientHeight)
          e.stopPropagation();
      });
      for (const source of sources)
        attempt('pinned preview', () => this.row(entry, list, source));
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

  // Stop I/O immediately. Retain the shell briefly for a pan reversal.
  private suspend(id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.release !== undefined) return;
    entry.version++;
    entry.dependencies.dispose();
    entry.release = entry.el.win.setTimeout(() => {
      if (this.entries.get(id) === entry && !this.viewport.has(id))
        this.drop(id);
    }, 180);
  }

  private drop(id: string) {
    const entry = this.entries.get(id);
    if (entry?.release !== undefined) entry.el.win.clearTimeout(entry.release);
    entry?.dependencies.dispose();
    entry?.el.parentElement?.classList.remove('canvas-lod-entry');
    entry?.el.remove();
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
