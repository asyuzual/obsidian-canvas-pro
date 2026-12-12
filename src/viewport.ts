/** Canvas reports scalar or two-axis decimal transforms. Read the X scale. */
export function parseScale(transform: string): number | null {
  const args = /(?:^|[\s)])scale\(([^()]*)\)/i.exec(transform)?.[1].split(',');
  if (!args || args.length > 2) return null;
  const scales = args.map(value => value.trim());
  return scales.every(
    value =>
      /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?$/i.test(value) &&
      Number.isFinite(Number(value)) &&
      Number(value) > 0,
  )
    ? Number(scales[0])
    : null;
}
