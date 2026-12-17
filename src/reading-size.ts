import {BORDERLESS, STICKY} from './card-borders';
import {watchCardCaret} from './card-caret';
import {cardPreview} from './native-zoom';
import {attempt, Cleanup} from './lifecycle';

const FONT = '--canvas-lod-reading-size';
const SIZED = 'canvas-lod-sized';
const PARAGRAPH_GAP = '--canvas-lod-p-gap';
const HEADING_GAP = '--canvas-lod-heading-gap';
const EDITOR_FRAME =
  ':scope > .canvas-node-container > .canvas-node-content.markdown-embed > .markdown-embed-content > iframe.embed-iframe.is-controlled';

interface EditorState {
  root: HTMLElement;
  preview: HTMLElement | null;
  cleanup: Cleanup;
}

/** The editor iframe has its own root font size. Resolve the theme's gaps in
 * the preview document so lengths in rem or em have the same value in both. */
function syncEditorTypography(preview: HTMLElement, root: HTMLElement) {
  const win = preview.ownerDocument.defaultView!;
  root.style.setProperty(FONT, win.getComputedStyle(preview).fontSize);
  const ruler = preview.createSpan({cls: 'canvas-lod-spacing-probe'});
  try {
    const style = win.getComputedStyle(ruler);
    root.style.setProperty(PARAGRAPH_GAP, style.paddingTop);
    root.style.setProperty(HEADING_GAP, style.paddingBottom);
  } finally {
    ruler.remove();
  }
}

function clearEditor(root: HTMLElement) {
  root.classList.remove(SIZED, BORDERLESS, STICKY);
  root.style.removeProperty(FONT);
  root.style.removeProperty(PARAGRAPH_GAP);
  root.style.removeProperty(HEADING_GAP);
}

/** Canvas hides the reading view before it mounts the editor in the iframe.
 * Keep that same view painted during the handoff. Stop as soon as the native
 * source view arrives, including in source mode. */
function holdPreviewWhileMounting(preview: HTMLElement, root: HTMLElement) {
  const wrapper = preview.parentElement;
  const source = '.markdown-source-view.mod-inside-iframe';
  if (!wrapper || root.querySelector(source)) return;
  const win = preview.ownerDocument.defaultView!;
  const observer = new win.MutationObserver(() => {
    if (root.querySelector(source)) release();
  });
  const release = () => {
    win.clearTimeout(fallback);
    observer.disconnect();
    wrapper.classList.remove('canvas-lod-awaiting-editor');
  };
  // If a future Canvas version mounts something else, hand painting back
  // to the host instead of leaving old Markdown over a working editor.
  observer.observe(root, {childList: true, subtree: true});
  const fallback = win.setTimeout(release, 250);
  wrapper.classList.add('canvas-lod-awaiting-editor');
  return release;
}

/** HyperMD records a continuation's semantic depth on its source indent.
 * Turn each encountered depth into a CSS rule so CodeMirror can recycle
 * rows freely and retain ownership of its DOM, selections and whitespace. */
function alignListContinuations(root: HTMLElement) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (
    !win?.CSSStyleSheet ||
    !doc.adoptedStyleSheets ||
    !win.CSS?.supports('selector(:has(*))')
  )
    return;
  const sheet = new win.CSSStyleSheet();
  const levels = new Set<number>();
  const indentClass = '.cm-hmd-list-indent';
  const addLevel = (indent: Element) => {
    const match = indent.className.match(/\bcm-hmd-list-indent-(\d+)\b/);
    if (!match) return;
    const level = Number(match[1]);
    if (levels.has(level) || level < 1) return;
    levels.add(level);
    sheet.insertRule(
      `.cm-line:has(> .cm-hmd-list-indent-${level}) { --canvas-lod-parent-level: ${level - 1}; }`,
    );
  };
  const scan = (element: Element) => {
    if (element.matches(indentClass)) addLevel(element);
    for (const indent of Array.from(element.querySelectorAll(indentClass)))
      addLevel(indent);
  };
  scan(root);
  const observer = new win.MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        const el = record.target as Element;
        if (el.matches(indentClass)) addLevel(el);
      } else
        for (const node of Array.from(record.addedNodes))
          if (node.nodeType === 1) scan(node as Element);
    }
  });
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['class'],
    childList: true,
    subtree: true,
  });
  try {
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
  } catch (error) {
    observer.disconnect();
    throw error;
  }
  return () => {
    observer.disconnect();
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(s => s !== sheet);
  };
}

