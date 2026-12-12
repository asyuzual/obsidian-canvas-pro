import {toolButton} from './tool-button';
import {label} from './language';
import {Notice, TFile, moment, parseLinktext} from 'obsidian';
import type {App, FileView} from 'obsidian';
import {mountDrawingEditor, supportsDrawingEditor} from './drawing-editor';
import {attempt, Cleanup} from './lifecycle';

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

function drawingPlugin(app: App): DrawingPlugin {
  const plugins = (
    app as App & {plugins?: {plugins: Record<string, Partial<DrawingPlugin>>}}
  ).plugins;
  const plugin = plugins?.plugins?.['obsidian-excalidraw-plugin'];
  if (!plugin || typeof plugin.isExcalidrawFile !== 'function')
    throw new Error(
      label(
        '请先启用 Obsidian 的 Excalidraw 插件。',
        'Enable the Excalidraw plugin first.',
      ),
    );
  return plugin as DrawingPlugin;
}

function existingDrawing(
  app: App,
  plugin: DrawingPlugin,
  node: DrawingNode,
  sourcePath: string,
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
    const last = node.getData().text?.trimEnd().split('\n').pop()?.trim();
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
  private readonly resources = new Cleanup();
  private pending?: Cleanup;
  private busy = false;
  private disposed = false;
  private finish?: (dispose?: boolean) => Promise<void>;

  constructor(
    private readonly app: App,
    private readonly view: FileView,
    private readonly canvas: DrawingCanvas,
  ) {
    // The command remains available when Canvas has no card toolbar.
    try {
      if (typeof canvas.cardMenuEl?.createEl !== 'function') return;
      toolButton(
        canvas.cardMenuEl,
        this.resources,
        'draw',
        'shapes',
        label('在这里画图（Excalidraw）', 'Draw here with Excalidraw'),
        () => void this.start(),
      );
    } catch (error) {
      this.resources.dispose();
      console.warn('[canvas-lod] Drawing toolbar unavailable', error);
    }
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.resources.dispose();
    this.pending?.dispose();
    if (this.finish) void this.finish(true).catch(showError);
  }

  async start() {
    if (this.busy || this.disposed) return;
    this.busy = true;
    let created: TFile | undefined;
    try {
      const c = this.canvas;
      if (c.readonly)
        throw new Error(
          label('请先解锁当前 Canvas。', 'Unlock this canvas first.'),
        );
      const plugin = drawingPlugin(this.app);
      if (
        !supportsDrawingEditor(this.app, this.view.leaf) ||
        !this.view.contentEl?.ownerDocument.defaultView ||
        typeof this.view.contentEl.createDiv !== 'function'
      )
        throw unsupported();
      if (c.selection.size > 1)
        throw new Error(
          label(
            '请选择一张卡片，或点击画布空白处再画。',
            'Select one card or click an empty spot on the canvas to draw.',
          ),
        );
      let node = c.selection.values().next().value as DrawingNode | undefined;
      if (
        node &&
        (typeof node.getData !== 'function' ||
          typeof node.nodeEl?.getBoundingClientRect !== 'function')
      )
        throw unsupported();
      const note = node?.file;
      const data = node?.getData();
      const source = this.view.file;
      if (!source) return;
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
      const sourcePath = note?.path ?? source.path;
      let file = node && existingDrawing(this.app, plugin, node, sourcePath);
      if (!file) {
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
              ? typeof this.app.vault.process !== 'function'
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
        created = file = await plugin.createDrawing(
          label('手绘 ', 'Drawing ') +
            moment().format('YYYY-MM-DD HH.mm.ss') +
            '.excalidraw.md',
        );
        if (
          this.disposed ||
          this.view.file !== source ||
          c.readonly ||
          (node && (c.nodes.get(node.id) !== node || node.file !== note))
        )
          throw new Error(
            label(
              '原来的画布或卡片已关闭。',
              'The original canvas or card has been closed.',
            ),
          );
        if (node) {
          const embed =
            '!' + this.app.fileManager.generateMarkdownLink(file, sourcePath);
          const append = (text: string) => {
            if (!text || text.endsWith('\n\n')) return text + embed;
            return text + (text.endsWith('\n') ? '\n' : '\n\n') + embed;
          };
          if (note) await this.app.vault.process(note, append);
          else {
            node.setText!(append(node.getData().text ?? ''));
            c.requestSave!();
          }
        } else {
          node = c.createFileNode!({
            file,
            pos: pos!,
            position: 'center',
            size: {width: 640, height: 440},
          });
        }
      }
      if (
        !this.disposed &&
        node &&
        this.view.file === source &&
        c.nodes.get(node.id) === node
      )
        await this.open(node, file);
    } catch (err) {
      showError(err, created);
    } finally {
      if (!this.finish) this.busy = false;
    }
  }

  private async open(node: DrawingNode, file: TFile) {
    const resources = new Cleanup();
    this.pending = resources;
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
      const place = () => {
        const area = parent.getBoundingClientRect();
        const anchor = node.nodeEl.getBoundingClientRect();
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
        this.canvas.nodes.get(node.id) !== node ||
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
      );
      this.pending = undefined;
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
      this.finish = close;
      if (invalid()) await close(true).catch(showError);
      else {
        done.disabled = false;
        done.addEventListener('click', () => void close().catch(showError));
      }
    } catch (err) {
      if (this.finish) await this.finish(true).catch(showError);
      else resources.dispose();
      throw err;
    } finally {
      this.pending = undefined;
    }
  }
}

function showError(err: unknown, created?: TFile) {
  const message = err instanceof Error ? err.message : String(err);
  new Notice(
    label('Canvas in Flow：', 'Canvas in Flow: ') +
      message +
      (created
        ? label(' 绘图文件在 ', ' Drawing saved at ') + created.path
        : ''),
    8000,
  );
}
