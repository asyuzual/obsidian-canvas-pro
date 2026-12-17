import type {Extension} from '@codemirror/state';
import type {EditorView} from '@codemirror/view';
import {Cleanup} from './lifecycle';
import {parseScale} from './viewport';

const WIDTH = '--canvas-lod-caret-width';
const COMPOSING = 'canvas-lod-composing';

function caretSurface(view: EditorView) {
  const root = view.dom.ownerDocument.documentElement;
  if (root.classList.contains('canvas-lod-sized'))
    return view.dom.closest('.markdown-source-view.mod-inside-iframe')
      ? 'card'
      : undefined;
  // The margin editor shares Obsidian's main document with ordinary notes.
  return view.dom.closest('.canvas-lod-margin-editor') ? 'margin' : undefined;
}

// Canvas uses the browser caret for the main insertion point. Let CodeMirror
// measure the same position, including wraps, empty lines and bidi text.
export function cardCaret(cm: typeof import('@codemirror/view')): Extension {
  if (!cm.layer || !cm.RectangleMarker?.forRange) return [];
  return cm.layer({
    above: true,
    class: 'canvas-lod-caret-layer',
    updateOnDocViewUpdate: false,
    update(update) {
      return (
        (update.selectionSet ||
          update.docChanged ||
          update.focusChanged ||
          update.viewportChanged ||
          update.transactions.some(t => t.reconfigured)) &&
        !!caretSurface(update.view)
      );
    },
    markers(view) {
      if (!view.hasFocus || view.state.readOnly) return [];
      const {main, ranges} = view.state.selection;
      if (!main.empty || ranges.length !== 1) return [];
      const surface = caretSurface(view);
      if (!surface) return [];
      // Margin notes use the theme background even on highlighted text.
      if (surface === 'margin')
        return cm.RectangleMarker.forRange(view, 'canvas-lod-caret', main);
      // Card highlights have a light backing even in dark mode.
      const {node} = view.domAtPos(main.head);
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      const highlighted = el?.closest(
        '.cm-highlight, .cm-formatting-highlight',
      );
      const name = highlighted
        ? 'canvas-lod-caret canvas-lod-caret-on-light'
        : 'canvas-lod-caret';
      return cm.RectangleMarker.forRange(view, name, main);
    },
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
