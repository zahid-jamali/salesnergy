// Pure helpers for the report and bank reconciliation screens (goal 21).
// Contract: docs/planning/goal-21-plan.md. Money stays exact text: sums use the shared decimal helpers.
import { decAdd, decCmp, decIsZero, decSub } from '@salesnergy/shared';
import { formatAmount } from '../lib/money.js';

// ---------------------------------------------------------------------------------------------
// Money

/** True when the value is a plain decimal number written as text. @param {unknown} v */
export const isDecimalText = (v) =>
  (typeof v === 'string' || typeof v === 'number') && /^-?\d+(\.\d+)?$/.test(String(v).trim());

/**
 * Exact amount for display, rounded to 2 places: '1234.5' -> '1,234.50'. Empty for missing values.
 * @param {unknown} v
 */
export function money(v) {
  if (v === null || v === undefined || v === '') return '';
  if (!isDecimalText(v)) return String(v);
  return formatAmount(decAdd(String(v).trim(), '0', 2));
}

/** Adds exact amounts (missing values count as zero). @param {unknown[]} values */
export function sumAmounts(values) {
  return values.reduce(
    (/** @type {string} */ acc, v) => (isDecimalText(v) ? decAdd(acc, String(v), 2) : acc),
    '0.00',
  );
}

/** @param {unknown} v */
export const isZeroAmount = (v) => !isDecimalText(v) || decIsZero(String(v));

// ---------------------------------------------------------------------------------------------
// Dates and filters

/** @param {string | null | undefined} v */
const isoOrEmpty = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');

/** @param {Date} d */
const iso = (d) => {
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** @param {string | null} v */
const uuidOrEmpty = (v) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : '');

/**
 * @typedef {{ name: string, title: string, text: string, dates: 'period' | 'asOf', layout: 'sections' | 'table' | 'statement',
 *   compare?: boolean, party?: 'customer' | 'vendor', moneyAccount?: boolean, columns?: Column[] }} ReportDef
 * @typedef {{ key: string, label: string, type?: 'text' | 'amount' | 'date' | 'source' | 'withholding', keys?: string[] }} Column
 */

const DATE = /** @type {const} */ ('date');
const AMOUNT = /** @type {const} */ ('amount');

/** @type {Column[]} */
const AGEING_BUCKETS = [
  { key: 'current', label: 'Not yet due', type: AMOUNT, keys: ['notDue'] },
  { key: 'days1to30', label: '1–30 days', type: AMOUNT, keys: ['d1to30', 'd1_30', 'days1_30'] },
  { key: 'days31to60', label: '31–60 days', type: AMOUNT, keys: ['d31to60', 'd31_60'] },
  { key: 'days61to90', label: '61–90 days', type: AMOUNT, keys: ['d61to90', 'd61_90'] },
  {
    key: 'over90',
    label: 'Over 90 days',
    type: AMOUNT,
    keys: ['days90plus', 'd90plus', 'over_90'],
  },
  { key: 'total', label: 'Total', type: AMOUNT, keys: ['balance'] },
];

/** @type {Column[]} */
const STATEMENT_COLUMNS = [
  { key: 'date', label: 'Date', type: DATE },
  { key: 'number', label: 'Document', keys: ['documentNumber', 'reference'] },
  { key: 'description', label: 'Details', type: 'source', keys: ['memo', 'type', 'source'] },
  { key: 'debit', label: 'Debit', type: AMOUNT },
  { key: 'credit', label: 'Credit', type: AMOUNT },
  { key: 'balance', label: 'Balance', type: AMOUNT, keys: ['runningBalance'] },
];

