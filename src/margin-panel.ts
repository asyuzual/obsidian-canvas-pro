import {Notice, Scope, type App} from 'obsidian';
import {label} from './language';
import {attempt} from './lifecycle';
import {marginLive, type MarginDraft} from './margin-live';
import {getMarginNotes, saveMarginNote, type MarginNote} from './margin-notes';
import {iconButton} from './tool-button';
import type {TextBoard, Source} from './text-selection';

function openDraft(
  app: App | undefined,
  panel: HTMLElement,
  source: Source,
  text: string,
  locked: boolean,
): MarginDraft {
  const name = label('边注内容', 'Margin note text');
  const container = panel.createDiv({cls: 'canvas-lod-margin-editor'});
  const live =
    app &&
    attempt('margin live preview', () =>
      marginLive(app, source.child, container, text, locked, name),
    );
  if (live) return live;
  // A different host version or an unloaded card must not prevent edits.
  container.remove();
  const input = panel.createEl('textarea', {
    attr: {'aria-label': name, rows: '5'},
  });
  input.value = text;
  input.readOnly = locked;
  return {
    read: () => input.value,
    focus: () => input.focus({preventScroll: true}),
    destroy: () => input.remove(),
  };
}

/** Keep comments local to the card. Even a file card stores its margin
 * notes on the canvas, never inside the linked Markdown file. */
export function installMarginPanel(board: TextBoard, app?: App) {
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
    let resize: ResizeObserver | undefined;
    close = () => {
      events.abort();
      resize?.disconnect();
      panel.remove();
      close = undefined;
    };
    const finish = () => {
      close?.();
      host.focus({preventScroll: true});
    };
    const head = panel.createDiv({cls: 'canvas-lod-margin-head'});
    const quote = head.createDiv({
      cls: 'canvas-lod-margin-quote',
      text: note.quote,
    });
    const more = iconButton(
      head,
      'chevron-down',
      label('展开或收起引文', 'Expand or collapse quote'),
      () => {
        const expanded = quote.classList.toggle('is-expanded');
        more.setAttribute('aria-expanded', String(expanded));
      },
    );
    more.setAttribute('aria-expanded', 'false');
    more.hidden = true;
    const input = openDraft(app, panel, source, note.text, board.readonly);
    events.signal.addEventListener('abort', () => {
      attempt('close margin editor', input.destroy);
    });
    const actions = panel.createDiv({cls: 'canvas-lod-margin-actions'});
    const save = (remove = false) => {
      const text = remove ? '' : attempt('read margin draft', input.read);
      if (!remove && (text === note.text || text?.trim() === '')) return true;
      if (
        typeof text !== 'string' ||
        file !== board.view?.file ||
        board.nodes.get(source.id) !== source ||
        !saveMarginNote(
          board,
          source.id,
          {...note, text},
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
    // Obsidian can intercept Mod+Enter before the event reaches the editor.
    // Limit our binding to this dialog and release it even on plugin unload.
    if (app?.keymap && Scope) {
      const scope = new Scope(app.scope);
      let active = false;
      scope.register(['Mod'], 'Enter', e => {
        if (!panel.contains(e.target as Node)) return;
        if (!e.isComposing) accept();
        return false;
      });
      const pop = () => {
        if (active) app.keymap.popScope(scope);
        active = false;
      };
      const push = () => {
        if (!active) app.keymap.pushScope(scope);
        active = true;
      };
      panel.addEventListener('focusin', push, {signal: events.signal});
      panel.addEventListener('focusout', pop, {signal: events.signal});
      events.signal.addEventListener('abort', pop);
      if (panel.contains(doc.activeElement)) push();
    }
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
      actions.createSpan({
        cls: 'canvas-lod-margin-count',
        text: index + 1 + ' / ' + notes.length,
      });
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
      'copy',
      'cut',
      'paste',
      'drop',
      'dragstart',
    ])
      panel.addEventListener(type, e => e.stopPropagation());
    panel.addEventListener('keydown', e => e.stopPropagation());
    // Intercept panel actions before the embedded editor can change modes.
    panel.addEventListener(
      'keydown',
      e => {
        if (e.isComposing || e.defaultPrevented) return;
        const cancel = e.key === 'Escape';
        if (!cancel && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return;
        if (
          cancel &&
          doc.querySelector('.suggestion-container:not(.is-hidden)')
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        if (cancel) finish();
        else accept();
      },
      true,
    );
    doc.addEventListener(
      'pointerdown',
      e => {
        if (panel.contains(e.target as Node)) return;
        // Native link suggestions and context menus live outside the editor.
        if (
          e.target instanceof doc.defaultView!.Element &&
          e.target.closest('.suggestion-container, .menu')
        )
          return;
        if (save()) return close?.();
        e.preventDefault();
        e.stopImmediatePropagation();
        input.focus();
      },
      {capture: true, signal: events.signal},
    );
    function place() {
      if (!quote.classList.contains('is-expanded'))
        more.hidden = quote.scrollHeight <= quote.clientHeight + 1;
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
        Math.min(
          anchor.top - bounds.top,
          bounds.height - panel.offsetHeight - 8,
        ),
      );
      panel.style.left = Math.round(x) + 'px';
      panel.style.top = Math.round(y) + 'px';
    }
    place();
    const Observer = doc.defaultView!.ResizeObserver;
    if (Observer) {
      resize = new Observer(place);
      resize.observe(host);
      resize.observe(panel);
    }
    input.focus();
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
