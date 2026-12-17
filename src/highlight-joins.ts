import {watchEditorRows} from './editor-rows';

const JOIN = 'data-cif-highlight-next';
const HIGHLIGHT =
  ':is(.cm-highlight, .cm-formatting-highlight):not([class*="cm-highlight-"], .obsidian-search-match-highlight, [style*="background"])';

function matches(node: Node | null, selector: string): node is Element {
  return node?.nodeType === 1 && (node as Element).matches(selector);
}

// A hidden Markdown delimiter is a widget between two caret buffers.
// Use siblings including text nodes so intervening plain text breaks a run.
function continues(mark: Element) {
  if (
    !mark.matches(HIGHLIGHT) ||
    mark.classList.contains('cm-formatting-highlight-end')
  )
    return false;
  let next = mark.nextSibling;
  if (matches(next, '.cm-widgetBuffer')) {
    const widget = next.nextSibling;
    if (!matches(widget, '[contenteditable="false"]:empty')) return false;
    const buffer = widget.nextSibling;
    if (!matches(buffer, '.cm-widgetBuffer')) return false;
    next = buffer.nextSibling;
  }
  return matches(next, HIGHLIGHT);
}

/** Only rescan affected editor rows. Include recycled spans whose highlight
 * class was just removed, so they cannot join a later unrelated highlight. */
export function syncHighlightJoins(row: HTMLElement) {
  for (const mark of Array.from(
    row.querySelectorAll(`.cm-highlight, .cm-formatting-highlight, [${JOIN}]`),
  ))
    mark.toggleAttribute(JOIN, continues(mark));
}

export function clearHighlightJoins(root: HTMLElement) {
  for (const mark of Array.from(root.querySelectorAll(`[${JOIN}]`)))
    mark.removeAttribute(JOIN);
}

export function watchHighlightJoins(root: HTMLElement) {
  const stop = watchEditorRows(root, syncHighlightJoins);
  return () => {
    stop();
    clearHighlightJoins(root);
  };
}
