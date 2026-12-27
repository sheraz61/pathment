/**
 * Ordering the applicants table by the column title that was clicked.
 *
 * First click sorts, second click reverses, third goes back to newest first.
 * Blanks stay at the bottom both ways: an empty cell is not the lowest score.
 */
export type SortDir = 'asc' | 'desc';
export type ColumnSort = { key: string; dir: SortDir } | null;
export type SortValue = string | number | null | undefined;

/** Columns people want from the top down: best score, latest application. */
const DESC_FIRST = new Set(['score', 'applied']);

export function nextSort(current: ColumnSort, key: string): ColumnSort {
  const first: SortDir = DESC_FIRST.has(key) ? 'desc' : 'asc';
  if (current?.key !== key) return { key, dir: first };
  return current.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : null;
}

const isBlank = (v: SortValue) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/** Negative when `a` goes first; 0 lets the caller break the tie. */
export function compareValues(a: SortValue, b: SortValue, dir: SortDir): number {
  if (isBlank(a) || isBlank(b)) return Number(isBlank(a)) - Number(isBlank(b));
  const order = typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  return dir === 'asc' ? order : -order;
}
