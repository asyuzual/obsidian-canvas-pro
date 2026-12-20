import type {NestedBoard, NativeCard} from './nested-board';
import {writable} from './nested-board';

// Do not replace Canvas's drag handler. Observe just the active pointer,
// check the composited hit stack once per frame, and leave native edits alone.
export function watchChildDrop(
  board: NestedBoard,
  hasEntries: () => boolean,
  drop: (entry: NativeCard) => void,
) {
  const layer = board.canvasEl;
  const doc = layer.ownerDocument;
  const win = doc.defaultView!;
  let cancel = () => {};
  function start(e: PointerEvent) {
    cancel();
    if (e.button !== 0 || !e.isPrimary || !writable(board)) return;
    const target = e.target as Element;
    if (
      target.closest(
        'button,input,textarea,a,.canvas-node-resizer,.canvas-node-connection-point,.is-editing,.canvas-lod-entry',
      )
    )
      return;
    const origin = target.closest<HTMLElement>('.canvas-node');
    if (!origin || origin.parentElement !== layer) return;
    const file = board.view.file;
    const style = origin.style;
    const position = style.transform;
    const controller = new win.AbortController();
    const options = {capture: true, signal: controller.signal};
    let active: NativeCard | undefined;
    let frame = 0;
    let last = e;
    function hit(event: PointerEvent) {
      if (!hasEntries() || style.transform === position) return;
      if (Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 8)
        return;
      for (const el of doc.elementsFromPoint(event.clientX, event.clientY)) {
        const host = el.closest('.canvas-lod-entry');
        if (host?.parentElement !== layer) continue;
        const id = host.querySelector<HTMLElement>(':scope > .canvas-lod-child')
          ?.dataset.cifEntry;
        const entry = id && board.nodes.get(id);
        if (entry && entry.nodeEl === host && !board.selection.has(entry))
          return entry;
      }
      return;
    }
    function highlight(next?: NativeCard) {
      if (active === next) return;
      active?.nodeEl.classList.remove('canvas-lod-drop-target');
      active = next;
      active?.nodeEl.classList.add('canvas-lod-drop-target');
    }
    cancel = () => {
      controller.abort();
      win.cancelAnimationFrame(frame);
      highlight();
      cancel = () => {};
    };
    win.addEventListener(
      'pointermove',
      event => {
        if (event.pointerId !== e.pointerId) return;
        if (!(event.buttons & 1)) return cancel();
        last = event;
        if (!frame && (active || hasEntries()))
          frame = win.requestAnimationFrame(() => {
            frame = 0;
            highlight(hit(last));
          });
      },
      options,
    );
    win.addEventListener(
      'pointerup',
      event => {
        if (event.pointerId !== e.pointerId) return;
        const entry = hit(event);
        cancel();
        if (!entry) return;
        // Native Canvas commits the final positions in its mouseup handler.
        win.setTimeout(() => {
          if (
            board.view.file !== file ||
            !writable(board) ||
            board.nodes.get(entry.id) !== entry ||
            board.selection.has(entry)
          )
            return;
          const source = [...board.selection].find(
            card => card.nodeEl === origin,
          );
          if (!source || board.nodes.get(source.id) !== source) return;
          const rect = origin.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            return;
          drop(entry);
        }, 0);
      },
      options,
    );
    win.addEventListener('pointercancel', cancel, options);
    win.addEventListener('blur', cancel, {signal: controller.signal});
    win.addEventListener(
      'keydown',
      event => {
        if (event.key === 'Escape') cancel();
      },
      options,
    );
  }
  layer.addEventListener('pointerdown', start, true);
  return () => {
    cancel();
    layer.removeEventListener('pointerdown', start, true);
  };
}
