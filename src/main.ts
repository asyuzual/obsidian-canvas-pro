import {trackReviewSources} from './recall-source';
import {installCardEmbeds} from './card-embed';
import {RecoveryModal} from './comment-recovery-modal';
import {registerLinks} from './card-links';
import {label, setReleaseLanguage} from './language';
import {Menu, Modal, Notice, Plugin, apiVersion, getLanguage} from 'obsidian';
import type {Command, View} from 'obsidian';
import {tableExtension, updateCardTables} from './card-tables';
import {cardCaret, refreshOpenCardEditors} from './card-caret';
import {flushEditorRows} from './editor-rows';
import {codeEditor} from './code-editor';
import {setHighlightLanguage} from './highlight';
import {registerCardActions} from './card-menu';
import {canvasOf, CanvasSession, getHost} from './canvas-session';
import {supportsCardCopy, supportsCardDuplicate} from './card-actions';
import {attempt} from './lifecycle';
import {installDirectionMenus} from './direction-menu';
import {canAddSticky} from './sticky-note';
import {newSticky} from './sticky-tool';
import {formatProbe} from './probe';
import type {ProbeFacts} from './probe';
import {canZoom, zoomToReadableText} from './readable-zoom';
import {nestedCommands} from './nested-canvas';
import {NestedNavigation} from './nested-navigation';
import {RecallMemory} from './recall-memory';
import {watchDrawingPlugins} from './canvas-drawing';
import {DrawingPreference} from './drawing-preference';
import {ViewSync} from './view-sync';
import {DrawingSettingsTab} from './drawing-settings';

declare const BILINGUAL_RELEASE: boolean;

let cachedBaseFontPx: number | undefined;

/**
 * The note text size the user set in Obsidian, in px. Measured on a hidden
 * element, because themes may write `--font-text-size` in other units
 * (rem, em, calc), which cannot be read off the variable directly.
 */
function baseFontPx(): number {
  if (cachedBaseFontPx === undefined) {
    const probe = activeDocument.body.createDiv({
      cls: 'canvas-lod-font-probe',
    });
    try {
      cachedBaseFontPx =
        parseFloat(probe.win.getComputedStyle(probe).fontSize) || 16;
    } finally {
      probe.remove();
    }
  }
  return cachedBaseFontPx;
}

/** Gathers the facts the probe report shows from an open canvas view. */
function collectProbe(view: View, session?: CanvasSession): ProbeFacts {
  const canvas = canvasOf(view);
  const scale = attempt(
    'scale',
    () => (canvas as {scale?: unknown} | undefined)?.scale,
  );
  const available = [...(session?.active ?? [])];
  const unavailable = [...(session?.unavailable ?? [])];
  const failed = [...(session?.failed ?? [])];
  for (const [name, supports] of [
    [label('可读字号', 'Readable zoom'), canZoom],
    [label('复制', 'Copy'), supportsCardCopy],
    [label('创建副本', 'Duplicate'), supportsCardDuplicate],
  ] as const) {
    const ok = attempt(name, () => supports(canvas));
    if (ok === undefined) failed.push(name);
    else (ok ? available : unavailable).push(name);
  }
  const root = view.containerEl;
  const layer = root.querySelector<HTMLElement>('.canvas');
  const nodeEls = Array.from(
    layer?.querySelectorAll(':scope > .canvas-node') ?? [],
  );
  const cards = nodeEls.filter(
    el => !el.classList.contains('canvas-node-group'),
  );
  return {
    apiVersion,
    scale: typeof scale === 'number' ? scale : undefined,
    available,
    unavailable,
    failed,
    layerTransform: layer?.style.transform || undefined,
    cardsInDom: cards.length,
    cardsUnloaded: cards.filter(el =>
      el.querySelector(
        ':scope > .canvas-node-container > .canvas-node-placeholder',
      ),
    ).length,
    groupsInDom: nodeEls.length - cards.length,
    proportional: layer?.classList.contains('canvas-lod-proportional') ?? false,
  };
}

