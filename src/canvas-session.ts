import {installDrawingToolbar} from './line-toolbar';
import {CanvasLines, supportsLines} from './canvas-lines';
import {embedControls, refreshCardEmbeds} from './card-embed';
import {installCloneGuard} from './card-links';
import {Notice, Platform, type App, type FileView, type View} from 'obsidian';
import {CanvasDrawings, supportsDrawing} from './canvas-drawing';
import {CanvasInk, supportsInk} from './canvas-ink';
import {InitialCards, onCanvasImport, watchMarginNotes} from './canvas-import';
import {installCardTables} from './card-tables';
import {installCardBorders} from './card-borders';
import {installCodePreview} from './code-preview';
import {installColorMenu} from './color-menu';
import {installSelectionTools} from './card-menu';
import type {installDirectionMenus} from './direction-menu';
import {installEdgeDisplay} from './edge-display';
import {installStickyTool} from './sticky-tool';
import {label} from './language';
import {attempt, Cleanup, Features} from './lifecycle';
import {watchCardCaret} from './card-caret';
import {clearRowLayout, syncRowLayout, watchEditorRows} from './editor-rows';
import {clearHighlightJoins, syncHighlightJoins} from './highlight-joins';
import {isNativeCanvas, keepNativeContent} from './native-zoom';
import {installNested} from './nested-canvas';
import type {NestedNavigation} from './nested-navigation';
import {installPinchZoom} from './pinch-zoom';
import {CardEditors} from './card-editors';
import {CardTypography} from './reading-size';
import {installRecall} from './recall';
import type {RecallMemory} from './recall-memory';
import {installTextTools} from './text-selection';
import {installZen} from './zen';

export function canvasOf(view: View) {
  return attempt('canvas', () => (view as View & {canvas?: unknown}).canvas);
}

/** A view may survive replacement of its board or DOM. Capture identity
 * separately from capability checks, so a broken getter only affects its user. */
export function getHost(view: View) {
  const canvas = canvasOf(view);
  const board = canvas as
    | {
        canvasEl?: HTMLElement;
        wrapperEl?: HTMLElement;
        cardMenuEl?: HTMLElement;
      }
    | undefined;
  const layer =
    attempt('canvas layer', () =>
      view.containerEl.querySelector<HTMLElement>('.canvas'),
    ) ?? attempt('canvasEl', () => board?.canvasEl);
  const wrapper = attempt('wrapperEl', () => board?.wrapperEl);
  const menu = attempt('cardMenuEl', () => board?.cardMenuEl);
  return {canvas, layer, wrapper, menu};
}

type Host = ReturnType<typeof getHost>;

// Share the row observer while keeping each renderer independent.
function attachRows(root: HTMLElement) {
  const cleanup = new Cleanup();
  cleanup.add(() => clearRowLayout(root));
  cleanup.add(() => clearHighlightJoins(root));
  const stop = attempt('editor rows', () =>
    watchEditorRows(root, row => {
      attempt('line layout', () => syncRowLayout(row));
      attempt('highlight joins', () => syncHighlightJoins(row));
    }),
  );
  if (stop) cleanup.add(stop);
  return () => cleanup.dispose();
}

export class CanvasSession extends Features {
  nested?: ReturnType<typeof installNested>;
  ink?: CanvasInk;
  lines?: CanvasLines;
  drawings?: CanvasDrawings;
  typography?: CardTypography;
  recall?: ReturnType<typeof installRecall>;
  zen?: ReturnType<typeof installZen>;
  comments?: NonNullable<ReturnType<typeof installTextTools>>['comments'];