/** Every report, in the order the reports hub shows them. @type {readonly ReportDef[]} */
export const REPORTS = Object.freeze([
  {
    name: 'trial-balance',
    title: 'Trial balance',
    text: 'Debit and credit balances by account on a date.',
    dates: 'asOf',
    layout: 'table',
    columns: [
      { key: 'code', label: 'Code' },
      { key: 'name', label: 'Account' },
      { key: 'debit', label: 'Debit', type: AMOUNT },
      { key: 'credit', label: 'Credit', type: AMOUNT },
    ],
  },
  {
    name: 'profit-and-loss',
    title: 'Profit and loss',
    text: 'Income minus expenses for a period, with an optional period to compare.',
    dates: 'period',
    layout: 'sections',
    compare: true,
  },
  {
    name: 'balance-sheet',
    title: 'Balance sheet',
    text: 'What the company owns and owes on a date.',
    dates: 'asOf',
    layout: 'sections',
  },
  {
    name: 'cash-flow',
    title: 'Cash flow',
    text: 'Money in and out of cash and bank accounts, by where it came from.',
    dates: 'period',
    layout: 'table',
    columns: [
      { key: 'source', label: 'From', type: 'source', keys: ['label', 'name'] },
      { key: 'moneyIn', label: 'Money in', type: AMOUNT, keys: ['in', 'inflow'] },
      { key: 'moneyOut', label: 'Money out', type: AMOUNT, keys: ['out', 'outflow'] },
      { key: 'net', label: 'Net', type: AMOUNT },
    ],
  },
  {
    name: 'ar-ageing',
    title: 'Customer ageing',
    text: 'Unpaid customer invoices by how many days they are late.',
    dates: 'asOf',
    layout: 'table',
    columns: [
      { key: 'partyName', label: 'Customer', keys: ['customerName', 'name'] },
      ...AGEING_BUCKETS,
    ],
  },
  {
    name: 'ap-ageing',
    title: 'Vendor ageing',
    text: 'Unpaid vendor bills by how many days they are late.',
    dates: 'asOf',
    layout: 'table',
    columns: [
      { key: 'partyName', label: 'Vendor', keys: ['vendorName', 'name'] },
      ...AGEING_BUCKETS,
    ],
  },
  {
    name: 'customer-statement',
    title: 'Customer statement',
    text: 'Invoices, credit notes and receipts of one customer, with the running balance.',
    dates: 'period',
    layout: 'statement',
    party: 'customer',
    columns: STATEMENT_COLUMNS,
  },
  {
    name: 'vendor-statement',
    title: 'Vendor statement',
    text: 'Bills and payments of one vendor, with the running balance.',
    dates: 'period',
    layout: 'statement',
    party: 'vendor',
    columns: STATEMENT_COLUMNS,
  },
  {
    name: 'cash-book',
    title: 'Cash and bank book',
    text: 'Every payment in and out of one cash or bank account, with the running balance.',
    dates: 'period',
    layout: 'statement',
    moneyAccount: true,
    columns: [
      { key: 'date', label: 'Date', type: DATE },
      { key: 'number', label: 'Journal', keys: ['entryNumber', 'journalNumber'] },
      { key: 'memo', label: 'Details', type: 'source', keys: ['description', 'source'] },
      { key: 'moneyIn', label: 'Money in', type: AMOUNT, keys: ['debit'] },
      { key: 'moneyOut', label: 'Money out', type: AMOUNT, keys: ['credit'] },
      { key: 'balance', label: 'Balance', type: AMOUNT, keys: ['runningBalance'] },
    ],
  },
  {
    name: 'day-book',
    title: 'Day book',
    text: 'Every journal posted between two dates.',
    dates: 'period',
    layout: 'table',
    columns: [
      { key: 'date', label: 'Date', type: DATE },
      { key: 'number', label: 'Journal', keys: ['entryNumber', 'journalNumber'] },
      { key: 'accountName', label: 'Account', keys: ['account', 'accountLabel'] },
      { key: 'memo', label: 'Details', type: 'source', keys: ['description', 'source'] },
      { key: 'debit', label: 'Debit', type: AMOUNT },
      { key: 'credit', label: 'Credit', type: AMOUNT },
    ],
  },
  {
    name: 'sales-tax',
    title: 'Sales tax',
    text: 'Tax on sales minus tax on purchases, by rate and month, for your tax consultant.',
    dates: 'period',
    layout: 'table',
    columns: [
      { key: 'month', label: 'Month', keys: ['period'] },
      { key: 'rate', label: 'Tax', keys: ['taxName', 'name', 'ratePercent'] },
      { key: 'outputTax', label: 'Tax on sales', type: AMOUNT, keys: ['output'] },
      { key: 'inputTax', label: 'Tax on purchases', type: AMOUNT, keys: ['input'] },
      { key: 'net', label: 'To pay', type: AMOUNT, keys: ['payable', 'netTax'] },
    ],
  },
  {
    name: 'withholding',
    title: 'Withholding tax',
    text: 'Tax deducted by customers and deducted from vendors, by month and party.',
    dates: 'period',
    layout: 'table',
    columns: [
      { key: 'month', label: 'Month', keys: ['period'] },
      {
        key: 'partyName',
        label: 'Customer or vendor',
        keys: ['customerName', 'vendorName', 'name'],
      },
      { key: 'direction', label: 'Type', type: 'withholding', keys: ['kind', 'type'] },
      { key: 'amount', label: 'Amount', type: AMOUNT, keys: ['taxAmount', 'withheld'] },
    ],
  },
]);

