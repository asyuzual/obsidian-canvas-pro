import {toolButton} from './tool-button';
import {label, pluginName} from './language';
import {Notice, TFile, parseLinktext} from 'obsidian';
import type {App, Events, FileView} from 'obsidian';
import {mountDrawingEditor, supportsDrawingEditor} from './drawing-editor';
import {attempt, Cleanup} from './lifecycle';
import {
  drawingFileName,
  DrawingLoad,
  drawingTarget,
  selectedDrawingCard,
  notReady,
} from './drawing-load';

interface DrawingNode {
  id: string;
  nodeEl: HTMLElement;
  file?: TFile;
  isEditing?: boolean;
  getData(): {type: string; text?: string; subpath?: string};
  setText?(text: string): void;
}

interface DrawingCanvas {
  canvasEl: HTMLElement;
  cardMenuEl?: HTMLElement;
  readonly: boolean;
  nodes: Map<string, DrawingNode>;
  selection: Set<DrawingNode>;
  posCenter?(): {x: number; y: number};
  createFileNode?(options: {
    file: TFile;
    pos: {x: number; y: number};
    position: 'center';
    size: {width: number; height: number};
  }): DrawingNode;
  deselectAll?(): void;
  selectOnly?(node: DrawingNode): void;
  requestSave?(): void;
}

export function supportsDrawing(canvas: unknown): canvas is DrawingCanvas {
  const c = canvas as Partial<DrawingCanvas> | null;
  return (
    !!c?.canvasEl &&
    typeof c.nodes?.get === 'function' &&
    typeof c.selection?.size === 'number' &&
    typeof c.selection.values === 'function'
  );
}

interface DrawingPlugin {
  createDrawing?(name: string): Promise<TFile>;
  isExcalidrawFile(file: TFile): boolean;
}

function pluginManager(app: App) {
  type Manager = Events & {plugins: Record<string, Partial<DrawingPlugin>>};
  return (app as App & {plugins?: Manager}).plugins;
}

// Older hosts may only expose the plugin registry. View changes also
// refresh the toolbar, so no polling is needed if the event is absent.
export function watchDrawingPlugins(app: App, refresh: () => void) {
  const manager = pluginManager(app);
  if (typeof manager?.on !== 'function' || typeof manager.offref !== 'function')
    return;
  const ref = manager.on('changed', refresh);
  return () => manager.offref(ref);
}

function drawingPlugin(app: App): DrawingPlugin | undefined {
  const plugin = pluginManager(app)?.plugins?.['obsidian-excalidraw-plugin'];
  if (plugin && typeof plugin.isExcalidrawFile === 'function')
    return plugin as DrawingPlugin;
  return;
}

function existingDrawing(
  app: App,
  plugin: DrawingPlugin,
  node: DrawingNode,
  sourcePath: string,
  markdown?: string,
): TFile | undefined {
  if (node.file && plugin.isExcalidrawFile(node.file)) return node.file;
  const refs = Array.from(
    node.nodeEl.querySelectorAll('.internal-embed[src], [fileSource]'),
    el => el.getAttribute('src') ?? el.getAttribute('fileSource') ?? '',
  );
  if (node.file) {
    for (const ref of app.metadataCache.getFileCache(node.file)?.embeds ?? [])
      refs.push(ref.link);
  } else {
    // The final embed may be below the renderer's virtualization boundary.
    const text = markdown?.trimEnd();
    const last = text?.slice(text.lastIndexOf('\n') + 1).trim();
    const wiki = last?.match(/^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/);
    const link = last?.match(/^!\[[^\]]*\]\((.+)\)$/);
    if (wiki) refs.push(wiki[1]);
    if (link) {
      try {
        refs.push(decodeURI(link[1].replace(/^<|>$/g, '')));
      } catch {
        /* Invalid Markdown URL. */
      }
    }
  }
  for (const ref of refs) {
    const file = app.metadataCache.getFirstLinkpathDest(
      parseLinktext(ref).path,
      sourcePath,
    );
    if (file && plugin.isExcalidrawFile(file)) return file;
  }
  return undefined;
}

