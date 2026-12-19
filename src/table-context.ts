/** Identify a cell by its column and the other visible values in the row.
 * Exclude the active editor. It may contain Markdown delimiters that the
 * reading view hides. Row numbers change when someone sorts the table. */
export function cellContext(cell: HTMLTableCellElement) {
  const row = cell.parentElement as HTMLTableRowElement | null;
  const table = cell.closest('table');
  if (!table || !row?.cells) return;
  const heading = table.rows[0];
  const col = cell.cellIndex;
  const visible = (el?: Element) =>
    el?.textContent
      ?.replace(/\u200B/gu, '')
      .trim()
      .replace(/\s+/gu, ' ') ?? '';
  const titles =
    heading && heading !== row ? visible(heading.cells[col]) : null;
  return JSON.stringify([
    col,
    titles,
    Array.from(row.cells, c => (c === cell ? null : visible(c))),
  ]);
}

export interface CellRange {
  cell: HTMLTableCellElement;
  start: number;
  end: number;
}
