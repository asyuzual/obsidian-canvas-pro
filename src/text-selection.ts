import type {Editor} from 'obsidian';
import {Notice} from 'obsidian';
import {iconButton} from './tool-button';
import {addExcerpt} from './excerpt';
import {label} from './language';
import {attempt} from './lifecycle';
import {installMarginPanel} from './margin-panel';
import {highlightChange} from './highlight';

export interface Source {
  id: string;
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
  view?: {file: unknown};
  deselectAll(): void;
}

/** Position in screen pixels, outside Canvas's scaled layer and clipped editor. */
function position(
  host: HTMLElement,
  bar: HTMLElement,
  frame: HTMLIFrameElement,
  range: Range,
) {
  const bounds = host.getBoundingClientRect();
  const box = frame.getBoundingClientRect();
  const scaleX = box.width / frame.offsetWidth;
  const scaleY = box.height / frame.offsetHeight;
  if (!scaleX || !scaleY) return false;
  const rows = Array.from(range.getClientRects());
  const visible = rows.find(
    r =>
      r.width &&
      r.height &&
      r.top >= 0 &&
      r.top * scaleY + box.top >= bounds.top &&
      r.top * scaleY + box.top < Math.min(bounds.bottom, box.bottom),
  );
  if (!visible) return false;
  const left =
    box.left + (visible.left + visible.width / 2) * scaleX - bounds.left;
  const top = box.top + visible.top * scaleY - bounds.top;
  if (left < 0 || left > bounds.width) return false;
  if (!bar.isConnected) host.appendChild(bar);
  const x = Math.min(
    bounds.width - bar.offsetWidth - 6,
    Math.max(6, left - bar.offsetWidth / 2),
  );
  const above = top - bar.offsetHeight - 8;
  const below =
    box.top +
    (rows[rows.length - 1]?.bottom ?? visible.bottom) * scaleY -
    bounds.top +
    8;
  const y =
    above >= 5 ? above : Math.min(below, bounds.height - bar.offsetHeight - 5);
  bar.style.left = Math.round(x) + 'px';
  bar.style.top = Math.round(y) + 'px';
  return true;
}

export function installTextTools(canvas: unknown) {
  const board = canvas as TextBoard;
  const host = board?.wrapperEl;
  const win = host?.ownerDocument.defaultView;
  if (!win || !board.nodes?.get || !board.canvasEl || !board.selection)
    return null;
  const margins = installMarginPanel(board);
  let pending = 0;
  const bar = host.ownerDocument.createElement('div');
  bar.className = 'canvas-lod-selection-tools';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', label('所选文字', 'Selected text'));
  type Action = 'highlight' | 'excerpt' | 'comment';
  let current:
    {source: Source; editor: Editor; text: string; file: unknown} | undefined;

  function hide() {
    current = undefined;
    bar.remove();
  }
  function apply(action: Action) {
    if (!current) return;
    const {source, editor, text, file} = current;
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
      const first = editor.getCursor('from');
      const last = editor.getCursor('to');
      const change = highlightChange(
        editor.getLine(first.line),
        first.ch,
        editor.getLine(last.line),
        last.ch,
        text,
      );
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
      if (action === 'comment') margins.create(source, text.trim());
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
    ['comment', 'message-square-plus', label('添加边注', 'Add margin note')],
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
      if (bar.contains(host.ownerDocument.activeElement)) return;
      const sel = doc!.getSelection();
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
        range.startContainer.parentElement?.closest('.cm-content');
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
      current = {source, editor, text, file: board.view?.file};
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
    for (const type of ['pointerup', 'pointercancel', 'keyup'])
      doc.addEventListener(
        type,
        () => {
          dragging = false;
          queue();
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
    const observer = new win.MutationObserver(() => {
      if (current) queue();
    });
    const style = {attributes: true, attributeFilter: ['style']};
    observer.observe(board.canvasEl, style);
    observer.observe(node, style);
    queue();
    return () => {
      events.abort();
      win.cancelAnimationFrame(scheduled);
      observer.disconnect();
      if (current?.source.nodeEl === node) hide();
    };
  }
  return {
    attach,
    mark: margins.mark,
    destroy() {
      hide();
      win.cancelAnimationFrame(pending);
      margins.destroy();
    },
  };
}
