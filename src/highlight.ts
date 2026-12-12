/** A single range edit keeps native undo intact. Don't manufacture nested
 * or unbalanced highlight delimiters from a partial selection. */
export function highlightChange(
  first: string,
  start: number,
  last: string,
  end: number,
  text: string,
) {
  const before = first.slice(0, start);
  const after = last.slice(end);
  if (!text.trim()) return;
  const startsInside = before.split('==').length % 2 === 0;
  const endsInside = after.split('==').length % 2 === 0;
  if (
    startsInside &&
    endsInside &&
    before.endsWith('==') &&
    after.startsWith('==') &&
    !text.includes('==')
  )
    return {start: start - 2, end: end + 2, text};
  // The selected markers may close a previous highlight and open another.
  // Only strip a pair when both boundaries are outside highlighted text.
  if (startsInside || endsInside) return;
  const trimmed = text.trim();
  const left = text.slice(0, text.indexOf(trimmed));
  const right = text.slice(left.length + trimmed.length);
  if (
    trimmed.startsWith('==') &&
    trimmed.endsWith('==') &&
    trimmed.length > 4 &&
    !trimmed.slice(2, -2).includes('==')
  )
    return {start, end, text: left + trimmed.slice(2, -2) + right};
  if (text.includes('==') || before.endsWith('=') || after.startsWith('='))
    return;
  return {start, end, text: left + '==' + trimmed + '==' + right};
}
