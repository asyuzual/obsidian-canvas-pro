import type {Extension} from '@codemirror/state';
import type {EditorView, RectangleMarker} from '@codemirror/view';
import {attempt, Cleanup} from './lifecycle';
import {parseScale} from './viewport';

const WIDTH = '--canvas-lod-caret-width';
const COMPOSING = 'canvas-lod-composing';
const PAINTED = 'canvas-lod-caret-painted';

function caretSurface(view: EditorView) {
  const root = view.dom.ownerDocument.documentElement;
  if (root.classList.contains('canvas-lod-sized'))
    return view.dom.closest('.markdown-source-view.mod-inside-iframe')
      ? 'card'
      : undefined;
  // The margin editor shares Obsidian's main document with ordinary notes.
  return view.dom.closest('.canvas-lod-margin-editor') ? 'margin' : undefined;
}

type ViewModule = typeof import('@codemirror/view');

// Obsidian can focus an editor before CardTypography attaches its iframe.
const wake = new WeakMap<HTMLElement, () => void>();

export function refreshCardCaret(root: HTMLElement) {
  const editor = root.querySelector<HTMLElement>(
    '.mod-inside-iframe .cm-editor',
  );
  if (editor) wake.get(editor)?.();
}

// Obsidian does not reconfigure an already open Canvas iframe when editor
// extensions are registered. Refresh only that editor, preserving its draft.
export function refreshOpenCardEditors(canvas: unknown) {
  interface Card {
    isEditing?: boolean;
    child?: {
      editor?: {cm?: EditorView};
      editMode?: {updateOptions?(): void};
    };
  }
  const board = canvas as {selection?: ReadonlySet<Card>};
  for (const card of board?.selection ?? []) {
    if (!card.isEditing) continue;
    const view = card.child?.editor?.cm;
    if (
      view &&
      !view.composing &&
      !wake.has(view.dom) &&
      view.dom.closest('.markdown-source-view.mod-inside-iframe')
    )
      card.child?.editMode?.updateOptions?.();
  }
}

function readCaret(cm: ViewModule, view: EditorView) {
  if (!view.hasFocus || view.state.readOnly) return;
  const {main, ranges} = view.state.selection;
  if (!main.empty || ranges.length !== 1) return;
  const surface = caretSurface(view);
  if (!surface) return;
  let name = 'canvas-lod-caret';
  // Card highlights have a light backing even in dark mode. Comments use
  // the theme background on both highlighted and unhighlighted text.
  if (surface === 'card') {
    const {node} = view.domAtPos(main.head);
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (el?.closest('.cm-highlight, .cm-formatting-highlight'))
      name += ' canvas-lod-caret-on-light';
  }
  const [marker] = cm.RectangleMarker.forRange(view, name, main);
  if (
    !marker ||
    !Number.isFinite(marker.left) ||
    !Number.isFinite(marker.top) ||
    !Number.isFinite(marker.height) ||
    marker.height <= 0
  )
    return;
  return marker;
}

// A globally registered cm.layer measures even ordinary Markdown editors
// on redraw. Only request a read/write pass for a focused card or comment.
export function cardCaret(cm: ViewModule, lifetime?: AbortSignal): Extension {
  if (!cm.ViewPlugin?.define || !cm.RectangleMarker?.forRange) return [];
  return cm.ViewPlugin.define(view => {
    let layer: HTMLElement | undefined;
    let drawn: RectangleMarker | undefined;
    let stopped = false;

    function clear() {
      if (!layer) return;
      lifetime?.removeEventListener('abort', clear);
      view.scrollDOM.classList.remove(PAINTED);
      layer.remove();
      layer = undefined;
      drawn = undefined;
    }

    const measure = {
      read() {
        if (stopped || lifetime?.aborted) return;
        return attempt('caret position', () => readCaret(cm, view));
      },
      write(marker?: RectangleMarker) {
        if (stopped || lifetime?.aborted) return;
        if (!marker) {
          // Keep the layer through selections and IME so the brief focus
          // animation doesn't restart when the insertion point returns.
          if (drawn) {
            view.scrollDOM.classList.remove(PAINTED);
            layer?.replaceChildren();
            drawn = undefined;
          }
          return;
        }
        if (!layer) {
          layer = view.scrollDOM.appendChild(
            createDiv({
              cls: 'cm-layer cm-layer-above canvas-lod-caret-layer',
              attr: {'aria-hidden': 'true'},
            }),
          );
          lifetime?.addEventListener('abort', clear, {once: true});
        }
        // RectangleMarker coordinates are scaled relative to the scroller.
        const {scaleX, scaleY} = view;
        const transform =
          scaleX === 1 && scaleY === 1
            ? ''
            : 'scale(' + 1 / scaleX + ', ' + 1 / scaleY + ')';
        if (layer.style.transform !== transform)
          layer.style.transform = transform;
        const old = layer.firstElementChild as HTMLElement | null;
        if (old && drawn && marker.eq(drawn)) return;
        if (!old || !drawn || !marker.update(old, drawn))
          layer.replaceChildren(marker.draw());
        if (!drawn) view.scrollDOM.classList.add(PAINTED);
        drawn = marker;
      },
    };
    const schedule = () => {
      if (stopped || lifetime?.aborted) return;
      if (!view.hasFocus || !caretSurface(view)) return clear();
      view.requestMeasure(measure);
    };
    wake.set(view.dom, schedule);
    schedule();
    return {
      update(update) {
        if (
          update.selectionSet ||
          update.docChanged ||
          update.focusChanged ||
          update.geometryChanged ||
          update.viewportChanged ||
          update.transactions.some(t => t.reconfigured)
        )
          schedule();
      },
      // Live Preview can change line wrapping without moving the selection.
      docViewUpdate: schedule,
      destroy() {
        stopped = true;
        wake.delete(view.dom);
        clear();
      },
    };
  });
}

// The canvas transform is outside the iframe. Only observe it while the
// card editor is mounted, and leave panning and typing free of layout reads.
export function watchCardCaret(layer: HTMLElement, root: HTMLElement) {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const cleanup = new Cleanup();
  let last: number | undefined;
  const zoom = () => {
    const scale = parseScale(layer.style.transform) ?? 1;
    if (last === scale) return;
    last = scale;
    // Aim for 3 screen pixels at reading size and 2 at half scale. Bound
    // the in-card width too, so the marker cannot cover a whole character.
    const pixels = Math.min(3, 1 + 2 * scale);
    root.style.setProperty(WIDTH, Math.min(8, pixels / scale) + 'px');
  };
  const observer = new layer.ownerDocument.defaultView!.MutationObserver(zoom);
  const events = new win.AbortController();
  const options = {capture: true, signal: events.signal};
  const resume = () => root.classList.remove(COMPOSING);
  cleanup.add(() => {
    observer.disconnect();
    events.abort();
    resume();
    root.style.removeProperty(WIDTH);
  });
  try {
    observer.observe(layer, {attributes: true, attributeFilter: ['style']});
    zoom();
    refreshCardCaret(root);
    doc.addEventListener(
      'compositionstart',
      () => root.classList.add(COMPOSING),
      options,
    );
    doc.addEventListener('compositionend', resume, options);
    doc.addEventListener('focusout', resume, options);
    return () => cleanup.dispose();
  } catch (error) {
    cleanup.dispose();
    throw error;
  }
}
