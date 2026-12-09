import {Cleanup} from './lifecycle';

/** The fields used by Obsidian Canvas to mount content for visible nodes.
 * Canvas isn't part of the public API. Feature-detect each instance. */
export interface NativeCanvas {
  readonly zoomBreakpoint: number;
  readonly canvasEl: HTMLElement;
  requestFrame(): void;
}

/** The rendered note at the top level of a canvas card, excluding embeds
 * nested inside another note, group nodes and the separate editing iframe. */
export function cardPreview(node: Element): HTMLElement | null {
  return node.querySelector(
    ':scope > .canvas-node-container > .canvas-node-content.markdown-embed > .markdown-embed-content > .markdown-preview-view',
  );
}

export function isNativeCanvas(value: unknown): value is NativeCanvas {
  if (!value || typeof value !== 'object') return false;
  const canvas = value as Partial<NativeCanvas>;
  return (
    typeof canvas.zoomBreakpoint === 'number' &&
    typeof canvas.requestFrame === 'function' &&
    !!canvas.canvasEl?.classList
  );
}

/** Keep Canvas's own Markdown, embeds and line boxes at every zoom. The
 * host still attaches/detaches nodes as they enter and leave the viewport. */
export function keepNativeContent(canvas: NativeCanvas): (() => void) | null {
  const key = 'zoomBreakpoint';
  const original = Object.getOwnPropertyDescriptor(canvas, key);
  if (original ? !original.configurable : !Object.isExtensible(canvas)) {
    return null;
  }

  const alwaysShowContent = () => -Infinity;
  const layer = canvas.canvasEl;
  const cleanup = new Cleanup();
  // Request a repaint only after the original descriptor has been restored.
  cleanup.add(() => canvas.requestFrame());
  Object.defineProperty(canvas, key, {
    configurable: true,
    enumerable: original?.enumerable ?? false,
    get: alwaysShowContent,
  });
  cleanup.add(() => {
    if (Object.getOwnPropertyDescriptor(canvas, key)?.get !== alwaysShowContent)
      return;
    if (original) Object.defineProperty(canvas, key, original);
    else Reflect.deleteProperty(canvas, key);
  });
  try {
    layer.classList.add('canvas-lod-proportional');
    cleanup.add(() => layer.classList.remove('canvas-lod-proportional'));
    canvas.requestFrame();
    return () => cleanup.dispose();
  } catch (error) {
    cleanup.dispose();
    throw error;
  }
}
