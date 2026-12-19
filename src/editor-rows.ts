const rowSelector = '.cm-content > :is(.cm-line, .math-block.cm-embed-block)';
const plain = '.cm-line:not([class*="HyperMD-"])';
const math = '.math-block.cm-embed-block';
const flags = 'data-cif-row';
const depth = '--canvas-lod-parent-level';

// CodeMirror may strip the row attributes on redraw and immediately measure
// the new DOM, before MutationObserver callbacks can restore the spacing.
const flushers = new WeakMap<HTMLElement, () => void>();

export function flushEditorRows(root: HTMLElement) {
  flushers.get(root)?.();
}

/** A row depends on its own children and on the next row. If CodeMirror
 * resets its attributes, restore just the lost marks on that single row. */
export function watchEditorRows(
  root: HTMLElement,
  sync: (row: HTMLElement) => void,
) {
  const win = root.ownerDocument.defaultView!;
  // Obsidian can replace a line's initial attributes during the first
  // CodeMirror paint. Reconcile each mounted content element once afterward.
  const seen = new WeakSet<Element>();
  const pending = new Set<Element>();
  let paint = 0;
  const afterMount = (content: Element) => {
    if (seen.has(content) || !win.requestAnimationFrame) return;
    seen.add(content);
    pending.add(content);
    if (!paint)
      paint = win.requestAnimationFrame(() => {
        paint = 0;
        for (const el of pending)
          if (root.contains(el))
            el.querySelectorAll<HTMLElement>(rowSelector).forEach(sync);
        pending.clear();
      });
  };
  const update = (row: HTMLElement) => {
    if (row.parentElement) afterMount(row.parentElement);
    sync(row);
  };
  const reconcile = (records: MutationRecord[]) => {
    const changed = new Set<HTMLElement>();
    const queue = (row?: Element | null) => {
      if (row?.matches(rowSelector)) changed.add(row as HTMLElement);
    };
    for (const record of records) {
      const target = record.target as Element;
      if (record.attributeName?.startsWith('data-cif-')) {
        if (!target.hasAttribute(record.attributeName))
          queue(target.closest(rowSelector));
        continue;
      }
      const row = target.closest('.cm-content > *');
      if (row) {
        queue(row);
        queue(row.previousElementSibling);
        continue;
      }
      // Some embedded editors install their content class only after the
      // lines are in the document. Those lines were not rows at insertion.
      if (record.type !== 'childList') {
        if (target.classList.contains('cm-content')) afterMount(target);
        continue;
      }
      // A deleted last line can change the gap on the previous one.
      if (target.classList.contains('cm-content')) {
        const prev = record.previousSibling;
        if (prev?.nodeType === 1) queue(prev as Element);
      }
      for (const added of Array.from(record.addedNodes)) {
        if (added.nodeType !== 1) continue;
        const el = added as Element;
        if (el.matches(rowSelector)) queue(el);
        else if (el.childElementCount)
          el.querySelectorAll<HTMLElement>(rowSelector).forEach(queue);
      }
    }
    for (const row of changed) if (root.contains(row)) update(row);
  };
  const observer = new win.MutationObserver(reconcile);
  root.querySelectorAll<HTMLElement>(rowSelector).forEach(update);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'data-latex', flags, 'data-cif-highlight-next'],
  });
  flushers.set(root, () => {
    const records = observer.takeRecords();
    if (records.length) reconcile(records);
  });
  return () => {
    flushers.delete(root);
    observer.disconnect();
    if (paint) win.cancelAnimationFrame(paint);
    pending.clear();
  };
}

function blank(el: Element) {
  // CSS :only-child ignores text nodes. A trailing BR after plain text
  // is not a blank line and must not shrink to paragraph spacing.
  return (
    el.firstChild === el.lastChild && el.firstElementChild?.tagName === 'BR'
  );
}

function continuation(el: Element | null) {
  return el?.matches(plain)
    ? el.querySelector<HTMLElement>(':scope > .cm-hmd-list-indent')
    : null;
}

/** CodeMirror recycles lines. Recompute their relationships from the current
 * DOM, without measuring layout, editing the text or replacing any nodes. */
export function syncRowLayout(row: HTMLElement) {
  const next = row.nextElementSibling;
  const tags = [];
  if (row.matches(math)) {
    if (row.querySelector('mjx-math[data-latex^="\\a "]'))
      tags.push('multiline');
    if (next?.matches(plain) && !blank(next)) tags.push('before-text');
  } else {
    if (blank(row)) {
      tags.push('blank');
      if (next?.classList.contains('cm-line')) tags.push('gap');
      if (next?.matches(math)) tags.push('before-math');
    }
    const first = row.firstElementChild;
    if (
      row.classList.contains('HyperMD-list-line-nobullet') &&
      first?.matches('.cm-hmd-list-indent:only-child') &&
      first.firstElementChild?.matches('.cm-indent-spacing:only-child') &&
      next?.matches(plain)
    )
      tags.push('list-gap');
    if (
      first?.matches('.cm-indent:only-child') &&
      next?.matches('.HyperMD-list-line:not(.HyperMD-list-line-1)')
    )
      tags.push('before-sublist');
    const indent = continuation(row);
    if (indent) {
      tags.push('continuation');
      const level = Number(
        indent.className.match(/\bcm-hmd-list-indent-(\d+)\b/)?.[1],
      );
      const value = String(level > 0 ? level - 1 : 0);
      if (row.style.getPropertyValue(depth) !== value)
        row.style.setProperty(depth, value);
    } else if (row.style.getPropertyValue(depth))
      row.style.removeProperty(depth);
    if (
      (indent || row.classList.contains('HyperMD-list-line')) &&
      continuation(next)
    )
      tags.push('continued');
  }
  const value = tags.join(' ');
  if ((row.getAttribute(flags) ?? '') === value) return;
  if (value) row.setAttribute(flags, value);
  else row.removeAttribute(flags);
}

export function clearRowLayout(root: HTMLElement) {
  for (const row of Array.from(
    root.querySelectorAll<HTMLElement>('[data-cif-row]'),
  )) {
    row.removeAttribute(flags);
    row.style.removeProperty(depth);
  }
}
