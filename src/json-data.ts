// Compare Canvas JSON without sorting and serializing two entire boards.
// Field order and omitted undefined fields do not change the saved JSON.
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && !Number.isFinite(a)) a = null;
  if (typeof b === 'number' && !Number.isFinite(b)) b = null;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return a === b;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++)
      if (!sameData(a[i] ?? null, b[i] ?? null)) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  if (typeof left.toJSON === 'function' || typeof right.toJSON === 'function')
    return sameData(
      JSON.parse(JSON.stringify(a)),
      JSON.parse(JSON.stringify(b)),
    );
  let count = 0;
  for (const k of Object.keys(left)) {
    const value = left[k];
    if (value === undefined) continue;
    if (
      !Object.prototype.hasOwnProperty.call(right, k) ||
      (value !== right[k] && !sameData(value, right[k]))
    )
      return false;
    count++;
  }
  for (const k of Object.keys(right)) if (right[k] !== undefined) count--;
  return count === 0;
}
