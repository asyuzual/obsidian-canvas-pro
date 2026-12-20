import {BORDERLESS, STICKY} from './card-borders';
import {refreshCardCaret, watchCardCaret} from './card-caret';
import {installCodePreview} from './code-preview';
import {clearRowLayout, syncRowLayout, watchEditorRows} from './editor-rows';
import {clearHighlightJoins, syncHighlightJoins} from './highlight-joins';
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
  refreshMetrics?: () => void;
}

/** The editor iframe has its own root font size. Resolve the theme's gaps in
 * the preview document so lengths in rem or em have the same value in both. */
function syncEditorTypography(preview: HTMLElement, root: HTMLElement) {
  const win = preview.ownerDocument.defaultView!;
  const ruler = preview.createSpan({cls: 'canvas-lod-spacing-probe'});
  try {
    const style = win.getComputedStyle(ruler);
    // A live card can predate the plugin stylesheet on reload. An unstyled
    // probe reports zero padding and the preview still uses the body font.
    // Check the rule itself so themes can intentionally set either gap to 0.
    if (style.display !== 'none') return false;
    root.style.setProperty(FONT, win.getComputedStyle(preview).fontSize);
    root.style.setProperty(PARAGRAPH_GAP, style.paddingTop);
    root.style.setProperty(HEADING_GAP, style.paddingBottom);
    refreshCardCaret(root);
    return true;
  } finally {
    ruler.remove();
  }
}

// Keep the last good measurements (or CSS defaults) while styles load.
export function editorMetrics(
  preview: HTMLElement,
  root: HTMLElement,
  cleanup: Cleanup,
) {
  const win = preview.ownerDocument.defaultView!;
  let frame = 0;
  const cancel = () => {
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
  };
  const measure = (remaining: number) => {
    frame = 0;
    const ready = attempt('editor metrics', () =>
      syncEditorTypography(preview, root),
    );
    if (ready === false && remaining > 0)
      frame = win.requestAnimationFrame(() => measure(remaining - 1));
  };
  cleanup.add(cancel);
  return () => {
    cancel();
    measure(8);
  };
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
  const hidden = wrapper.style.display === 'none';
  const win = preview.ownerDocument.defaultView!;
  const observer = new win.MutationObserver(() => {
    if (root.querySelector(source)) release();
  });
  const release = () => {
    win.clearTimeout(fallback);
    observer.disconnect();
    if (!wrapper.classList.contains('canvas-lod-awaiting-editor')) return;
    wrapper.classList.remove('canvas-lod-awaiting-editor');
    // Do not hide a preview the host has already restored after a quick exit.
    if (
      hidden &&
      !wrapper.style.display &&
      wrapper.closest('.canvas-node.is-editing') &&
      !wrapper.querySelector('iframe.embed-iframe.is-controlled')
    )
      wrapper.hide();
  };
  // If a future Canvas version mounts something else, hand painting back
  // to the host instead of leaving old Markdown over a working editor.
  observer.observe(root, {childList: true, subtree: true});
  const fallback = win.setTimeout(release, 250);
  wrapper.classList.add('canvas-lod-awaiting-editor');
  if (hidden) wrapper.show();
  return release;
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
    for (const editor of this.editors.values()) editor.refreshMetrics?.();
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
    const editor: EditorState = {root, preview, cleanup};
    this.editors.set(node, editor);
    const charts = attempt('editor diagrams', () =>
      installCodePreview(root, true),
    );
    if (charts) cleanup.add(charts);
    const caret = attempt('card caret', () => watchCardCaret(this.layer, root));
    if (caret) cleanup.add(caret);
    if (frame && this.attachTools) {
      const dispose = attempt('selection tools', () =>
        this.attachTools?.(node, frame),
      );
      if (dispose) cleanup.add(dispose);
    }
    cleanup.add(() => clearRowLayout(root));
    cleanup.add(() => clearHighlightJoins(root));
    const stop = attempt('editor rows', () =>
      watchEditorRows(root, row => {
        attempt('line layout', () => syncRowLayout(row));
        attempt('highlight joins', () => syncHighlightJoins(row));
      }),
    );
    if (stop) cleanup.add(stop);
    if (preview) {
      editor.refreshMetrics = editorMetrics(preview, root, cleanup);
      editor.refreshMetrics();
      const release = attempt('editor handoff', () =>
        holdPreviewWhileMounting(preview, root),
      );
      if (release) cleanup.add(release);
    }
  }
}
