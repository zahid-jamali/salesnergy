// Pure helpers for the finance screens (goal 19). Contract: docs/planning/goal-19-plan.md.
// Money stays exact text end to end: sums use the shared decimal helpers, never JavaScript numbers.
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPES,
  JOURNAL_SOURCES,
  checkJournalBalance,
  decSub,
} from '@salesnergy/shared';

// ---------------------------------------------------------------------------------------------
// Permissions

export const FINANCE_VIEW_KEYS = Object.freeze([
  'finance.account.view',
  'finance.journal.view',
  'finance.invoice.view',
  'finance.receipt.view',
  'finance.payable.view',
  'finance.expense.view',
  'finance.report.view',
  'finance.bank.reconcile',
]);

/**
 * The finance sections this person may open, in the order the hub shows them.
 * @param {(key: string) => boolean} can
 * @returns {{ to: string, title: string, text: string }[]}
 */
export function financeSections(can) {
  /** @type {{ to: string, title: string, text: string }[]} */
  const out = [];
  if (can('finance.invoice.view')) {
    out.push({
      to: '/invoices',
      title: 'Invoices',
      text: 'Invoices to customers and credit notes.',
    });
  }
  if (can('finance.receipt.view')) {
    out.push({
      to: '/receipts',
      title: 'Receipts',
      text: 'Money received from customers, and cheques.',
    });
    out.push({
      to: '/finance/money-accounts',
      title: 'Money accounts',
      text: 'Cash, bank and petty cash balances, and moving money.',
    });
  }
  if (can('finance.payable.view')) {
    out.push({ to: '/bills', title: 'Bills', text: 'Bills from vendors that you have to pay.' });
    out.push({
      to: '/vendor-payments',
      title: 'Vendor payments',
      text: 'Money paid to vendors for their bills.',
    });
  }
  if (can('finance.expense.view')) {
    out.push({
      to: '/expenses',
      title: 'Expenses',
      text: 'Spending paid from cash, bank or petty cash.',
    });
  }
  if (can('finance.account.view')) {
    out.push({
      to: '/finance/accounts',
      title: 'Chart of accounts',
      text: 'The accounts your books are kept in.',
    });
    out.push({
      to: '/finance/periods',
      title: 'Months and locking',
      text: 'Lock a month when its books are final.',
    });
  }
  if (can('finance.journal.view')) {
    out.push({
      to: '/finance/journals',
      title: 'Journals',
      text: 'Every posting, and manual journals.',
    });
    out.push({ to: '/finance/ledger', title: 'Ledger', text: 'All postings to one account.' });
    out.push({
      to: '/finance/trial-balance',
      title: 'Trial balance',
      text: 'Balances of every account on a date.',
    });
  }
  if (can('finance.report.view')) {
    out.push({
      to: '/finance/reports',
      title: 'Reports',
      text: 'Profit and loss, balance sheet, statements, ageing, books and tax.',
    });
  }
  if (can('finance.bank.reconcile')) {
    out.push({
      to: '/finance/bank-reconciliation',
      title: 'Bank reconciliation',
      text: 'Match your bank statement with your books.',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Dates

/** Today as YYYY-MM-DD in the browser's calendar. @param {Date} [now] */
export function todayIso(now = new Date()) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** @param {string | null} v */
const isoOrEmpty = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "July 2026" from '2026-07-01'. @param {string | null | undefined} startDate */
export function monthLabel(startDate) {
  const m = /^(\d{4})-(\d{2})/.exec(startDate ?? '');
  if (!m) return startDate ?? '';
  return `${MONTHS[Number.parseInt(m[2], 10) - 1] ?? m[2]} ${m[1]}`;
}

/**
 * Fiscal years to offer: two back and one ahead of the given year.
 * @param {number} year
 */
export function yearChoices(year) {
  return [year - 2, year - 1, year, year + 1];
}

/** "2026-27" for a fiscal year that does not start in January, else "2026". @param {number} year @param {any[]} periods */
export function fiscalYearLabel(year, periods) {
  const first = periods?.[0]?.startDate ?? '';
  const last = periods?.[periods.length - 1]?.endDate ?? '';
  const a = first.slice(0, 4);
  const b = last.slice(0, 4);
  if (a && b && a !== b) return `${a}-${b.slice(2)}`;
  return String(year);
}

// ---------------------------------------------------------------------------------------------
// Accounts

/** @param {string} type */
export function accountTypeLabel(type) {
  return ACCOUNT_TYPE_LABELS[/** @type {keyof typeof ACCOUNT_TYPE_LABELS} */ (type)] ?? type;
}

/**
 * Accounts grouped by type in the standard order, each group sorted by code.
 * @param {any[] | null | undefined} accounts
 * @returns {{ type: string, label: string, accounts: any[] }[]}
 */
export function groupAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return ACCOUNT_TYPES.map((type) => ({
    type,
    label: accountTypeLabel(type),
    accounts: list
      .filter((a) => a?.type === type)
      .sort((a, b) => String(a.code).localeCompare(String(b.code), 'en', { numeric: true })),
  })).filter((g) => g.accounts.length > 0);
}

/** "1100 · Cash" @param {any} a */
export function accountLabel(a) {
  if (!a) return '';
  return [a.code ?? a.accountCode, a.name ?? a.accountName].filter(Boolean).join(' · ');
}

/**
 * The fields to send when editing an account. System accounts may only change their name.
 * Null when nothing changed.
 * @param {any} account @param {{ code: string, name: string, type: string }} form
 */
export function accountChanges(account, form) {
  /** @type {Record<string, string | number>} */
  const out = {};
  if (form.name.trim() !== account.name) out.name = form.name.trim();
  if (!account.isSystem) {
    if (form.code.trim() !== account.code) out.code = form.code.trim();
    if (form.type !== account.type) out.type = form.type;
  }
  if (Object.keys(out).length === 0) return null;
  return { version: account.version, ...out };
}

// ---------------------------------------------------------------------------------------------
// Journals

/** @param {string} source */
export function sourceLabel(source) {
  return (
    {
      manual: 'Manual journal',
      invoice: 'Invoice',
      credit_note: 'Credit note',
      reversal: 'Reversal',
      receipt: 'Receipt',
      cheque_clearing: 'Cheque cleared',
      money_transfer: 'Money moved',
      bill: 'Bill',
      vendor_payment: 'Vendor payment',
      expense: 'Expense',
      bank_adjustment: 'Bank adjustment',
    }[source] ?? source
  );
}

export const JOURNAL_FILTER_SOURCES = Object.freeze(['all', ...JOURNAL_SOURCES]);

/** @typedef {{ search: string, source: string, from: string, to: string, page: number }} JournalFilters */

/** @param {URLSearchParams} params @returns {JournalFilters} */
export function readJournalFilters(params) {
  const source = params.get('source') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    search: (params.get('search') ?? '').trim().slice(0, 100),
    source: JOURNAL_FILTER_SOURCES.includes(source) ? source : 'all',
    from: isoOrEmpty(params.get('from')),
    to: isoOrEmpty(params.get('to')),
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/** @param {JournalFilters} f @returns {Record<string, string>} */
export function journalFiltersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.search) out.search = f.search;
  if (f.source !== 'all') out.source = f.source;
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  if (f.page > 1) out.page = String(f.page);
  return out;
}

/** Strips thousands separators and spaces: "1,500.5 " -> "1500.5". @param {string | null | undefined} v */
export const cleanAmount = (v) => String(v ?? '').replace(/[,\s]/g, '');

/** @typedef {{ key: string, accountId: string, debit: string, credit: string, memo: string }} DraftLine */

let lineSeq = 0;
/** @returns {DraftLine} */
export function emptyLine() {
  lineSeq += 1;
  return { key: `l${lineSeq}`, accountId: '', debit: '', credit: '', memo: '' };
}

/** @param {DraftLine} l */
const isBlank = (l) => !l.accountId && !cleanAmount(l.debit) && !cleanAmount(l.credit) && !l.memo;

/**
 * Live totals for the manual journal form, with the first problem in plain words.
 * Blank rows are ignored. `ok` is true only when the journal can be saved.
 * @param {DraftLine[]} lines
 * @returns {{ ok: boolean, debit: string, credit: string, difference: string, error: string | null, lines: { accountId: string, debit: string, credit: string, memo: string | null }[] }}
 */
export function journalDraft(lines) {
  const used = (lines ?? []).filter((l) => !isBlank(l));
  const payload = used.map((l) => ({
    accountId: l.accountId,
    debit: cleanAmount(l.debit).replace(/\.$/, '') || '0',
    credit: cleanAmount(l.credit).replace(/\.$/, '') || '0',
    memo: l.memo.trim() || null,
  }));
  const bad = payload.some(
    (l) => !/^\d{1,16}(\.\d*)?$/.test(l.debit) || !/^\d{1,16}(\.\d*)?$/.test(l.credit),
  );
  if (bad) {
    return {
      ok: false,
      debit: '0.00',
      credit: '0.00',
      difference: '0.00',
      error: 'Amounts must be numbers like 1500 or 1500.50.',
      lines: payload,
    };
  }
  const r = checkJournalBalance(payload);
  const difference = decSub(r.debit, r.credit, 2);
  let error = r.error;
  if (!error && payload.some((l) => !l.accountId)) error = 'Choose an account on every line.';
  return {
    ok: error === null,
    debit: r.debit,
    credit: r.credit,
    difference,
    error,
    lines: payload,
  };
}

/** "Debits are 500.00 more than credits." @param {string} difference debit - credit */
export function differenceSentence(difference) {
  const d = String(difference ?? '0');
  if (/^-?0*(\.0*)?$/.test(d)) return 'Debits and credits are equal.';
  if (d.startsWith('-')) return `Credits are ${d.slice(1)} more than debits.`;
  return `Debits are ${d} more than credits.`;
}

// ---------------------------------------------------------------------------------------------
// Ledger and trial balance filters

/** @typedef {{ accountId: string, from: string, to: string }} LedgerFilters */

/** @param {URLSearchParams} params @returns {LedgerFilters} */
export function readLedgerFilters(params) {
  const accountId = params.get('accountId') ?? '';
  return {
    accountId: /^[0-9a-f-]{36}$/i.test(accountId) ? accountId : '',
    from: isoOrEmpty(params.get('from')),
    to: isoOrEmpty(params.get('to')),
  };
}

/** @param {LedgerFilters} f @returns {Record<string, string>} */
export function ledgerFiltersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.accountId) out.accountId = f.accountId;
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  return out;
}

/** @param {URLSearchParams} params */
export function readAsOf(params) {
  return isoOrEmpty(params.get('asOf'));
}