export default class CanvasLodPlugin extends Plugin {
  private readonly nav = new NestedNavigation();
  private readonly memory = new RecallMemory(this);
  private readonly sessions = new Map<View, CanvasSession>();
  private stopWatchingDrawings?: () => void;
  private readonly drawingButton = new DrawingPreference(this.app, enabled => {
    this.updateDrawingWatch(enabled);
    this.refreshDrawingButtons();
  });
  private directions?: ReturnType<typeof installDirectionMenus>;
  private stopped = false;
  private viewSync?: ViewSync;

  private currentView() {
    // A shortcut or menu may run before the queued workspace notification.
    this.viewSync?.flush();
    const workspace = this.app.workspace;
    const view = workspace.getMostRecentLeaf()?.view;
    return view?.getViewType() === 'canvas' ? view : undefined;
  }

  private registerCanvasCommand(
    id: string,
    name: string,
    action: (view: View) => (() => void) | undefined,
  ) {
    const command: Command = {
      id,
      name,
      checkCallback: checking =>
        attempt(id, () => {
          const view = this.currentView();
          const run = view && action(view);
          if (!run) return false;
          if (!checking) run();
          return true;
        }) ?? false,
    };
    attempt(id, () => this.addCommand(command));
  }

  // A missing language parser must not disable the caret or the rest of
  // Canvas. Resolve each host module independently of the plugin entry point.
  private async loadEditorExtensions() {
    const [view, state, language, commands] = await Promise.allSettled([
      import('@codemirror/view'),
      import('@codemirror/state'),
      import('@codemirror/language'),
      import('@codemirror/commands'),
    ]);
    if (this.stopped) return;
    if (language.status === 'fulfilled')
      attempt('highlight parser', () => setHighlightLanguage(language.value));
    if (view.status !== 'fulfilled') return;
    const {ViewPlugin, EditorView} = view.value;
    if (state.status === 'fulfilled')
      attempt('table history', () =>
        this.registerEditorExtension(
          tableExtension(
            state.value,
            commands.status === 'fulfilled' ? commands.value : undefined,
          ),
        ),
      );
    if (EditorView?.updateListener?.of)
      attempt('table changes', () =>
        this.registerEditorExtension(
          EditorView.updateListener.of(updateCardTables),
        ),
      );
    if (ViewPlugin?.define)
      attempt('editor spacing', () =>
        this.registerEditorExtension(
          ViewPlugin.define(() => ({
            docViewUpdate(editor) {
              flushEditorRows(editor.dom.ownerDocument.documentElement);
            },
          })),
        ),
      );
    attempt('card caret', () => {
      const lifetime = new AbortController();
      this.register(() => lifetime.abort());
      this.registerEditorExtension(cardCaret(view.value, lifetime.signal));
    });
    if (state.status === 'fulfilled' && language.status === 'fulfilled')
      attempt('code block editor', () =>
        this.registerEditorExtension(
          codeEditor(view.value, state.value, language.value),
        ),
      );
    for (const open of this.sessions.keys())
      attempt('active card editor', () =>
        refreshOpenCardEditors(canvasOf(open)),
      );
  }

