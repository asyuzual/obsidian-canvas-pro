/** Canvas scale from the layer's transform, or null if not found. */
export function parseScale(transform: string): number | null {
  const m = /scale\(\s*([\d.eE+-]+)/.exec(transform);
  if (!m) return null;
  const s = Number(m[1]);
  return Number.isFinite(s) && s > 0 ? s : null;
}