function unsupported() {
  return new Error(
    label(
      '当前 Canvas 或 Excalidraw 版本不支持此绘图操作。',
      'This drawing action is unavailable with this version of Canvas or Excalidraw.',
    ),
  );
}

export class CanvasDrawings {
  private readonly toolbar = new Cleanup();
  private button?: HTMLButtonElement;
  private pending?: Cleanup;
  private busy = false;
  private disposed = false;
  private finish?: (dispose?: boolean) => Promise<void>;

  constructor(
    private readonly app: App,
    private readonly view: FileView,
    private readonly canvas: DrawingCanvas,
  ) {}

  // The button and the open editor have independent lifetimes. Removing
  // the button must never close an editor or interrupt its save.
  syncToolbar(enabled: boolean) {
    if (this.disposed) return;
    const menu = this.canvas.cardMenuEl;
    const show =
      enabled &&
      typeof menu?.createEl === 'function' &&
      typeof drawingPlugin(this.app)?.createDrawing === 'function' &&
      supportsDrawingEditor(this.app, this.view.leaf);
    if (show && this.button?.parentElement === menu) return;
    this.toolbar.dispose();
    this.button = undefined;
    if (!show) return;
    try {
      const button = toolButton(
        menu,
        this.toolbar,
        'draw',
        'shapes',
        label('在这里画图（Excalidraw）', 'Draw here with Excalidraw'),
        () => {
          if (this.button === button) void this.start({button});
        },
      );
      menu.querySelector('.canvas-lod-drawing-tools')?.after(button);
      this.button = button;
    } catch (error) {
      this.toolbar.dispose();
      throw error;
    }
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.toolbar.dispose();
    this.button = undefined;
    this.pending?.dispose();
    if (this.finish) void this.finish(true).catch(showError);
  }

  // Keep the command ID for existing shortcuts. Only offer the action when
  // the optional editor and a real file are both available.
  action() {
    if (this.busy || this.disposed) return;
    const plugin = drawingPlugin(this.app);
    const source = this.view.file;
    if (!plugin || !source || !supportsDrawingEditor(this.app, this.view.leaf))
      return;
    const selected = selectedDrawingCard(this.canvas);
    if (!selected?.node.nodeEl) return;
    const {node, text} = selected;
    const file = existingDrawing(
      this.app,
      plugin,
      node,
      node.file?.path ?? source.path,
      text,
    );
    if (!file || this.app.vault.getAbstractFileByPath(file.path) !== file)
      return;
    return () => void this.start({node, file});
  }

