// @ts-check
// Bank statement CSV import (goal 21 decision 2). Pure functions, no I/O.
// - At most 2 MB and 5,000 data rows. UTF-8 (a BOM is fine), comma separated, quotes as in RFC 4180.
// - A header row names the columns: date, description, reference (optional), and either amount
//   (signed: money in > 0, money out < 0) or in / out (both non-negative, one of them on each row).
// - Dates: 2026-12-31, 31/12/2026 or 31-12-2026. Amounts: 1,500.50, -1500.5 or (1500.50).
// - Text cells lose leading formula characters (= + - @, tab, CR) and control characters, so the
//   values can never run as spreadsheet formulas when exported again.
// - Every row is checked; a file with any bad row is refused as a whole, with the row numbers.

export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 5000;
const MAX_ERRORS = 50;

/** Column name -> field. */
const HEADERS =
  /** @type {Record<string, 'date' | 'description' | 'reference' | 'amount' | 'in' | 'out'>} */ ({
    date: 'date',
    'transaction date': 'date',
    'value date': 'date',
    description: 'description',
    details: 'description',
    narration: 'description',
    particulars: 'description',
    reference: 'reference',
    ref: 'reference',
    'cheque no': 'reference',
    'cheque number': 'reference',
    amount: 'amount',
    in: 'in',
    'money in': 'in',
    deposit: 'in',
    deposits: 'in',
    credit: 'in',
    out: 'out',
    'money out': 'out',
    withdrawal: 'out',
    withdrawals: 'out',
    debit: 'out',
  });

/**
 * Splits CSV text into rows of cells (RFC 4180 quoting, CRLF or LF).
 * @param {string} text @returns {{ rows: string[][], error?: string }}
 */
export function splitCsv(text) {
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        cell += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (quoted) return { rows, error: 'A quoted cell is not closed.' };
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return { rows };
}

/**
 * Text safe to store and export: no control characters, no leading formula characters.
 * @param {string} v
 */
export function cleanText(v) {
  return (
    v
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/^[\s=+\-@＝＋－＠]+/u, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** @param {number} y @param {number} m @param {number} d @returns {string | null} */
function isoDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2000 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}

/** @param {string} v @returns {string | null} YYYY-MM-DD */
export function parseDate(v) {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) return isoDate(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

/**
 * Exact signed amount text with 2 decimals, or null when the cell is not an amount.
 * @param {string} v @returns {string | null}
 */
export function parseAmount(v) {
  let s = v.trim().replace(/,/g, '');
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1].trim();
  }
  if (s.startsWith('-')) {
    if (negative) return null;
    negative = true;
    s = s.slice(1);
  }
  const m = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const whole = m[1].replace(/^0+(?=\d)/, '');
  const text = `${whole}.${(m[2] ?? '').padEnd(2, '0')}`;
  if (/^0\.00$/.test(text)) return '0.00';
  return negative ? `-${text}` : text;
}

/**
 * @typedef {{ date: string, description: string, reference: string | null, amount: string }} CsvLine
 * @typedef {{ row: number, message: string }} CsvError
 */

/**
 * Parses a bank statement CSV.
 * @param {Buffer} buffer
 * @returns {{ lines: CsvLine[], errors: CsvError[] }}
 */
export function parseStatementCsv(buffer) {
  /** @type {CsvError[]} */
  const errors = [];
  const fail = (/** @type {number} */ row, /** @type {string} */ message) => {
    if (errors.length < MAX_ERRORS) errors.push({ row, message });
  };
  if (buffer.length > MAX_CSV_BYTES) {
    return { lines: [], errors: [{ row: 0, message: 'The file is larger than 2 MB.' }] };
  }
  if (buffer.includes(0)) {
    return { lines: [], errors: [{ row: 0, message: 'This is not a CSV text file.' }] };
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return { lines: [], errors: [{ row: 0, message: 'Save the statement as a UTF-8 CSV file.' }] };
  }
  const { rows, error } = splitCsv(text);
  if (error) return { lines: [], errors: [{ row: 0, message: error }] };

  const nonEmpty = rows
    .map((cells, index) => ({ cells, row: index + 1 }))
    .filter((r) => r.cells.some((c) => c.trim() !== ''));
  if (!nonEmpty.length) return { lines: [], errors: [{ row: 0, message: 'The file is empty.' }] };

  const [header, ...data] = nonEmpty;
  /** @type {Partial<Record<'date' | 'description' | 'reference' | 'amount' | 'in' | 'out', number>>} */
  const col = {};
  header.cells.forEach((c, index) => {
    const field = HEADERS[cleanText(c).toLowerCase()];
    if (field && col[field] === undefined) col[field] = index;
  });
  const signed = col.amount !== undefined;
  if (col.date === undefined || (!signed && (col.in === undefined || col.out === undefined))) {
    return {
      lines: [],
      errors: [
        {
          row: header.row,
          message:
            'The first row must name the columns: date, description, reference and amount (or in and out).',
        },
      ],
    };
  }
  if (!data.length) return { lines: [], errors: [{ row: 0, message: 'The file has no lines.' }] };
  if (data.length > MAX_CSV_ROWS) {
    return {
      lines: [],
      errors: [{ row: 0, message: `A statement can have at most ${MAX_CSV_ROWS} lines.` }],
    };
  }

  /** @type {CsvLine[]} */
  const lines = [];
  const cell = (/** @type {string[]} */ cells, /** @type {number | undefined} */ index) =>
    index === undefined ? '' : (cells[index] ?? '');
  for (const { cells, row } of data) {
    const date = parseDate(cell(cells, col.date));
    if (!date) {
      fail(row, 'Enter the date like 2026-12-31 or 31/12/2026 (years 2000 to 2100).');
      continue;
    }
    let amount;
    if (signed) {
      amount = parseAmount(cell(cells, col.amount));
      if (!amount || amount === '0.00') {
        fail(row, 'Enter an amount other than zero, like 1500.50 or -1500.50.');
        continue;
      }
    } else {
      const inText = cell(cells, col.in).trim();
      const outText = cell(cells, col.out).trim();
      const moneyIn = inText ? parseAmount(inText) : '0.00';
      const moneyOut = outText ? parseAmount(outText) : '0.00';
      if (
        !moneyIn ||
        !moneyOut ||
        moneyIn.startsWith('-') ||
        moneyOut.startsWith('-') ||
        (moneyIn === '0.00') === (moneyOut === '0.00')
      ) {
        fail(row, 'Enter one amount in the in or the out column, not both.');
        continue;
      }
      amount = moneyIn !== '0.00' ? moneyIn : `-${moneyOut}`;
    }
    const reference = cleanText(cell(cells, col.reference));
    const description = cleanText(cell(cells, col.description)) || reference || 'Bank line';
    if (description.length > 500) {
      fail(row, 'The description is longer than 500 characters.');
      continue;
    }
    if (reference.length > 100) {
      fail(row, 'The reference is longer than 100 characters.');
      continue;
    }
    lines.push({ date, description, reference: reference || null, amount });
  }
  return { lines: errors.length ? [] : lines, errors };
}
