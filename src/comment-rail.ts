import {setIcon} from 'obsidian';
import {label} from './language';
import {attempt} from './lifecycle';
import {getMarginNotes, type MarginNote} from './margin-notes';
import {iconButton} from './tool-button';
import type {Source, TextBoard} from './text-selection';

export interface CommentFilter {
  source: Source;
  ids: readonly string[];
}

/** A sibling of the native wrapper, with a separate scroll region. Canvas
 * remains the sole owner of camera motion, selection and drag events. */
export function commentRail(board: TextBoard, dismiss: () => boolean) {
  const host = board.wrapperEl;
  const parent = host.parentElement;
  if (!parent) throw new Error('Canvas is detached');
  const win = host.ownerDocument.defaultView!;
  const name = label('评论', 'Comments');
  const rail = parent.createEl('aside', {
    cls: 'canvas-lod-comments',
    attr: {'aria-label': name},
  });
  parent.classList.add('canvas-lod-comments-open');
  const head = rail.createDiv({cls: 'canvas-lod-comments-header'});
  const back = iconButton(
    head,
    'chevron-left',
    label('全部评论', 'All comments'),
    () => showList(),
  );
  head.createEl('h3', {text: name});
  const actions = head.createDiv({cls: 'canvas-lod-comment-actions'});
  iconButton(
    head,
    'panel-right-close',
    label('收起评论', 'Close comments'),
    () => {
      if (dismiss()) host.focus({preventScroll: true});
    },
  );
  const body = rail.createDiv({cls: 'canvas-lod-comments-body'});
  let showList = () => {};
  let frame = 0;
  const resize = () => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => {
      if (!host.isConnected) return;
      // The view's outer size did not change, so the workspace will not
      // notify Canvas that its camera and hit-test bounds need updating.
      attempt('resize canvas', () => {
        if (board.view?.onResize) board.view.onResize();
        else board.requestFrame?.();
      });
    });
  };
  const observer = new win.ResizeObserver(resize);
  observer.observe(host);
  rail.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
      e.preventDefault();
      if (dismiss()) host.focus({preventScroll: true});
    }
    e.stopPropagation();
  });

  return {
    body,
    actions,
    detail(list: () => void) {
      showList = list;
      back.hidden = false;
      body.empty();
      body.scrollTop = 0;
    },
    list(
      ids: Iterable<string>,
      filter: CommentFilter | undefined,
      all: () => void,
      choose: (source: Source, note: MarginNote) => void,
    ) {
      back.hidden = !filter;
      showList = all;
      body.empty();
      const list = body.createDiv({cls: 'canvas-lod-comment-list'});
      for (const id of ids) {
        const source = board.nodes.get(id);
        if (!source || (filter && filter.source !== source)) continue;
        for (const note of getMarginNotes(source)) {
          if (filter && !filter.ids.includes(note.id)) continue;
          const item = list.createEl('button', {attr: {type: 'button'}});
          item.createSpan({cls: 'canvas-lod-comment-source', text: note.quote});
          item.createSpan({
            text:
              note.text.trim().slice(0, 180) ||
              label('空评论', 'Empty comment'),
          });
          item.addEventListener('click', () => choose(source, note));
        }
      }
      if (!list.childElementCount) {
        const empty = body.createDiv({cls: 'canvas-lod-comment-empty'});
        setIcon(empty.createDiv(), 'messages-square');
        empty.createEl('strong', {text: label('暂无评论', 'No comments yet')});
        empty.createDiv({
          text: label(
            '编辑卡片时选中文字，点击气泡添加评论。',
            'Select text while editing a card and choose Comment.',
          ),
        });
      }
    },
    destroy() {
      observer.disconnect();
      rail.remove();
      parent.classList.remove('canvas-lod-comments-open');
      resize();
    },
  };
}