  onload() {
    this.stopped = false;
    if (BILINGUAL_RELEASE)
      setReleaseLanguage(attempt('language', () => getLanguage()) ?? 'en');
    this.updateDrawingWatch(this.drawingButton.enabled);
    attempt('drawing settings', () =>
      this.addSettingTab(new DrawingSettingsTab(this, this.drawingButton)),
    );
    const openCard = attempt('card links', () => registerLinks(this, this.nav));
    const embeds =
      !!openCard &&
      !!attempt('card embeds', () => installCardEmbeds(this, openCard));
    this.addCommand({
      id: 'recover-comments',
      name: label('恢复评论草稿', 'Recover comment drafts'),
      callback: () => new RecoveryModal(this.app).open(),
    });
    attempt('review sources', () => trackReviewSources(this));
    void this.memory.load();
    void this.loadEditorExtensions();
    this.directions = attempt('line direction menu', () =>
      installDirectionMenus(Menu.prototype, () => {
        new Notice(
          label(
            '无法反转箭头，请检查连线和画布锁定状态。',
            'Cannot reverse the arrow. Check the connection and the canvas lock.',
          ),
        );
      }),
    );
    if (this.directions) this.register(this.directions.destroy);
    attempt('card actions', () =>
      registerCardActions(this, embeds, (menu, board, unchanged) => {
        const view = this.currentView();
        if (!view || canvasOf(view) !== board) return;
        const session = this.sessions.get(view);
        if (!session) return;
        attempt('nested menu', () =>
          session.nested?.menu(menu, false, unchanged),
        );
        const {zen, recall} = session;
        const action = (title: string, icon: string, toggle: () => void) => {
          menu.addItem(item =>
            item
              .setTitle(title)
              .setIcon(icon)
              .onClick(() => {
                if (unchanged() && this.sessions.get(view) === session)
                  toggle();
              }),
          );
        };
        if (zen)
          action(
            zen.active ? label('退出 Zen', 'Exit Zen') : 'Zen',
            'focus',
            () => zen.toggle(),
          );
        if (recall)
          action(
            recall.active
              ? label('结束复习', 'End review')
              : label('复习高亮', 'Review highlights'),
            'book-open-check',
            () => recall.toggle(),
          );
      }),
    );
    const nested = nestedCommands();
    for (const id of Object.keys(nested) as (keyof typeof nested)[])
      this.registerCanvasCommand('nested-' + id, nested[id], view =>
        this.sessions.get(view)?.nested?.action(id),
      );
    this.registerCanvasCommand(
      'zen',
      label('切换 Zen 聚焦模式', 'Toggle Zen focus'),
      view => {
        const zen = this.sessions.get(view)?.zen;
        const board = canvasOf(view) as {selection?: {size: number}};
        return zen && (zen.active || board?.selection?.size)
          ? () => zen.toggle()
          : undefined;
      },
    );
    this.registerCanvasCommand(
      'toggle-comments',
      label('显示或收起评论', 'Toggle comments'),
      view => this.sessions.get(view)?.comments?.toggle,
    );
    this.registerCanvasCommand(
      'active-recall',
      label('原地复习高亮', 'Active Recall: review highlights'),
      view => {
        const recall = this.sessions.get(view)?.recall;
        return recall ? () => recall.toggle() : undefined;
      },
    );
    this.registerCanvasCommand(
      'review-due',
      label('智能复习高亮', 'Active Recall: smart review'),
      view => this.sessions.get(view)?.recall?.smart,
    );
    this.registerCanvasCommand(
      'add-sticky-note',
      label('添加便签', 'Add sticky note'),
      view => {
        const canvas = canvasOf(view);
        return canAddSticky(canvas) ? () => newSticky(canvas) : undefined;
      },
    );
    this.registerCanvasCommand(
      'toggle-ink',
      label('自由批注：在文字或画布上圈画', 'Draw on text or canvas'),
      view => {
        const ink = this.sessions.get(view)?.ink;
        return ink && (() => ink.toggle());
      },
    );
    for (const type of ['arrow', 'line'] as const) {
      this.registerCanvasCommand(
        'draw-' + type,
        type === 'arrow'
          ? label('绘制箭头', 'Draw arrow')
          : label('绘制线段', 'Draw line'),
        view => {
          const lines = this.sessions.get(view)?.lines;
          return lines && (() => lines.toggle(type));
        },
      );
    }
    this.registerCanvasCommand(
      'draw-here',
      label('编辑已有绘图（Excalidraw）', 'Edit existing drawing (Excalidraw)'),
      view => this.sessions.get(view)?.drawings?.action(),
    );
    this.registerCanvasCommand(
      'zoom-to-readable-text',
      label('整体放大到可读字号', 'Zoom to a readable text size'),
      view => {
        const canvas = canvasOf(view);
        return canZoom(canvas)
          ? () => zoomToReadableText(canvas, baseFontPx())
          : undefined;
      },
    );
    attempt('probe', () =>
      this.addCommand({
        id: 'probe-canvas',
        name: label(
          '检查当前画布',
          'Probe the open canvas',
          'Probe the open canvas',
        ),
        callback: () => this.probe(),
      }),
    );

    const workspace = this.app.workspace;
    const views = new ViewSync(() =>
      attempt('canvas views', () => this.syncViews()),
    );
    this.viewSync = views;
    const sync = views.request;
    attempt('layout ready', () =>
      workspace.onLayoutReady(() => {
        sync();
        views.flush();
      }),
    );
    attempt('layout change', () =>
      this.registerEvent(workspace.on('layout-change', sync)),
    );
    attempt('active leaf', () =>
      this.registerEvent(workspace.on('active-leaf-change', sync)),
    );
    attempt('file open', () =>
      this.registerEvent(workspace.on('file-open', sync)),
    );
    attempt('rename navigation', () =>
      this.registerEvent(this.app.vault.on('rename', sync)),
    );
    attempt('theme', () =>
      this.registerEvent(
        workspace.on('css-change', () => {
          cachedBaseFontPx = undefined;
          for (const session of this.sessions.values())
            attempt('typography', () => session.typography?.refresh());
        }),
      ),
    );
  }