/** Reading cards are styled by CSS. Only an active editor needs a bridge
 * to its separate document for the theme metrics and the native handoff. */
export class CardTypography {
  private readonly editors = new Map<HTMLElement, EditorState>();
  private readonly cleanup = new Cleanup();

  constructor(
    private readonly layer: HTMLElement,
    private readonly attachTools?: (
      node: HTMLElement,
      frame: HTMLIFrameElement,
    ) => (() => void) | undefined,
  ) {
    const observer = new layer.ownerDocument.defaultView!.MutationObserver(
      records => {
        const changed = new Set<HTMLElement>();
        for (const record of records) {
          const target = record.target as HTMLElement;
          if (target === layer) {
            for (const removed of Array.from(record.removedNodes))
              if (this.editors.has(removed as HTMLElement))
                changed.add(removed as HTMLElement);
            for (const added of Array.from(record.addedNodes))
              if (
                added.nodeType === 1 &&
                (added as Element).matches('.canvas-node.is-editing')
              )
                changed.add(added as HTMLElement);
          } else if (record.type === 'attributes') {
            if (
              this.editors.has(target) ||
              target.matches('.canvas-node.is-editing')
            )
              changed.add(target);
          } else {
            const node = target.closest<HTMLElement>('.canvas-node.is-editing');
            if (node) changed.add(node);
          }
        }
        for (const node of changed) this.syncEditor(node);
      },
    );
    try {
      layer.classList.add('canvas-lod-typography');
      this.cleanup.add(() => layer.classList.remove('canvas-lod-typography'));
      this.cleanup.add(() => observer.disconnect());
      observer.observe(layer, {
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
        subtree: true,
      });
      for (const node of Array.from(
        layer.querySelectorAll<HTMLElement>(':scope > .canvas-node.is-editing'),
      ))
        this.syncEditor(node);
      layer.addEventListener('load', this.onLoad, true);
      this.cleanup.add(() =>
        layer.removeEventListener('load', this.onLoad, true),
      );
      const fonts = layer.ownerDocument.fonts;
      if (fonts?.addEventListener) {
        fonts.addEventListener('loadingdone', this.refresh);
        this.cleanup.add(() =>
          fonts.removeEventListener('loadingdone', this.refresh),
        );
      }
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  readonly refresh = () => {
    for (const {root, preview} of this.editors.values())
      if (preview)
        attempt('editor metrics', () => syncEditorTypography(preview, root));
  };

  destroy() {
    this.cleanup.dispose();
    for (const editor of this.editors.values()) editor.cleanup.dispose();
    this.editors.clear();
  }

  private readonly onLoad = (event: Event) => {
    const node = (event.target as Element | null)?.closest?.<HTMLElement>(
      '.canvas-node.is-editing',
    );
    if (node) this.syncEditor(node);
  };

  private syncEditor(node: HTMLElement) {
    const frame =
      node.parentElement === this.layer && node.classList.contains('is-editing')
        ? node.querySelector<HTMLIFrameElement>(EDITOR_FRAME)
        : null;
    const root = attempt(
      'editor document',
      () => frame?.contentDocument?.documentElement,
    );
    const previous = this.editors.get(node);
    const preview = root ? cardPreview(node) : null;
    const borderless = node.classList.contains(BORDERLESS);
    const sticky = node.classList.contains(STICKY);
    if (
      previous &&
      previous.root === root &&
      previous.preview === preview &&
      root.classList.contains(BORDERLESS) === borderless &&
      root.classList.contains(STICKY) === sticky
    )
      return;
    if (previous) {
      previous.cleanup.dispose();
      this.editors.delete(node);
    }
    if (!root) return;
    const cleanup = new Cleanup();
    root.classList.add(SIZED);
    root.classList.toggle(BORDERLESS, borderless);
    root.classList.toggle(STICKY, sticky);
    cleanup.add(() => clearEditor(root));
    this.editors.set(node, {root, preview, cleanup});
    const caret = attempt('card caret', () => watchCardCaret(this.layer, root));
    if (caret) cleanup.add(caret);
    if (frame && this.attachTools) {
      const dispose = attempt('selection tools', () =>
        this.attachTools?.(node, frame),
      );
      if (dispose) cleanup.add(dispose);
    }
    const lists = attempt('list alignment', () => alignListContinuations(root));
    if (lists) cleanup.add(lists);
    if (preview) {
      attempt('editor metrics', () => syncEditorTypography(preview, root));
      const release = attempt('editor handoff', () =>
        holdPreviewWhileMounting(preview, root),
      );
      if (release) cleanup.add(release);
    }
  }
}
