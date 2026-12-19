import type {EditorView} from '@codemirror/view';
import type {App, Editor} from 'obsidian';
import {Notice} from 'obsidian';
import {iconButton} from './tool-button';
import {addExcerpt} from './excerpt';
import {label} from './language';
import {attempt} from './lifecycle';
import {installMarginPanel} from './margin-panel';
import {marginAnchor} from './margin-anchor';
import {editorHighlight, highlightCell} from './highlight';
import {selectionPosition, visibleSelection} from './selection-position';

export interface Source {
  id: string;
  getBBox?(): {minX: number; minY: number; maxX: number; maxY: number};
  nodeEl: HTMLElement;
  isEditing?: boolean;
  child?: {editor?: Editor & {cm?: {state?: {readOnly?: boolean}}}};
}
export interface TextBoard {
  readonly: boolean;
  selection: ReadonlySet<Source>;
  nodes: ReadonlyMap<string, Source>;
  canvasEl: HTMLElement;
  wrapperEl: HTMLElement;
  view?: {file: unknown; onResize?(): void};
  panIntoView?(box: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }): void;
  requestFrame?(): void;
  deselectAll(): void;
}

// The native menu container is a zero-size positioning anchor. Measure
// its visible row, and never query inside the canvas's card tree.
function controls(host: HTMLElement) {
  const result: HTMLElement[] = [];
  for (const child of Array.from(host.children)) {
    if (child.classList.contains('canvas-menu-container')) {
      const menu = child.querySelector<HTMLElement>(':scope > .canvas-menu');
      if (menu) result.push(menu);
    } else if (
      child.matches('.canvas-lod-crumbs, .canvas-card-menu, .canvas-controls')
    ) {
      result.push(child as HTMLElement);
    }
  }
  return result;
}

function position(
  host: HTMLElement,
  bar: HTMLElement,
  frame: HTMLIFrameElement,
  range: Range,
) {
  const bounds = host.getBoundingClientRect();
  const box = frame.getBoundingClientRect();
  if (!frame.offsetWidth || !frame.offsetHeight) return false;
  const text = visibleSelection(
    range.getClientRects(),
    box,
    bounds,
    box.width / frame.offsetWidth,
    box.height / frame.offsetHeight,
  );
  if (!text) return false;
  if (!bar.isConnected) host.appendChild(bar);
  const win = host.ownerDocument.defaultView!;
  const obstacles = [];
  for (const el of controls(host)) {
    const rect = el.getBoundingClientRect();
    if (
      rect.width &&
      rect.height &&
      win.getComputedStyle(el).visibility === 'visible'
    )
      obstacles.push(rect);
  }
  const size = bar.getBoundingClientRect();
  const free = selectionPosition(bounds, size, text, obstacles);
  // In a pane too small for both toolbars, yield only while text actions
  // are open. Opacity leaves menu geometry available on the next refresh.
  host.classList.toggle('canvas-lod-tools-crowded', !free);
  const pos = free ?? selectionPosition(bounds, size, text, [])!;
  bar.style.left = Math.round(pos.left) + 'px';
  bar.style.top = Math.round(pos.top) + 'px';
  return true;
}