  private async start(
    target: {node: DrawingNode; file: TFile} | {button: HTMLButtonElement},
  ) {
    if (this.busy || this.disposed) return;
    const existing = 'file' in target ? target : undefined;
    this.busy = true;
    const resources = new Cleanup();
    this.pending = resources;
    let created: TFile | undefined;
    try {
      const c = this.canvas;
      if (c.readonly)
        throw new Error(
          label('请先解锁当前 Canvas。', 'Unlock this canvas first.'),
        );
      const plugin = drawingPlugin(this.app);
      if (!plugin) throw unsupported();
      const win = this.view.contentEl?.ownerDocument.defaultView;
      if (
        !supportsDrawingEditor(this.app, this.view.leaf) ||
        !win ||
        typeof this.view.contentEl.createDiv !== 'function'
      )
        throw unsupported();
      const loading = new DrawingLoad(resources, win);
      if (c.selection.size > 1)
        throw new Error(
          label(
            '请选择一张卡片，或点击画布空白处再画。',
            'Select one card or click an empty spot on the canvas to draw.',
          ),
        );
      const node = c.selection.values().next().value;
      if (
        existing &&
        (node !== existing.node ||
          node.isEditing ||
          this.app.vault.getAbstractFileByPath(existing.file.path) !==
            existing.file)
      ) {
        resources.dispose();
        return;
      }
      if (
        node &&
        (typeof node.getData !== 'function' ||
          typeof node.nodeEl?.getBoundingClientRect !== 'function')
      )
        throw unsupported();
      const source = this.view.file;
      if (!source) throw notReady();
      const data = node?.getData();
      if (
        node &&
        (c.nodes.get(node.id) !== node ||
          (data?.type !== 'text' && data?.type !== 'file'))
      )
        throw new Error(
          label(
            '请选择文本卡、Markdown 文件卡、绘图卡，或点击画布空白处。',
            'Select a text card, Markdown file card, or drawing card, or click an empty spot on the canvas.',
          ),
        );
      if (node?.isEditing) {
        if (
          typeof c.deselectAll !== 'function' ||
          typeof c.selectOnly !== 'function'
        )
          throw unsupported();
        c.deselectAll();
        c.selectOnly(node);
      }
      const note = node?.file;
      const sourcePath = note?.path ?? source.path;
      let insert: ((check: () => void) => Promise<DrawingNode>) | undefined;
      let file =
        existing?.file ??
        (node &&
          existingDrawing(this.app, plugin, node, sourcePath, data?.text));
      if (!file && 'button' in target) {
        if (
          node &&
          data?.type === 'file' &&
          (node.file?.extension !== 'md' || data.subpath)
        )
          throw new Error(
            label(
              '请使用完整的 Markdown 文件卡，或在画布空白处新建绘图。',
              'Use a card containing a whole Markdown file, or create a drawing on the canvas.',
            ),
          );
        if (data?.type === 'text' && typeof node?.setText !== 'function')
          throw new Error(
            label(
              '当前 Canvas 版本不支持向文本卡插入绘图。',
              'This version of Canvas cannot insert a drawing into a text card.',
            ),
          );
        if (typeof plugin.createDrawing !== 'function') throw unsupported();
        if (node) {
          if (
            typeof this.app.fileManager?.generateMarkdownLink !== 'function' ||
            (note
              ? typeof this.app.vault.process !== 'function' ||
                typeof this.app.vault.read !== 'function'
              : typeof c.requestSave !== 'function')
          )
            throw unsupported();
        } else if (
          typeof c.createFileNode !== 'function' ||
          typeof c.posCenter !== 'function'
        ) {
          throw unsupported();
        }
        const pos = node ? undefined : c.posCenter!();
        if (!node && (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.y)))
          throw unsupported();
        const {vault} = this.app;
        const original = drawingTarget(node, source, c, path =>
          vault.getAbstractFileByPath(path),
        );
        const checkTarget = () => {
          loading.check();
          original(this.view.file);
        };
        const text = node?.getData().text ?? '';
        const before = note ? await loading.wait(vault.read(note)) : undefined;
        checkTarget();
        // Reading a note may have yielded while the user hid the button.
        if (this.button !== target.button) {
          resources.dispose();
          return;
        }
        const drawing = await loading.wait(
          plugin.createDrawing(drawingFileName(new Date())).then(result => {
            created = result;
            // Excalidraw can still create the file after a timeout or unload.
            if (loading.cancelled) showError(notReady(), result);
            return result;
          }),
        );
        file = drawing;
        checkTarget();
        insert = async checkEditor => {
          const check = () => {
            checkTarget();
            checkEditor();
          };
          check();
          if (!node) {
            return c.createFileNode!({
              file: drawing,
              pos: pos!,
              position: 'center',
              size: {width: 640, height: 440},
            });
          }
          const embed =
            '!' +
            this.app.fileManager.generateMarkdownLink(drawing, sourcePath);
          const append = (value: string) => {
            if (!value || value.endsWith('\n\n')) return value + embed;
            return value + (value.endsWith('\n') ? '\n' : '\n\n') + embed;
          };
          if (note) {
            let committed = false;
            const write = vault.process(note, current => {
              // process can wait behind another writer. Revalidate under
              // the vault lock, even if mtime and byte size are unchanged.
              check();
              if (current !== before)
                throw new Error(
                  label(
                    '笔记内容已更改，请重试。',
                    'The note has changed. Try again.',
                  ),
                );
              committed = true;
              return append(current);
            });
            try {
              await loading.wait(write);
            } catch (error) {
              // Once the vault accepts the new text only it can report
              // whether the write succeeded. Never race a second write.
              if (!committed) throw error;
              await write;
            }
          } else {
            check();
            const next = append(text);
            try {
              node.setText!(next);
              c.requestSave!();
            } catch (error) {
              // Never roll back a concurrent edit or a replacement card.
              attempt('Undo drawing link', () => {
                if (
                  !this.disposed &&
                  this.view.file === source &&
                  !c.readonly &&
                  c.nodes.get(node.id) === node &&
                  !node.isEditing &&
                  node.getData().text === next
                )
                  node.setText!(text);
              });
              throw error;
            }
          }
          return node;
        };
      }
      if (!file) throw notReady();
      await this.open(node, file, resources, loading, insert);
    } catch (err) {
      if (!this.finish) resources.dispose();
      if (!this.disposed || created) showError(err, created);
    } finally {
      this.pending = undefined;
      if (!this.finish) this.busy = false;
    }
  }

  private async open(
    node: DrawingNode | undefined,
    file: TFile,
    resources: Cleanup,
    loading: DrawingLoad,
    insert?: (check: () => void) => Promise<DrawingNode>,
  ) {
    try {
      const parent = this.view.contentEl;
      const panel = parent.createDiv({
        cls: 'canvas-lod-drawing-panel',
        attr: {'aria-label': label('Excalidraw 绘图', 'Excalidraw drawing')},
      });
      resources.add(() => panel.remove());
      const bar = panel.createDiv({cls: 'canvas-lod-drawing-bar'});
      bar.createSpan({text: file.basename.replace(/\.excalidraw$/, '')});
      const done = bar.createEl('button', {
        cls: 'canvas-lod-drawing-close',
        text: label('完成', 'Done'),
      });
      done.disabled = true;
      const host = panel.createDiv({cls: 'canvas-lod-drawing-host'});
      host.inert = true;
      const place = () => {
        const area = parent.getBoundingClientRect();
        const anchor = node?.nodeEl.getBoundingClientRect() ?? {
          width: 640,
          height: 440,
          left: area.left + (area.width - 640) / 2,
          top: area.top + (area.height - 440) / 2,
        };
        const width = Math.min(
          Math.max(1, area.width - 8),
          Math.max(420, anchor.width),
        );
        const height = Math.min(
          Math.max(1, area.height - 8),
          Math.max(330, anchor.height),
        );
        panel.style.width = width + 'px';
        panel.style.height = height + 'px';
        panel.style.left =
          Math.max(
            4,
            Math.min(area.width - width - 4, anchor.left - area.left),
          ) + 'px';
        panel.style.top =
          Math.max(
            4,
            Math.min(area.height - height - 4, anchor.top - area.top),
          ) + 'px';
      };
      place();
      const win = parent.ownerDocument.defaultView!;
      if (typeof win.ResizeObserver === 'function') {
        const size = new win.ResizeObserver(() =>
          attempt('Drawing position', place),
        );
        resources.add(() => size.disconnect());
        size.observe(parent);
      }
      // A pan or zoom elsewhere on the canvas also moves this card on screen.
      let disposing = false;
      const canvasFile = this.view.file;
      const invalid = () =>
        this.disposed ||
        this.view.file !== canvasFile ||
        this.canvas.readonly ||
        (node && this.canvas.nodes.get(node.id) !== node) ||
        this.app.vault.getAbstractFileByPath(file.path) !== file;
      const checkTarget = () => {
        if (attempt('Drawing target', invalid) === false) return;
        if (this.finish) {
          if (!disposing) void this.finish(true).catch(showError);
        } else resources.dispose();
      };
      if (typeof win.MutationObserver === 'function') {
        const camera = new win.MutationObserver(records => {
          if (records.some(record => record.type === 'childList'))
            checkTarget();
          if (panel.isConnected) attempt('Drawing position', place);
        });
        resources.add(() => camera.disconnect());
        camera.observe(this.canvas.canvasEl, {
          attributes: true,
          attributeFilter: ['style'],
          childList: true,
        });
      }
      const fileOpen = this.app.workspace.on('file-open', checkTarget);
      resources.add(() => this.app.workspace.offref(fileOpen));
      const fileDelete = this.app.vault.on('delete', checkTarget);
      resources.add(() => this.app.vault.offref(fileDelete));
      const editor = await mountDrawingEditor(
        this.app,
        this.view.leaf,
        host,
        file,
        resources,
        loading,
      );
      let retry: Notice | undefined;
      let closing: ReturnType<typeof editor.close> | undefined;
      const close = async (dispose = false) => {
        if (this.finish !== close) return;
        disposing ||= dispose;
        done.disabled = true;
        host.inert = true;
        const result = editor.close(disposing);
        // A forced close can join (and upgrade) a pending Done click.
        if (closing === result) return;
        closing = result;
        let backup: string | undefined;
        try {
          backup = await result;
        } catch (error) {
          closing = undefined;
          done.disabled = false;
          if (!disposing) {
            host.inert = false;
            throw error;
          }
          // The canvas itself may have disappeared. Keep a reachable retry
          // action, the live editor and its snapshot until a write succeeds.
          if (!retry?.messageEl.isConnected) {
            retry = new Notice(
              label(
                '绘图尚未保存，请在退出 Obsidian 前重试。',
                'Drawing unsaved. Retry before quitting Obsidian.',
              ) +
                ' ' +
                file.path,
              0,
            );
            const button = retry.messageEl.createEl('button', {
              text: label('重试保存', 'Retry save'),
            });
            button.addEventListener('click', e => {
              e.stopPropagation();
              void close(true).catch(showError);
            });
          }
          throw error;
        }
        try {
          retry?.hide();
          if (backup) {
            new Notice(
              label(
                '原绘图保存失败，恢复副本已保存到 ',
                'Original save failed. Recovery copy saved to ',
              ) + backup,
              0,
            );
            return;
          }
          // Excalidraw's global refresh only visits windows with a Markdown
          // leaf. Canvas can be the only open tab in this window.
          if (panel.isConnected) {
            for (const embed of Array.from(
              parent.ownerDocument.querySelectorAll(
                '.canvas .excalidraw-embedded-img[fileSource]',
              ),
            )) {
              if (embed.getAttribute('fileSource') === file.path)
                embed.dispatchEvent(
                  new parent.ownerDocument.defaultView!.CustomEvent(
                    'excalidraw-embed-rerender',
                    {bubbles: true},
                  ),
                );
            }
          }
        } finally {
          resources.dispose();
          this.finish = undefined;
          this.busy = false;
        }
      };
      done.addEventListener('click', () => void close().catch(showError));
      loading.check();
      editor.check();
      if (invalid()) throw notReady();
      if (insert) {
        node = await insert(() => editor.check());
        editor.check();
        if (!node || loading.cancelled || invalid()) throw notReady();
        attempt('Drawing position', place);
      }
      done.disabled = false;
      this.pending = undefined;
      this.finish = close;
      host.inert = false;
    } catch (err) {
      if (this.finish) await this.finish(true).catch(showError);
      throw err;
    }
  }
}

function showError(err: unknown, created?: TFile) {
  const message = err instanceof Error ? err.message : String(err);
  new Notice(
    pluginName +
      ' · ' +
      message +
      (created
        ? label(' 绘图文件在 ', ' Drawing saved at ') + created.path
        : ''),
    8000,
  );
}