/** @param {string | undefined} name */
export const findReport = (name) => REPORTS.find((r) => r.name === name) ?? null;

/**
 * @typedef {{ from: string, to: string, asOf: string, compareFrom: string, compareTo: string, partyId: string, accountId: string }} ReportFilters
 */

/**
 * Filters from the address bar, with defaults: this month up to today, or today.
 * @param {URLSearchParams} params @param {Date} [now] @returns {ReportFilters}
 */
export function readReportFilters(params, now = new Date()) {
  const today = iso(now);
  const monthStart = `${today.slice(0, 8)}01`;
  return {
    from: isoOrEmpty(params.get('from')) || monthStart,
    to: isoOrEmpty(params.get('to')) || today,
    asOf: isoOrEmpty(params.get('asOf')) || today,
    compareFrom: isoOrEmpty(params.get('compareFrom')),
    compareTo: isoOrEmpty(params.get('compareTo')),
    partyId: uuidOrEmpty(params.get('partyId')),
    accountId: uuidOrEmpty(params.get('accountId')),
  };
}

/**
 * Address bar values for the filters that apply to this report (empty ones left out).
 * @param {ReportFilters} f @param {ReportDef} report @returns {Record<string, string>}
 */
export function reportFiltersToParams(f, report) {
  /** @type {Record<string, string>} */
  const out = {};
  const set = (/** @type {string} */ k, /** @type {string} */ v) => {
    if (v) out[k] = v;
  };
  if (report.dates === 'asOf') set('asOf', f.asOf);
  else {
    set('from', f.from);
    set('to', f.to);
  }
  if (report.compare) {
    set('compareFrom', f.compareFrom);
    set('compareTo', f.compareTo);
  }
  if (report.party) set('partyId', f.partyId);
  if (report.moneyAccount) set('accountId', f.accountId);
  return out;
}

/**
 * What the report needs before it can run, in plain words; null when it can run.
 * @param {ReportFilters} f @param {ReportDef} report
 */
export function reportFilterProblem(f, report) {
  if (report.party && !f.partyId) return `Choose a ${report.party} to see the statement.`;
  if (report.moneyAccount && !f.accountId) return 'Choose a cash or bank account.';
  if (report.dates === 'period' && f.from > f.to)
    return 'The "From" date must be on or before the "To" date.';
  if (report.compare && (f.compareFrom || f.compareTo)) {
    if (!f.compareFrom || !f.compareTo) return 'Fill in both compare dates, or leave both empty.';
    if (f.compareFrom > f.compareTo)
      return 'The compare "From" date must be on or before its "To" date.';
  }
  return null;
}