export function installTextTools(canvas: unknown, app?: App) {
  const board = canvas as TextBoard;
  const host = board?.wrapperEl;
  const win = host?.ownerDocument.defaultView;
  if (!win || !board.nodes?.get || !board.canvasEl || !board.selection)
    return null;
  const margins = installMarginPanel(board, app);
  let pending = 0;
  const bar = createDiv({
    cls: 'canvas-lod-selection-tools',
    attr: {role: 'group', 'aria-label': label('所选文字', 'Selected text')},
  });
  type Action = 'highlight' | 'excerpt' | 'comment';
  let current:
    | {
        source: Source;
        editor: Editor;
        text: string;
        file: unknown;
        cell?: HTMLElement;
      }
    | undefined;

  function hide() {
    current = undefined;
    host.classList.remove('canvas-lod-tools-crowded');
    bar.remove();
  }
  function apply(action: Action) {
    if (!current) return;
    const {source, editor, text, file, cell} = current;
    hide();
    if (
      board.readonly ||
      file !== board.view?.file ||
      board.nodes.get(source.id) !== source ||
      !source.isEditing ||
      source.child?.editor !== editor ||
      source.child.editor.cm?.state?.readOnly ||
      editor.getSelection() !== text ||
      !board.selection.has(source) ||
      editor.listSelections().length !== 1
    )
      return;
    if (action === 'highlight') {
      if (cell) {
        const outer = source.child.editor.cm as EditorView | undefined;
        const host = outer?.constructor as typeof EditorView | undefined;
        const inner =
          cell.isConnected &&
          outer?.dom.contains(cell) &&
          host?.findFromDOM?.(cell);
        if (
          inner &&
          inner !== outer &&
          inner.contentDOM === cell &&
          highlightCell(inner, text)
        )
          return;
        new Notice(
          label(
            '请选择同一单元格中的普通文字或完整高亮。',
            'Select plain text or a complete highlight in one cell.',
          ),
        );
        return;
      }
      const first = editor.getCursor('from');
      const last = editor.getCursor('to');
      const change = editorHighlight(editor, first, last, text);
      editor.focus();
      if (!change) {
        new Notice(
          label(
            '请选择完整的高亮或普通文字。',
            'Select a whole highlight or unmarked text.',
          ),
        );
        return;
      }
      const from = {line: first.line, ch: change.start};
      const end = editor.posToOffset(from) + change.text.length;
      editor.replaceRange(change.text, from, {line: last.line, ch: change.end});
      editor.setCursor(editor.offsetToPos(end));
      return;
    }
    // Finish the native editor before setting card metadata or taking an
    // undo snapshot. The selection change leaves the current Zen area intact.
    function commentAnchor() {
      if (cell) {
        const outer = source.child?.editor?.cm as EditorView | undefined;
        const inner = (
          outer?.constructor as typeof EditorView | undefined
        )?.findFromDOM?.(cell);
        const td = cell.closest<HTMLTableCellElement>('td,th');
        if (td && inner && inner !== outer && inner.contentDOM === cell) {
          const {doc, selection} = inner.state;
          const {from, to} = selection.main;
          if (!selection.main.empty)
            return marginAnchor(doc.toString(), from, to, td);
        }
      }
      return marginAnchor(
        editor.getValue(),
        editor.posToOffset(editor.getCursor('from')),
        editor.posToOffset(editor.getCursor('to')),
      );
    }
    const anchor =
      action === 'comment'
        ? attempt('margin anchor', commentAnchor)
        : undefined;
    board.deselectAll();
    host.focus({preventScroll: true});
    // Canvas releases its editing flag on the next render.
    const finish = () => {
      pending = 0;
      if (
        !host.isConnected ||
        board.readonly ||
        board.selection.size ||
        file !== board.view?.file ||
        board.nodes.get(source.id) !== source ||
        source.isEditing
      )
        return;
      if (action === 'comment') margins.create(source, text.trim(), anchor);
      else if (!addExcerpt(board, source.id, text.trim())) {
        new Notice(
          label(
            '摘录未完成，请检查画布。',
            'Check the canvas for an incomplete excerpt.',
          ),
        );
      }
    };
    pending = win!.requestAnimationFrame(() =>
      attempt('selected text', finish),
    );
  }

  for (const [action, icon, name] of [
    ['highlight', 'highlighter', label('切换高亮', 'Toggle highlight')],
    ['excerpt', 'quote', label('摘录为关联卡片', 'Create linked quote card')],
    ['comment', 'message-square-plus', label('添加评论', 'Comment')],
  ] as const) {
    const button = iconButton(bar, icon, name, () =>
      attempt(action, () => apply(action)),
    );
    button.dataset.cifSelection = action;
  }
  bar.addEventListener('keydown', e => {
    if (e.key === 'Escape' && current) {
      e.stopPropagation();
      e.preventDefault();
      const {editor} = current;
      hide();
      editor.focus();
    }
  });
  for (const type of ['mousedown', 'dblclick', 'contextmenu'])
    bar.addEventListener(type, e => e.stopPropagation());

  function attach(node: HTMLElement, frame: HTMLIFrameElement) {
    const doc = frame.contentDocument;
    if (!doc || !win) return;
    const events = new win.AbortController();
    const {signal} = events;
    let scheduled = 0;
    let dragging = false;
    function refresh() {
      scheduled = 0;
      const sel = doc!.getSelection();
      if (bar.contains(host.ownerDocument.activeElement)) {
        if (current?.source.nodeEl === node && sel?.rangeCount === 1)
          position(host, bar, frame, sel.getRangeAt(0));
        return;
      }
      if (
        dragging ||
        board.readonly ||
        host.ownerDocument.activeElement !== frame ||
        !sel ||
        sel.isCollapsed ||
        sel.rangeCount !== 1 ||
        board.canvasEl.classList.contains('canvas-lod-recalling') ||
        host.classList.contains('canvas-lod-inking')
      )
        return hide();
      const range = sel.getRangeAt(0);
      const content =
        range.startContainer.parentElement?.closest<HTMLElement>('.cm-content');
      if (
        !content?.contains(range.endContainer) ||
        content.closest('.internal-embed')
      )
        return hide();
      const source = Array.from(board.selection).find(
        item => item.nodeEl === node,
      );
      const editor = source?.child?.editor;
      if (
        !source?.isEditing ||
        !editor ||
        editor.cm?.state?.readOnly ||
        editor.listSelections().length !== 1
      )
        return hide();
      const text = editor.getSelection();
      if (!text.trim() || !position(host, bar, frame, range)) return hide();
      const cell = content.closest('table.table-editor .table-cell-wrapper')
        ? content
        : undefined;
      current = {source, editor, text, file: board.view?.file, cell};
    }
    const queue = () => {
      if (!scheduled && !signal.aborted)
        scheduled = win.requestAnimationFrame(() =>
          attempt('text selection', refresh),
        );
    };
    doc.addEventListener(
      'pointerdown',
      () => {
        dragging = true;
        hide();
      },
      {signal, capture: true},
    );
    for (const type of ['pointerup', 'pointercancel'])
      doc.addEventListener(
        type,
        () => {
          dragging = false;
          queue();
        },
        {signal, capture: true},
      );
    doc.addEventListener(
      'keyup',
      e => {
        // Escape can return focus from the toolbar before keyup reaches the editor.
        if (e.key !== 'Escape') queue();
      },
      {signal, capture: true},
    );
    doc.addEventListener('selectionchange', queue, {signal});
    doc.addEventListener('scroll', queue, {signal, capture: true});
    doc.addEventListener(
      'keydown',
      event => {
        if (event.key === 'F10' && event.altKey && current) {
          event.preventDefault();
          bar.querySelector('button')?.focus({preventScroll: true});
        }
      },
      {signal, capture: true},
    );
    host.ownerDocument.addEventListener(
      'pointerdown',
      e => {
        if (!bar.contains(e.target as Node)) hide();
      },
      {signal, capture: true},
    );
    win.addEventListener('resize', queue, {signal});
    const reposition = () => {
      if (current?.source.nodeEl === node) queue();
    };
    const resize = win.ResizeObserver && new win.ResizeObserver(reposition);
    const observer = new win.MutationObserver(records => {
      if (records.some(r => r.type === 'childList')) watchLayout();
      reposition();
    });
    const geometry = {attributes: true, attributeFilter: ['style', 'class']};
    let watched: HTMLElement[] | undefined;
    function watchLayout() {
      const next = controls(host);
      if (
        watched?.length === next.length &&
        next.every((el, i) => el === watched?.[i])
      )
        return;
      watched = next;
      observer.disconnect();
      resize?.disconnect();
      observer.observe(board.canvasEl, geometry);
      observer.observe(node, geometry);
      observer.observe(host, {childList: true});
      resize?.observe(host);
      for (const el of watched) {
        resize?.observe(el);
        if (el.parentElement !== host && el.parentElement)
          observer.observe(el.parentElement, {...geometry, childList: true});
      }
    }
    watchLayout();
    queue();
    return () => {
      events.abort();
      win.cancelAnimationFrame(scheduled);
      observer.disconnect();
      resize?.disconnect();
      if (current?.source.nodeEl === node) hide();
    };
  }
  return {
    attach,
    mark: margins.mark,
    comments: margins,
    destroy() {
      hide();
      win.cancelAnimationFrame(pending);
      margins.destroy();
    },
  };
}