  constructor(
    app: App,
    view: View,
    private readonly host: Host,
    memory: RecallMemory,
    nav: NestedNavigation,
    directions?: ReturnType<typeof installDirectionMenus>,
  ) {
    super();
    const {canvas, layer} = host;
    this.mount(label('卡片嵌入控件', 'Card embed controls'), () =>
      layer ? embedControls(layer) : null,
    );
    this.mount(label('同步引用卡片', 'Refresh embedded cards'), () => {
      if (!canvas || typeof canvas !== 'object') return null;
      return onCanvasImport(canvas, () =>
        refreshCardEmbeds(app, (view as FileView).file?.path),
      );
    });
    this.mount(label('卡片链接副本', 'Card link copies'), () =>
      installCloneGuard(canvas),
    );
    this.mount(label('等比缩放', 'Zoom'), () =>
      isNativeCanvas(canvas) ? keepNativeContent(canvas) : null,
    );
    this.mount(label('连线', 'Edges'), () =>
      layer ? installEdgeDisplay(layer) : null,
    );
    this.mount(
      label('反转箭头', 'Reverse arrow'),
      () => directions?.mount(canvas) ?? null,
    );
    this.mount(label('代码块高亮', 'Code highlighting'), () =>
      host.wrapper ? installCodePreview(host.wrapper) : null,
    );
    let textTools: ReturnType<typeof installTextTools>;
    this.mount(label('选中文字', 'Text selection'), () => {
      textTools = installTextTools(canvas, app);
      this.comments = textTools?.comments;
      return textTools;
    });
    const initial = new InitialCards();
    let tables: ReturnType<typeof installCardTables>;
    this.mount(label('表格', 'Tables'), () => {
      tables = installCardTables(canvas, initial);
      return tables;
    });
    this.mount(label('排版', 'Typography'), () => {
      if (!layer) return null;
      this.typography = new CardTypography(layer);
      return this.typography;
    });
    let pinch: ReturnType<typeof installPinchZoom>;
    if (Platform.isMacOS && Platform.isDesktop && host.wrapper) {
      const wrapper = host.wrapper;
      this.mount(label('触控板缩放', 'Pinch zoom'), () => {
        pinch = installPinchZoom(canvas, wrapper);
        return pinch;
      });
    }
    this.mount(label('卡片编辑器', 'Card editors'), () => {
      if (!layer) return null;
      return new CardEditors(layer, {
        pinch: ({root, frame}) => pinch?.attach(root, frame),
        typography: ({node, root}) => this.typography?.attach(node, root),
        diagrams: ({root}) => installCodePreview(root, true),
        caret: ({root}) => watchCardCaret(layer, root),
        selection: ({node, frame}) => textTools?.attach(node, frame),
        tables: ({node, frame}) => tables?.attach(node, frame),
        rows: ({root}) => attachRows(root),
      });
    });
    this.mount(label('评论标记', 'Comment markers'), () =>
      textTools ? watchMarginNotes(canvas, textTools.mark, initial) : null,
    );
    this.mount(label('评论栏', 'Comments'), () => {
      const canvasView = view as FileView;
      if (!this.comments || typeof canvasView.addAction !== 'function')
        return null;
      const action = canvasView.addAction(
        'messages-square',
        label('显示或收起评论', 'Toggle comments'),
        this.comments.toggle,
      );
      return () => action.remove();
    });
    let toolbar: ReturnType<typeof installSelectionTools>;
    this.mount(label('卡片边框和背景', 'Card borders and backgrounds'), () =>
      installCardBorders(canvas, () => toolbar?.refresh(), initial),
    );
    attempt('card previews', () => initial.flush());
    this.mount('Zen', () => {
      this.zen = installZen(canvas, host.wrapper);
      toolbar?.refresh();
      return this.zen;
    });
    this.mount(label('选区工具栏', 'Selection toolbar'), () => {
      toolbar = installSelectionTools(
        canvas,
        host.wrapper,
        () => this.zen,
        () => this.nested?.pinTool(),
      );
      return toolbar;
    });
    this.mount(label('最近使用的颜色', 'Recent colors'), () =>
      installColorMenu(canvas, app),
    );
    this.mount(label('便签', 'Sticky notes'), () =>
      installStickyTool(canvas, host.menu),
    );
    let drawingBar: ReturnType<typeof installDrawingToolbar> | undefined;
    const connectTools = () => {
      if (this.lines && this.ink) this.lines.connectInk(this.ink);
      attempt('drawing tools', () => drawingBar?.connect(this.ink, this.lines));
    };
    this.mount(label('批注', 'Ink'), () => {
      if (!supportsInk(canvas)) return null;
      this.ink = new CanvasInk(canvas, message => new Notice(message));
      connectTools();
      return this.ink;
    });
    this.mount(label('箭头和线段', 'Arrows and lines'), () => {
      if (!supportsLines(canvas)) return null;
      this.lines = new CanvasLines(canvas, message => new Notice(message));
      connectTools();
      return this.lines;
    });
    this.mount(label('绘图工具栏', 'Drawing toolbar'), () => {
      if (!host.wrapper || (!this.ink && !this.lines)) return null;
      drawingBar = installDrawingToolbar(
        app,
        host.wrapper,
        host.menu,
        this.ink,
        this.lines,
      );
      return drawingBar;
    });
    this.mount(label('Excalidraw 绘图', 'Excalidraw drawings'), () => {
      if (!supportsDrawing(canvas)) return null;
      this.drawings = new CanvasDrawings(app, view as FileView, canvas);
      return this.drawings;
    });
    this.mount(label('原地复习', 'Active Recall'), () => {
      this.recall = installRecall(canvas, memory, app);
      return this.recall;
    });
    this.mount(label('子画布', 'Child canvases'), () => {
      this.nested = installNested(app, view, canvas, nav, () =>
        toolbar?.refresh(),
      );
      toolbar?.refresh();
      return this.nested;
    });
  }

  matches({canvas, layer, wrapper, menu}: Host) {
    const previous = this.host;
    return (
      canvas === previous.canvas &&
      layer === previous.layer &&
      wrapper === previous.wrapper &&
      menu === previous.menu
    );
  }
}