/**
 * The query to send to GET /reports/:name.
 * @param {ReportFilters} f @param {ReportDef} report @returns {Record<string, string>}
 */
export function reportQuery(f, report) {
  /** @type {Record<string, string>} */
  const q = {};
  if (report.dates === 'asOf') q.asOf = f.asOf;
  else {
    q.from = f.from;
    q.to = f.to;
  }
  if (report.compare && f.compareFrom && f.compareTo) {
    q.compareFrom = f.compareFrom;
    q.compareTo = f.compareTo;
  }
  if (report.party === 'customer') q.customerId = f.partyId;
  if (report.party === 'vendor') q.vendorId = f.partyId;
  if (report.moneyAccount) q.accountId = f.accountId;
  return q;
}

/** "profit-and-loss-2026-07-01-to-2026-07-31.csv" @param {ReportDef} report @param {ReportFilters} f */
export function csvFileName(report, f) {
  const when = report.dates === 'asOf' ? f.asOf : `${f.from}-to-${f.to}`;
  return `${report.name}-${when}.csv`;
}

// ---------------------------------------------------------------------------------------------
// Reading report data (defensive: the API shape may change a little)

/**
 * The first value found under the column key or one of its other names.
 * @param {any} row @param {Column} col
 */
export function cellValue(row, col) {
  if (!row || typeof row !== 'object') return undefined;
  for (const k of [col.key, ...(col.keys ?? [])]) {
    if (row[k] !== undefined && row[k] !== null) return row[k];
  }
  // Ageing buckets may come nested: { buckets: { current, days1to30, ... } }.
  if (row.buckets && typeof row.buckets === 'object') return cellValue(row.buckets, { ...col });
  return undefined;
}

/**
 * The table rows of a report: data.rows, data.lines, data.entries or a bare array.
 * Journals with nested lines (day book) are flattened, one row per line.
 * @param {any} data @returns {any[]}
 */
export function reportRows(data) {
  const list = Array.isArray(data)
    ? data
    : (data?.rows ??
      data?.lines ??
      data?.entries ??
      data?.groups ??
      data?.parties ??
      data?.accounts ??
      (data?.receivable && data?.payable
        ? [
            ...data.receivable.map((r) => ({ ...r, direction: 'receivable' })),
            ...data.payable.map((r) => ({ ...r, direction: 'payable' })),
          ]
        : []));
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) =>
    Array.isArray(r?.lines)
      ? r.lines.map((/** @type {any} */ l, /** @type {number} */ i) => ({
          ...l,
          date: l.date ?? r.date,
          number: i === 0 ? (l.number ?? r.number) : '',
          memo: l.memo ?? r.memo,
          source: l.source ?? r.source,
          id: l.id ?? `${r.id ?? r.number}-${i}`,
        }))
      : [r],
  );
}

const SECTION_KEYS = ['income', 'expenses', 'expense', 'assets', 'liabilities', 'equity'];

