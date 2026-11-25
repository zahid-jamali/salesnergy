// Shows a calendar date ('YYYY-MM-DD') in the company's chosen format, without time-zone shifts.

/**
 * @param {string} isoDate e.g. '2026-11-25'
 * @param {string} [format] 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD'
 */
export function formatDate(isoDate, format = 'DD/MM/YYYY') {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate ?? '');
  if (!m) return isoDate ?? '';
  const [, y, mo, d] = m;
  if (format === 'MM/DD/YYYY') return `${mo}/${d}/${y}`;
  if (format === 'YYYY-MM-DD') return `${y}-${mo}-${d}`;
  return `${d}/${mo}/${y}`;
}
