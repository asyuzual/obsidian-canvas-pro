import {Cleanup} from './lifecycle';
import {parseScale} from './viewport';

const EDGE_SCALE = '--canvas-lod-edge-multiplier';

/**
 * Canvas updates its native edge multiplier only after zoom settles. Track
 * the displayed transform instead, so the shaft and tip scale on the same
 * frame. Keep the native square-root curve and a 1.3 screen-pixel minimum
 * on the ordinary 2px shaft.
 */
export function installEdgeDisplay(layer: HTMLElement): () => void {
  let previousScale: number | null = null;
  const update = () => {
    const scale = parseScale(layer.style.transform);
    if (scale === null || scale === previousScale) return;
    previousScale = scale;
    const multiplier = Math.max(1 / Math.sqrt(scale), 0.65 / scale);
    if (Number.isFinite(multiplier))
      layer.style.setProperty(EDGE_SCALE, String(multiplier));
  };

  const cleanup = new Cleanup();
  // Mutation observers run before paint. No animation loop and no per-edge
  // DOM updates are needed, including for edges mounted later in a pan.
  const observer = new layer.ownerDocument.defaultView!.MutationObserver(
    update,
  );
  try {
    cleanup.add(() => layer.style.removeProperty(EDGE_SCALE));
    layer.classList.add('canvas-lod-steady-edges');
    cleanup.add(() => layer.classList.remove('canvas-lod-steady-edges'));
    cleanup.add(() => observer.disconnect());
    observer.observe(layer, {attributes: true, attributeFilter: ['style']});
    update();
    return () => cleanup.dispose();
  } catch (error) {
    cleanup.dispose();
    throw error;
  }
}
