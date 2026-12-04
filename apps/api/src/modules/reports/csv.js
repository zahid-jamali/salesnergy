// @ts-check
// CSV export for reports: UTF-8 with a BOM (so Excel reads Urdu and other text correctly), CRLF rows,
// RFC 4180 quoting, and formula injection protection: a text cell starting with = + - @ tab or CR is
// prefixed with ' so a spreadsheet shows it as text. Plain numbers ("-12.50") cannot be formulas and
// stay as they are, so negative amounts remain numbers.

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const FORMULA_START = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u;

/** @param {unknown} value */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {string[]} headers @param {unknown[][]} rows */
export const toCsv = (headers, rows) =>
  `\uFEFF${[headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** A filename made only of safe characters. @param {string[]} parts */
export const csvFilename = (parts) =>
  `${parts
    .join('-')
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 100)}.csv`;
