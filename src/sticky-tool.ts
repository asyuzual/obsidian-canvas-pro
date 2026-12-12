import {Notice} from 'obsidian';
import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {addSticky, canAddSticky, STICKY_SIZE} from './sticky-note';
import type {Position} from './sticky-note';
import {toolButton} from './tool-button';

export function newSticky(canvas: unknown, pos?: Position) {
  if (!attempt('sticky note', () => addSticky(canvas, pos)))
    new Notice(
      label(
        '无法添加便签，请检查画布锁定状态并退出批注模式。',
        'Could not add a sticky note. Unlock the canvas and exit drawing mode.',
      ),
    );
}

interface DragBoard {
  posFromEvt?(e: PointerEvent): Position;
  canvasEl: HTMLElement;
  view?: {file: unknown};
}

/** Keep listeners only for the duration of the drag. A captured pointer
 * can be retargeted by the host, so track the ID in the owning window. */
export function installStickyTool(canvas: unknown, menu?: HTMLElement) {
  const win = menu?.ownerDocument.defaultView;
  if (!menu?.createEl || !win) return null;
  const cleanup = new Cleanup();
  const drag = new Cleanup();
  cleanup.add(() => drag.dispose());
  let dragged = false;
  try {
    const button = toolButton(
      menu,
      cleanup,
      'sticky-tool',
      'sticky-note',
      label('添加便签（可拖到画布上）', 'Add sticky note (click or drag)'),
      event => {
        if (!dragged || !event.detail) newSticky(canvas);
      },
    );
    button.addEventListener(
      'pointerdown',
      start => {
        if (!start.isPrimary || start.button !== 0) return;
        drag.dispose();
        dragged = false;
        const board = canvas as DragBoard;
        if (
          !canAddSticky(canvas) ||
          typeof board.posFromEvt !== 'function' ||
          !board.canvasEl
        )
          return;
        const file = board.view?.file;
        const events = new win.AbortController();
        const options = {capture: true, signal: events.signal};
        const preview = menu.ownerDocument.createElement('div');
        preview.className = 'canvas-lod-sticky-preview';
        preview.style.width = preview.style.height = STICKY_SIZE + 'px';
        drag.add(() => preview.remove());
        drag.add(() => events.abort());

        const cancel = () => {
          dragged = true;
          drag.dispose();
        };
        const track = (event: PointerEvent) => {
          if (event.pointerId !== start.pointerId) return;
          const end = event.type === 'pointerup';
          if (
            !dragged &&
            Math.hypot(
              event.clientX - start.clientX,
              event.clientY - start.clientY,
            ) < 5
          ) {
            if (end) drag.dispose();
            return;
          }
          dragged = true;
          if (!canAddSticky(canvas) || board.view?.file !== file)
            return cancel();
          const {left, top, right, bottom} =
            canvas.wrapperEl.getBoundingClientRect();
          const {clientX: x, clientY: y} = event;
          if (end) drag.dispose();
          if (x < left || x >= right || y < top || y >= bottom)
            return preview.remove();
          const pos = attempt('sticky note position', () =>
            board.posFromEvt?.(event),
          );
          if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y))
            return cancel();
          if (end) return newSticky(canvas, pos);
          if (!preview.parentNode) board.canvasEl.appendChild(preview);
          preview.style.transform = `translate(${pos.x - STICKY_SIZE / 2}px,${pos.y - STICKY_SIZE / 2}px)`;
        };
        win.addEventListener('pointermove', track, options);
        win.addEventListener('pointerup', track, options);
        win.addEventListener('pointercancel', cancel, options);
        win.addEventListener('blur', cancel, {signal: events.signal});
        win.addEventListener(
          'keydown',
          e => {
            if (e.key === 'Escape') cancel();
          },
          options,
        );
      },
      true,
    );
    return () => cleanup.dispose();
  } catch (error) {
    cleanup.dispose();
    throw error;
  }
}