/** @param {string} key */
export function humanize(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Sections of a financial statement (profit and loss, balance sheet), each with rows and a total.
 * Accepts data.sections, or data.income / data.expenses / data.assets ... as arrays or { rows, total }.
 * @param {any} data
 * @returns {{ key: string, title: string, rows: any[], total: unknown, compareTotal: unknown }[]}
 */
export function reportSections(data) {
  /** @param {any} s @param {string} key */
  const norm = (s, key) => {
    const rows = Array.isArray(s) ? s : (s?.rows ?? s?.accounts ?? s?.lines ?? []);
    return {
      key: s?.key ?? s?.type ?? key,
      title: s?.title ?? s?.label ?? s?.name ?? humanize(s?.type ?? key),
      rows: Array.isArray(rows) ? rows : [],
      total: Array.isArray(s) ? sumAmounts(s.map((r) => r?.amount)) : (s?.total ?? s?.amount),
      compareTotal: Array.isArray(s)
        ? s.some((r) => isDecimalText(r?.compareAmount))
          ? sumAmounts(s.map((r) => r.compareAmount))
          : undefined
        : s?.compareTotal,
    };
  };
  if (Array.isArray(data?.sections)) {
    return data.sections.map((/** @type {any} */ s, /** @type {number} */ i) => norm(s, `s${i}`));
  }
  return SECTION_KEYS.filter((k) => data?.[k]).map((k) => norm(data[k], k));
}

/**
 * Summary lines (net profit, totals) from data.totals, or from top-level amount fields.
 * @param {any} data @returns {{ key: string, label: string, value: unknown, compare?: unknown }[]}
 */
export function summaryLines(data) {
  const LABELS = /** @type {Record<string, string>} */ ({
    totalIncome: 'Total income',
    income: 'Total income',
    totalExpenses: 'Total expenses',
    expenses: 'Total expenses',
    netProfit: 'Net profit',
    profit: 'Net profit',
    totalAssets: 'Total assets',
    assets: 'Total assets',
    totalLiabilities: 'Total liabilities',
    liabilities: 'Total liabilities',
    totalEquity: 'Total equity',
    equity: 'Total equity',
    liabilitiesAndEquity: 'Liabilities and equity',
    totalLiabilitiesAndEquity: 'Total liabilities and equity',
    totalInflow: 'Total money in',
    totalOutflow: 'Total money out',
    netChange: 'Net change',
    totalReceivable: 'Deducted by customers',
    totalPayable: 'Deducted from vendors',
    currentYearProfit: 'Profit this year',
    openingBalance: 'Opening balance',
    closingBalance: 'Closing balance',
    moneyIn: 'Money in',
    moneyOut: 'Money out',
    net: 'Net change',
  });
  const totals =
    data?.totals ??
    Object.fromEntries(
      Object.keys(LABELS)
        .filter((key) => isDecimalText(data?.[key]))
        .map((key) => [key, data[key]]),
    );
  const compare = data?.compare ?? data?.compareTotals ?? totals.compare ?? null;
  return Object.entries(totals)
    .filter(([k, v]) => k !== 'compare' && isDecimalText(v))
    .map(([k, v]) => ({
      key: k,
      label: LABELS[k] ?? humanize(k),
      value: v,
      compare: compare?.[k],
    }));
}

/** "Deducted by customer" @param {unknown} v */
export function withholdingLabel(v) {
  const t = String(v ?? '');
  if (['receivable', 'customer', 'deducted_by_customer'].includes(t)) return 'Deducted by customer';
  if (['payable', 'vendor', 'deducted_from_vendor'].includes(t)) return 'Deducted from vendor';
  return t;
}

// ---------------------------------------------------------------------------------------------
// Bank reconciliation

/**
 * Signed amount of a bank statement line: money in is positive, money out negative.
 * @param {any} l
 */
export function bankLineAmount(l) {
  if (isDecimalText(l?.amount)) return decAdd(String(l.amount), '0', 2);
  const inn = l?.amountIn ?? l?.moneyIn ?? l?.credit ?? '0';
  const out = l?.amountOut ?? l?.moneyOut ?? l?.debit ?? '0';
  return decSub(isDecimalText(inn) ? String(inn) : '0', isDecimalText(out) ? String(out) : '0', 2);
}

/**
 * Signed amount of a book (journal) line on the bank account: debit is money in.
 * @param {any} l
 */
export function bookLineAmount(l) {
  if (isDecimalText(l?.amount)) return decAdd(String(l.amount), '0', 2);
  const dr = isDecimalText(l?.debit) ? String(l.debit) : '0';
  const cr = isDecimalText(l?.credit) ? String(l.credit) : '0';
  return decSub(dr, cr, 2);
}

/** Status of a bank line: 'matched', 'adjusted' or 'open'. @param {any} l */
export function bankLineStatus(l) {
  const s = String(l?.status ?? l?.matchStatus ?? '');
  if (s === 'matched' || s === 'adjusted') return s;
  if (s === 'unmatched' || s === 'open') return 'open';
  if (l?.match?.kind === 'adjustment' || l?.adjustmentEntryId || l?.adjusted) return 'adjusted';
  if (l?.matchId || l?.match || (Array.isArray(l?.matches) && l.matches.length > 0))
    return 'matched';
  return 'open';
}

/** @param {string} status */
export const bankLineStatusLabel = (status) =>
  ({ matched: 'Matched', adjusted: 'Adjusted', open: 'Not matched' })[status] ?? status;

/** The match id to undo for a bank line, if any. @param {any} l */
export function bankLineMatchId(l) {
  return (
    l?.matchId ?? l?.match?.id ?? (Array.isArray(l?.matches) ? l.matches[0]?.id : null) ?? null
  );
}

/** Days between two YYYY-MM-DD dates (absolute). @param {string} a @param {string} b */
export function daysApart(a, b) {
  const ta = Date.parse(`${String(a).slice(0, 10)}T00:00:00Z`);
  const tb = Date.parse(`${String(b).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity;
  return Math.round(Math.abs(ta - tb) / 86400000);
}

/**
 * Suggested book lines for a bank line: the server's suggestion when given,
 * otherwise one unmatched book line with the same amount within 3 days.
 * @param {any} line bank line @param {any[]} bookLines unmatched book lines @param {any} [data] statement
 * @returns {string[]} journal line ids
 */
export function suggestedMatch(line, bookLines, data) {
  const fromLine = line?.suggestedJournalLineIds ?? line?.suggestions;
  if (Array.isArray(fromLine) && fromLine.length > 0) {
    const candidate = fromLine.find((s) => typeof s === 'string' || s?.id || s?.journalLineId);
    if (candidate)
      return [
        typeof candidate === 'string' ? candidate : (candidate.id ?? candidate.journalLineId),
      ];
  }
  const fromData = Array.isArray(data?.suggestions)
    ? data.suggestions.find((/** @type {any} */ s) => s?.statementLineId === line?.id)
    : null;
  if (Array.isArray(fromData?.journalLineIds) && fromData.journalLineIds.length > 0) {
    return fromData.journalLineIds;
  }
  const amount = bankLineAmount(line);
  const hit = (bookLines ?? []).find(
    (b) => decCmp(bookLineAmount(b), amount) === 0 && daysApart(b?.date, line?.date) <= 3,
  );
  return hit ? [hit.id] : [];
}

/**
 * Totals for a manual match: the chosen book lines must add up to the bank line.
 * @param {any} line @param {any[]} bookLines @param {string[]} selectedIds
 * @returns {{ total: string, difference: string, ok: boolean }}
 */
export function matchSelection(line, bookLines, selectedIds) {
  const chosen = (bookLines ?? []).filter((b) => selectedIds.includes(b.id));
  const total = sumAmounts(chosen.map(bookLineAmount));
  const difference = line ? decSub(bankLineAmount(line), total, 2) : '0.00';
  return { total, difference, ok: Boolean(line) && chosen.length > 0 && decIsZero(difference) };
}

/**
 * Difference still to explain: statement closing balance minus (opening balance + reconciled lines).
 * Uses the server's figure when it sends one.
 * @param {any} statement
 */
export function reconDifference(statement) {
  if (isDecimalText(statement?.difference)) return decAdd(String(statement.difference), '0', 2);
  const lines = /** @type {any[]} */ (statement?.lines ?? []);
  const done = sumAmounts(lines.filter((l) => bankLineStatus(l) !== 'open').map(bankLineAmount));
  const opening = isDecimalText(statement?.openingBalance) ? String(statement.openingBalance) : '0';
  const closing = isDecimalText(statement?.closingBalance) ? String(statement.closingBalance) : '0';
  return decSub(closing, decAdd(opening, done, 2), 2);
}

/** @param {any} statement */
export const isStatementClosed = (statement) =>
  statement?.status === 'closed' || Boolean(statement?.closedAt);

/**
 * @typedef {{ key: string, date: string, description: string, reference: string, moneyIn: string, moneyOut: string }} DraftBankLine
 */

let bankSeq = 0;
/** @returns {DraftBankLine} */
export function emptyBankLine() {
  bankSeq += 1;
  return {
    key: `b${bankSeq}`,
    date: '',
    description: '',
    reference: '',
    moneyIn: '',
    moneyOut: '',
  };
}

/** @param {string} v */
const clean = (v) =>
  String(v ?? '')
    .replace(/[,\s]/g, '')
    .replace(/\.$/, '');
const AMOUNT_RE = /^\d{1,16}(\.\d{1,2})?$/;

/**
 * Checks a new statement typed by hand. Blank lines are ignored.
 * @param {{ moneyAccountId: string, startDate: string, endDate: string, openingBalance: string, closingBalance: string }} head
 * @param {DraftBankLine[] | null} lines null when a CSV file is used
 * @returns {{ ok: boolean, error: string | null, body: any }}
 */
export function statementDraft(head, lines) {
  const fail = (/** @type {string} */ error) => ({ ok: false, error, body: null });
  if (!head.moneyAccountId) return fail('Choose the bank account.');
  if (!head.startDate || !head.endDate) return fail('Fill in the statement dates.');
  if (head.startDate > head.endDate)
    return fail('The start date must be on or before the end date.');
  const signed = /^-?\d{1,16}(\.\d{1,2})?$/;
  const opening = clean(head.openingBalance);
  const closing = clean(head.closingBalance);
  if (opening && !signed.test(opening))
    return fail('Opening balance must be a number like 15000 or 15000.50.');
  if (!signed.test(closing))
    return fail('Closing balance must be a number like 15000 or 15000.50.');
  const body = {
    bankAccountId: head.moneyAccountId,
    periodStart: head.startDate,
    periodEnd: head.endDate,
    ...(opening ? { openingBalance: opening } : {}),
    closingBalance: closing,
  };
  if (lines === null) return { ok: true, error: null, body };
  const used = lines.filter(
    (l) =>
      l.date || l.description.trim() || l.reference.trim() || clean(l.moneyIn) || clean(l.moneyOut),
  );
  if (used.length === 0)
    return fail('Add at least one line, or upload the CSV file from your bank.');
  /** @type {any[]} */
  const out = [];
  for (const [i, l] of used.entries()) {
    const n = i + 1;
    const inn = clean(l.moneyIn) || '0';
    const outAmt = clean(l.moneyOut) || '0';
    if (!l.date) return fail(`Line ${n}: fill in the date.`);
    if (!l.description.trim()) return fail(`Line ${n}: enter a description.`);
    if (l.date < head.startDate || l.date > head.endDate) {
      return fail(`Line ${n}: the date must be inside the statement dates.`);
    }
    if (!AMOUNT_RE.test(inn) || !AMOUNT_RE.test(outAmt)) {
      return fail(`Line ${n}: amounts must be numbers like 1500 or 1500.50.`);
    }
    if (decIsZero(inn) === decIsZero(outAmt)) {
      return fail(`Line ${n}: fill in either money in or money out.`);
    }
    out.push({
      date: l.date,
      description: l.description.trim(),
      reference: l.reference.trim() || null,
      amount: decSub(inn, outAmt, 2),
    });
  }
  return { ok: true, error: null, body: { ...body, lines: out } };
}

/** Plain-word check of a chosen CSV file. @param {{ name?: string, size: number } | null} file */
export function csvFileProblem(file) {
  if (!file) return 'Choose the CSV file from your bank.';
  if (!/\.csv$/i.test(file.name ?? '')) return 'The file must be a CSV file (ending in .csv).';
  if (file.size > 2 * 1024 * 1024)
    return 'The file is larger than 2 MB. Split it into two statements.';
  return null;
}
