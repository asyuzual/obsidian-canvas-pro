import {recovery} from './comment-recovery';
import {Menu, Notice, Scope, type App} from 'obsidian';
import {label} from './language';
import {attempt} from './lifecycle';
import {installMarginMarkers} from './margin-markers';
import type {MarginAnchor} from './margin-anchor';
import {marginLive, watchComposition, type MarginDraft} from './margin-live';
import {
  getMarginNotes,
  marginWriter,
  sameComment,
  watchMarginPane,
  type MarginNote,
} from './margin-notes';
import {commentRail, type CommentFilter} from './comment-rail';
import {watchHighlightJoins} from './highlight-joins';
import {onCanvasImport} from './canvas-import';
import {installCodePreview} from './code-preview';
import {cardPreview} from './native-zoom';
import {iconButton} from './tool-button';
import type {TextBoard, Source} from './text-selection';

function openDraft(
  app: App | undefined,
  panel: HTMLElement,
  source: Source,
  text: string,
  locked: boolean,
  changed: () => void,
): MarginDraft {
  const name = label('评论内容', 'Comment text');
  const container = panel.createDiv({cls: 'canvas-lod-margin-editor'});
  const live =
    app &&
    attempt('margin live preview', () =>
      marginLive(app, source.child, container, text, locked, name, changed),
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

/** The serialized canvasLodMarginNotes key stays unchanged for old files.
 * Keep a small index of annotated cards, including offscreen cards. */
export function installMarginPanel(board: TextBoard, app?: App) {
  const host = board.wrapperEl;
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const annotated = new Set<string>();
  const markers = installMarginMarkers(board, pick);
  let rail: ReturnType<typeof commentRail> | undefined;
  let listFilter: CommentFilter | undefined;
  let file: unknown;
  let revealFrame = 0;
  let active:
    | {
        source: Source;
        id: string;
        close(force?: boolean): boolean;
        sync(): void;
      }
    | undefined;
  function sidebar() {
    if (!rail) {
      file = board.view?.file;
      rail = commentRail(board, dismiss);
    }
    return rail;
  }
  function dismiss(force = false) {
    if (active && !active.close(force)) return false;
    rail?.destroy();
    rail = undefined;
    listFilter = undefined;
    return true;
  }
  function mark(id: string, stored: unknown) {
    if (Array.isArray(stored) && stored.length) annotated.add(id);
    else annotated.delete(id);
    markers.mark(id, stored);
  }
  function list(filter?: CommentFilter) {
    if (active && !active.close()) return;
    const view = sidebar();
    listFilter = filter;
    if (!filter) {
      for (const id of annotated)
        if (!board.nodes.has(id)) annotated.delete(id);
    }
    view.list(
      filter ? [filter.source.id] : annotated,
      filter,
      () => list(),
      (source, note) => {
        if (board.nodes.get(source.id) !== source) return list();
        const latest = getMarginNotes(source).find(n => n.id === note.id);
        if (!latest) return list();
        if (source.isEditing) board.deselectAll();
        open(source, latest);
        reveal(source, latest.id);
      },
    );
  }
  function pick(source: Source, ids: string[]) {
    if (source.isEditing || board.nodes.get(source.id) !== source) return;
    if (ids.length !== 1) return list({source, ids});
    const id = ids[0];
    if (active?.source === source && active.id === id) {
      dismiss();
      return;
    }
    if (active && !active.close()) return;
    const note = getMarginNotes(source).find(n => n.id === id);
    if (note) open(source, note);
  }
  // Recenter only on explicit navigation. There is no listener tracking
  // the camera, the card or its scroll position on behalf of the sidebar.
  function reveal(source: Source, id: string) {
    const box = source.getBBox?.();
    if (box) attempt('show comment', () => board.panIntoView?.(box));
    let attempts = 0;
    const locate = () => {
      if (active?.source !== source || active.id !== id) return;
      const line = markers.location(source, id);
      const preview = cardPreview(source.nodeEl);
      if (!line || !preview || !preview.offsetHeight) {
        if (++attempts < 12) revealFrame = win.requestAnimationFrame(locate);
        return;
      }
      const target = line.getBoundingClientRect();
      const viewport = preview.getBoundingClientRect();
      if (
        viewport.height &&
        (target.bottom > viewport.bottom || target.top < viewport.top)
      )
        preview.scrollTop +=
          ((target.top - viewport.top - viewport.height / 3) *
            preview.offsetHeight) /
          viewport.height;
    };
    win.cancelAnimationFrame(revealFrame);
    revealFrame = win.requestAnimationFrame(locate);
  }

  function open(source: Source, note: MarginNote, fresh = false, focus = true) {
    if (active && !active.close()) return;
    const wasClosed = !rail;
    const view = sidebar();
    listFilter = undefined;
    view.detail(() => list());
    const locked = board.readonly;
    const backup =
      app &&
      recovery(app, {
        card: source.id,
        path: (file as {path?: string} | undefined)?.path ?? source.id,
        quote: note.quote,
      });
    const clearDraft = () =>
      attempt('clear recovered comment', () => backup?.clear());
    const retain = (text: string) =>
      attempt('recover comment', () => backup?.save(text));
    const writer = marginWriter(
      board,
      source.id,
      note,
      fresh,
      () => file === board.view?.file && board.nodes.get(source.id) === source,
    );
    const panel = view.body.createDiv({cls: 'canvas-lod-margin-panel'});
    const events = new win.AbortController();
    const {signal} = events;
    const origin = panel.createEl('button', {
      cls: 'canvas-lod-margin-quote',
      text: note.quote,
      attr: {type: 'button', 'aria-label': label('定位原文', 'Show passage')},
    });
    origin.addEventListener('click', () => reveal(source, note.id));

    let timer = 0;
    const cancelSave = () => win.clearTimeout(timer);
    const composing = watchComposition(panel, cancelSave, changed);
    const previousFocus = doc.activeElement;
    const input = openDraft(app, panel, source, note.text, locked, changed);
    // Obsidian focuses a newly mounted Live Preview editor. Background
    // refreshes (unlock, undo or sync) must leave keyboard focus in place.
    if (!focus && panel.contains(doc.activeElement)) {
      const target =
        previousFocus?.instanceOf(win.HTMLElement) && previousFocus !== doc.body
          ? previousFocus
          : host;
      target.focus({preventScroll: true});
    }
    const joins = attempt('highlight joins', () => watchHighlightJoins(panel));
    if (joins) signal.addEventListener('abort', joins);
    const stopPreview = attempt('comment code', () =>
      installCodePreview(panel, !locked),
    );
    if (stopPreview) signal.addEventListener('abort', stopPreview);
    const more = locked
      ? undefined
      : iconButton(
          view.actions,
          'ellipsis',
          label('评论选项', 'Comment options'),
          () => {
            if (!more || !writer.exists || signal.aborted) return;
            const menu = new Menu();
            menu.addItem(item =>
              item
                .setTitle(label('删除评论', 'Delete comment'))
                .setIcon('trash-2')
                .onClick(() => {
                  if (signal.aborted) return;
                  if (!writer.remove()) return void failed();
                  clearDraft();
                  dispose();
                  list();
                }),
            );
            const rect = more.getBoundingClientRect();
            menu.showAtPosition({x: rect.left, y: rect.bottom});
          },
        );
    if (more) more.hidden = fresh;
    const warning = panel.createDiv({
      cls: 'canvas-lod-margin-warning',
      attr: {role: 'alert'},
    });
    warning.hidden = true;
    const failure = label(
      '评论未保存。请检查画布锁定状态或其他窗格的编辑，关闭前请复制草稿。',
      'Could not save. Check for a locked canvas or edits in another pane. Copy your draft before closing.',
    );
    warning.createSpan({text: failure});
    const discard = warning.createEl('button', {
      text: label('放弃更改', 'Discard changes'),
      attr: {type: 'button'},
    });
    // On macOS a button click can blur the editor with no relatedTarget.
    // Keep the pointer action from committing the draft before click.
    discard.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      cancelSave();
    });
    discard.addEventListener('focus', cancelSave);
    discard.addEventListener('click', () => {
      clearDraft();
      finish();
    });

    function failed() {
      warning.hidden = false;
      return false;
    }
    function save() {
      cancelSave();
      if (composing()) return false;
      const text = attempt('read margin draft', () => input.read());
      if (typeof text !== 'string') return failed();
      if (!writer.save(text)) {
        retain(text);
        return failed();
      }
      clearDraft();
      warning.hidden = true;
      if (more) more.hidden = !writer.exists;
      return true;
    }
    function changed() {
      if (
        signal.aborted ||
        composing() ||
        locked ||
        doc.activeElement === discard
      )
        return;
      win.clearTimeout(timer);
      timer = win.setTimeout(save, 500);
    }
    function dispose() {
      events.abort();
      win.clearTimeout(timer);
      win.cancelAnimationFrame(revealFrame);
      host.classList.remove('canvas-lod-comment-editing');
      more?.remove();
      attempt('close margin editor', () => input.destroy());
      panel.remove();
      active = undefined;
      markers.select();
      mark(source.id, getMarginNotes(board.nodes.get(source.id)));
    }
    // Discard is available only after an explicit conflict warning.
    function finish() {
      dispose();
      dismiss();
      host.focus({preventScroll: true});
    }
    function close(force = false) {
      if (!save()) {
        if (!force) {
          input.focus();
          return false;
        }
        const draft = attempt('read margin draft', () => input.read());
        if (typeof draft === 'string' && retain(draft)) {
          new Notice(
            label(
              '评论草稿已保存在本机。请使用“恢复评论草稿”命令。',
              'Draft saved locally. Run “Recover comment drafts” to access it.',
            ),
            10000,
          );
        } else new Notice(failure + (draft ? '\n\n' + draft : ''), 0);
      }
      dispose();
      return true;
    }
    const accept = () => {
      if (dismiss()) host.focus({preventScroll: true});
    };
    panel.addEventListener('input', changed, true);
    panel.addEventListener('focusin', () =>
      host.classList.add('canvas-lod-comment-editing'),
    );
    panel.addEventListener('focusout', e => {
      if (signal.aborted || panel.contains(e.relatedTarget as Node | null))
        return;
      host.classList.remove('canvas-lod-comment-editing');
      if (e.target === discard) return;
      save();
    });
    win.addEventListener(
      'blur',
      () => {
        if (doc.activeElement !== discard) save();
      },
      {signal},
    );
    // Obsidian can intercept Mod+Enter before the event reaches the editor.
    // Limit our binding to this editor and release it even on plugin unload.
    if (app?.keymap && Scope) {
      const scope = new Scope(app.scope);
      let active = false;
      scope.register(['Mod'], 'Enter', e => {
        if (!panel.contains(e.target as Node)) return;
        if (!e.isComposing && !composing()) accept();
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
        if (composing() || e.isComposing || e.defaultPrevented) return;
        const escape = e.key === 'Escape';
        if (!escape && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return;
        if (
          escape &&
          doc.querySelector('.suggestion-container:not(.is-hidden)')
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        accept();
      },
      true,
    );

    active = {
      source,
      id: note.id,
      close,
      sync() {
        const latest = writer.latest;
        const current = board.nodes.get(source.id);
        const stored =
          current && getMarginNotes(current).find(n => n.id === note.id);
        if (
          current === source &&
          board.readonly === locked &&
          (!latest || sameComment(stored, latest))
        )
          return;
        // A local undo, lock or external edit can change the note under
        // this editor. Never replace an unsaved draft on that path.
        if (!save()) return;
        const focused = panel.contains(doc.activeElement);
        const next = writer.latest !== latest ? writer.latest : stored;
        dispose();
        if (current && (next || !latest))
          open(current, next ?? note, !next, focused);
        else list();
      },
    };
    markers.select({source, note});
    if (focus) input.focus();
    if (panel.contains(doc.activeElement))
      host.classList.add('canvas-lod-comment-editing');
    if (wasClosed) {
      // A new column can move an edge word outside the reduced viewport.
      // Only bring it back once, and leave later camera movement alone.
      revealFrame = win.requestAnimationFrame(() => {
        revealFrame = win.requestAnimationFrame(() => {
          if (signal.aborted) return;
          const rect = markers
            .location(source, note.id)
            ?.getBoundingClientRect();
          const bounds = host.getBoundingClientRect();
          if (
            rect &&
            (rect.right < bounds.left ||
              rect.left > bounds.right ||
              rect.bottom < bounds.top ||
              rect.top > bounds.bottom)
          )
            reveal(source, note.id);
        });
      });
    }
  }
  const sync = () => {
    if (!rail) return;
    if (board.view?.file !== file) {
      dismiss(true);
      return;
    }
    active?.sync();
  };
  const imports = onCanvasImport(board, () => {
    if (!rail) return;
    queueMicrotask(() => {
      if (rail && !active && board.view?.file === file) list();
      else sync();
    });
  });
  let locked = board.readonly;
  const mode = new win.MutationObserver(() => {
    if (board.readonly === locked) return;
    locked = board.readonly;
    sync();
  });
  mode.observe(host, {attributes: true, attributeFilter: ['class']});
  const stopSync = watchMarginPane(board, (id, notes) => {
    mark(id, notes);
    // Keep an open draft and its original baseline intact. It must still
    // pass the optimistic check if the same comment was edited elsewhere.
    if (rail && !active && file === board.view?.file) list(listFilter);
  });
  return {
    mark,
    sync,
    toggle: () => {
      if (rail) dismiss();
      else list();
    },
    create(source: Source, quote: string, anchor?: MarginAnchor) {
      const note: MarginNote = {id: crypto.randomUUID(), quote, text: ''};
      if (anchor) note.marginAnchor = anchor;
      open(source, note, true);
    },
    destroy() {
      try {
        mode.disconnect();
        imports();
        dismiss(true);
      } finally {
        stopSync();
        markers.destroy();
      }
    },
  };
}
