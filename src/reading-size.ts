import {BORDERLESS, STICKY} from './card-borders';
import {refreshCardCaret} from './card-caret';
import {cardPreview} from './native-zoom';
import {attempt, Cleanup} from './lifecycle';

const FONT = '--canvas-lod-reading-size';
const PARAGRAPH_GAP = '--canvas-lod-p-gap';
const HEADING_GAP = '--canvas-lod-heading-gap';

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
  root.classList.remove(BORDERLESS, STICKY);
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

export class CardTypography {
  private readonly measurements = new Set<() => void>();
  private readonly cleanup = new Cleanup();

  constructor(layer: HTMLElement) {
    try {
      layer.classList.add('canvas-lod-typography');
      this.cleanup.add(() => layer.classList.remove('canvas-lod-typography'));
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
    for (const measure of this.measurements)
      attempt('refresh editor typography', measure);
  };

  destroy() {
    this.cleanup.dispose();
    this.measurements.clear();
  }

  attach(node: HTMLElement, root: HTMLElement) {
    const cleanup = new Cleanup();
    const metrics = new Cleanup();
    let current: HTMLElement | null = null;
    cleanup.add(() => clearEditor(root));
    cleanup.add(() => metrics.dispose());
    const refresh = () => {
      root.classList.toggle(BORDERLESS, node.classList.contains(BORDERLESS));
      root.classList.toggle(STICKY, node.classList.contains(STICKY));
      const preview = cardPreview(node);
      if (preview === current) return;
      metrics.dispose();
      current = preview;
      if (!preview) return;
      const measure = editorMetrics(preview, root, metrics);
      this.measurements.add(measure);
      metrics.add(() => this.measurements.delete(measure));
      measure();
      const release = attempt('editor handoff', () =>
        holdPreviewWhileMounting(preview, root),
      );
      if (release) metrics.add(release);
    };
    try {
      refresh();
      return {refresh, destroy: () => cleanup.dispose()};
    } catch (error) {
      cleanup.dispose();
      throw error;
    }
  }
}
