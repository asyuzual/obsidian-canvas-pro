import {Notice} from 'obsidian';
import {label} from './language';
import {getMarginNotes, saveMarginNote, type MarginNote} from './margin-notes';
import {iconButton} from './tool-button';
import type {TextBoard, Source} from './text-selection';

/** Keep comments local to the card. Even a file card stores its margin
 * notes on the canvas, never inside the linked Markdown file. */
export function installMarginPanel(board: TextBoard) {
  const host = board.wrapperEl;
  const doc = host.ownerDocument;
  const markers = new WeakMap<HTMLElement, HTMLElement>();
  let close: (() => void) | undefined;

  function mark(id: string, stored: unknown) {
    const source = board.nodes.get(id);
    if (!source?.nodeEl) return;
    const old = markers.get(source.nodeEl);
    const show = Array.isArray(stored) && stored.length;
    if (show && old?.parentElement === source.nodeEl) return;
    old?.remove();
    if (old) markers.delete(source.nodeEl);
    if (!show) return;
    const el = iconButton(
      source.nodeEl,
      'message-square-text',
      label('查看边注', 'View margin notes'),
      () => {
        if (source.isEditing || board.nodes.get(id) !== source) return;
        const notes = getMarginNotes(source);
        if (notes.length) open(source, notes, 0);
      },
    );
    el.classList.add('canvas-lod-margin-marker');
    markers.set(source.nodeEl, el);
  }

  function open(
    source: Source,
    notes: MarginNote[],
    index: number,
    fresh = false,
  ) {
    // A failed click-away save leaves the previous draft open.
    if (close || !notes[index]) return;
    const file = board.view?.file;
    const note = notes[index];
    const panel = host.createDiv({
      cls: 'canvas-lod-margin-panel',
      attr: {role: 'dialog', 'aria-label': label('边注', 'Margin note')},
    });
    const events = new doc.defaultView!.AbortController();
    close = () => {
      events.abort();
      panel.remove();
      close = undefined;
    };
    const finish = () => {
      close?.();
      host.focus({preventScroll: true});
    };
    panel.createDiv({cls: 'canvas-lod-margin-quote', text: note.quote});
    const input = panel.createEl('textarea', {
      attr: {'aria-label': label('边注内容', 'Margin note text'), rows: '3'},
    });
    input.value = note.text;
    input.readOnly = board.readonly;
    const actions = panel.createDiv({cls: 'canvas-lod-margin-actions'});
    const save = (remove = false) => {
      if (!remove && (input.value === note.text || !input.value.trim()))
        return true;
      if (
        file !== board.view?.file ||
        board.nodes.get(source.id) !== source ||
        !saveMarginNote(
          board,
          source.id,
          {
            ...note,
            text: remove ? '' : input.value,
          },
          fresh ? undefined : note,
        )
      ) {
        new Notice(
          label(
            '边注未保存，内容可能已变更或画布已锁定。关闭前请复制草稿。',
            'The note may have changed or the canvas may be locked. Copy your draft before closing.',
          ),
        );
        return false;
      }
      mark(source.id, getMarginNotes(source));
      return true;
    };
    const accept = () => {
      if (save()) finish();
    };
    if (!fresh && notes.length > 1) {
      function move(delta: number) {
        if (!save()) return;
        const latest = getMarginNotes(source);
        const at = latest.findIndex(n => n.id === note.id);
        close?.();
        if (!latest.length) return;
        open(
          source,
          latest,
          at < 0 ? 0 : (at + delta + latest.length) % latest.length,
        );
      }
      iconButton(
        actions,
        'chevron-left',
        label('上一条', 'Previous note'),
        () => move(-1),
      );
      iconButton(actions, 'chevron-right', label('下一条', 'Next note'), () =>
        move(1),
      );
    }
    if (!fresh && !board.readonly)
      iconButton(
        actions,
        'trash-2',
        label('删除边注', 'Delete margin note'),
        () => {
          if (save(true)) finish();
        },
      ).dataset.cifMargin = 'delete';
    iconButton(
      actions,
      'x',
      label('关闭 (Esc)', 'Close (Esc)'),
      finish,
    ).dataset.cifMargin = 'cancel';
    if (!board.readonly)
      iconButton(
        actions,
        'check',
        label('保存边注', 'Save margin note'),
        accept,
      ).dataset.cifMargin = 'save';
    for (const type of [
      'pointerdown',
      'mousedown',
      'click',
      'dblclick',
      'contextmenu',
      'wheel',
    ])
      panel.addEventListener(type, e => e.stopPropagation());
    panel.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') finish();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) accept();
    });
    doc.addEventListener(
      'pointerdown',
      e => {
        if (panel.contains(e.target as Node)) return;
        if (save()) return close?.();
        e.preventDefault();
        e.stopImmediatePropagation();
        input.focus({preventScroll: true});
      },
      {capture: true, signal: events.signal},
    );
    const anchor = source.nodeEl.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    const right = anchor.right - bounds.left + 12;
    const left = anchor.left - bounds.left - panel.offsetWidth - 12;
    const x =
      right + panel.offsetWidth < bounds.width - 6
        ? right
        : left >= 6
          ? left
          : bounds.width - panel.offsetWidth - 8;
    const y = Math.max(
      8,
      Math.min(anchor.top - bounds.top, bounds.height - panel.offsetHeight - 8),
    );
    panel.style.left = Math.round(x) + 'px';
    panel.style.top = Math.round(y) + 'px';
    input.focus({preventScroll: true});
  }
  return {
    mark,
    create(source: Source, quote: string) {
      open(source, [{id: crypto.randomUUID(), quote, text: ''}], 0, true);
    },
    destroy() {
      close?.();
      for (const {nodeEl} of board.nodes.values())
        markers.get(nodeEl)?.remove();
    },
  };
}