  onunload() {
    this.stopped = true;
    this.viewSync?.destroy();
    this.updateDrawingWatch(false);
    for (const session of this.sessions.values()) session.destroy();
    this.sessions.clear();
    this.nav.destroy();
  }

  private updateDrawingWatch(enabled: boolean) {
    if (this.stopWatchingDrawings)
      attempt('drawing cleanup', this.stopWatchingDrawings);
    this.stopWatchingDrawings = undefined;
    if (enabled && !this.stopped)
      this.stopWatchingDrawings = attempt('drawing plugins', () =>
        watchDrawingPlugins(this.app, () => this.refreshDrawingButtons()),
      );
  }

  private refreshDrawingButtons() {
    for (const session of this.sessions.values())
      attempt('Excalidraw button', () =>
        session.drawings?.syncToolbar(this.drawingButton.enabled),
      );
  }

  private syncViews() {
    const workspace = this.app.workspace;
    const active = workspace.getMostRecentLeaf()?.view;
    const open = new Set(workspace.getLeavesOfType('canvas').map(l => l.view));
    for (const [view, session] of this.sessions) {
      if (open.has(view)) {
        if (view !== active) session.recall?.stop();
        continue;
      }
      this.sessions.delete(view);
      session.destroy();
    }
    for (const view of open) {
      attempt('canvas view', () => {
        const host = getHost(view);
        const session = this.sessions.get(view);
        if (session?.matches(host)) {
          session.retryMissing();
          session.comments?.sync();
          session.nested?.sync();
          return;
        }
        this.sessions.delete(view);
        session?.destroy();
        if (host.layer || host.canvas)
          this.sessions.set(
            view,
            new CanvasSession(
              this.app,
              view,
              host,
              this.memory,
              this.nav,
              this.directions,
            ),
          );
      });
    }
    if (this.drawingButton.enabled) this.refreshDrawingButtons();
  }

  private probe() {
    const view = this.currentView();
    if (!view) {
      new Notice(
        this.manifest.name +
          label(' · 请先打开画布。', ' · Open a canvas first.'),
      );
      return;
    }
    const text = formatProbe(collectProbe(view, this.sessions.get(view)));
    const modal = new Modal(this.app);
    modal.setTitle(label('画布检查报告', 'Canvas diagnostics'));
    const report = modal.contentEl.createDiv({
      cls: 'canvas-lod-probe-report',
      text,
    });
    const controls = modal.contentEl.createDiv({
      cls: 'modal-button-container',
    });
    const copy = controls.createEl('button', {
      cls: 'mod-cta',
      text: label('复制报告', 'Copy report'),
    });
    copy.addEventListener('click', () => {
      void copyReport();
    });
    async function copyReport() {
      try {
        await report.win.navigator.clipboard.writeText(text);
        modal.close();
        new Notice(label('报告已复制', 'Report copied'));
      } catch {
        new Notice(
          label(
            '无法访问剪贴板，请手动复制报告。',
            'Select the report and copy it manually.',
          ),
        );
      }
    }
    modal.open();
  }
}
