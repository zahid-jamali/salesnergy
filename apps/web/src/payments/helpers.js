// Pure helpers for the goal 20 screens: money accounts, receipts, bills, vendor payments and
// expenses. Contract: docs/planning/goal-20-plan.md.
// Money stays exact text end to end: sums use the shared decimal helpers, never JavaScript numbers.
import {
  CHEQUE_STATUS_LABELS,
  METHOD_MONEY_KINDS,
  MONEY_KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  computePurchaseOrderTotals,
  decAdd,
  decCmp,
  decSub,
  receiptAllocationTotals,
} from '@salesnergy/shared';
import { cleanAmount } from '../finance/helpers.js';

// ---------------------------------------------------------------------------------------------
// Labels

const STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  submitted: 'Waiting for approval',
  approved: 'Approved',
  posted: 'Posted',
  partially_paid: 'Partly paid',
  paid: 'Paid',
  void: 'Void',
  bounced: 'Bounced',
});

/** @param {string | null | undefined} status */
export const docStatusLabel = (status) =>
  STATUS_LABELS[/** @type {keyof typeof STATUS_LABELS} */ (status ?? '')] ?? status ?? '';

/** @param {string | null | undefined} method */
export const methodLabel = (method) =>
  PAYMENT_METHOD_LABELS[/** @type {keyof typeof PAYMENT_METHOD_LABELS} */ (method ?? '')] ??
  method ??
  '';

/** @param {string | null | undefined} kind */
export const moneyKindLabel = (kind) =>
  MONEY_KIND_LABELS[/** @type {keyof typeof MONEY_KIND_LABELS} */ (kind ?? '')] ?? kind ?? '';

/** @param {string | null | undefined} status */
export const chequeStatusLabel = (status) =>
  CHEQUE_STATUS_LABELS[/** @type {keyof typeof CHEQUE_STATUS_LABELS} */ (status ?? '')] ??
  status ??
  '';

/** Status tone for a badge: 'bad', 'draft' or 'good'. @param {string} status */
export function statusTone(status) {
  if (status === 'void' || status === 'bounced') return 'bad';
  if (status === 'draft' || status === 'submitted' || status === 'approved') return 'draft';
  return 'good';
}

/**
 * Plain words for a server error. The server message is already plain; a few codes get a clearer
 * sentence about what to do next.
 * @param {unknown} err
 */
export function paymentErrorText(err) {
  const e = /** @type {{ code?: string, message?: string } | null} */ (err);
  const code = e?.code ?? '';
  const message = e?.message ?? '';
  if (code === 'NOT_ENOUGH_MONEY') {
    return `${message || 'There is not enough money in this account.'} Top it up with a transfer first, or choose another account.`;
  }
  if (code === 'APPROVAL_REQUIRED' || code === 'NEEDS_APPROVAL') {
    return `${message || 'This needs approval first.'} Use "Send for approval", then ask a manager to approve it.`;
  }
  if (code === 'SELF_APPROVAL') {
    return message || 'You cannot approve your own entry. Ask another manager.';
  }
  if (code === 'VERSION_CONFLICT' || code === 'CONFLICT') {
    return 'Someone else changed this. It has been reloaded; check it and try again.';
  }
  return message || 'Something went wrong. Please try again.';
}

// ---------------------------------------------------------------------------------------------
// List filters (search, status and page in the page address)

/** @typedef {{ search: string, status: string, page: number }} DocFilters */

/** @param {URLSearchParams} params @param {readonly string[]} statuses @returns {DocFilters} */
export function readDocFilters(params, statuses) {
  const status = params.get('status') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    search: (params.get('search') ?? '').trim().slice(0, 100),
    status: statuses.includes(status) ? status : 'all',
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/** @param {DocFilters} f @returns {Record<string, string>} */
export function docFiltersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.search) out.search = f.search;
  if (f.status && f.status !== 'all') out.status = f.status;
  if (f.page > 1) out.page = String(f.page);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Money

/** True for "1500" or "1500.5" (up to 2 decimals). @param {string} v */
export const isMoneyText = (v) => /^\d{1,16}(\.\d{1,2})?$/.test(v);

/** Cleaned amount or '' ("1,500." -> "1500"). @param {string | null | undefined} v */
export const tidyAmount = (v) => cleanAmount(v).replace(/\.$/, '');

/** @param {string | null | undefined} v */
const isPositive = (v) => isMoneyText(tidyAmount(v)) && decCmp(tidyAmount(v), '0') > 0;

/**
 * Money accounts a method may use (cash from cash or petty cash, the rest through a bank).
 * @param {any[] | null | undefined} accounts @param {string} method
 */
export function moneyAccountsForMethod(accounts, method) {
  const kinds = /** @type {readonly string[] | undefined} */ (
    METHOD_MONEY_KINDS[/** @type {keyof typeof METHOD_MONEY_KINDS} */ (method)]
  );
  const list = Array.isArray(accounts) ? accounts : [];
  return kinds ? list.filter((a) => kinds.includes(a?.kind ?? a?.moneyKind)) : list;
}

/** "1100 · Cash in hand" @param {any} a */
export function moneyAccountLabel(a) {
  if (!a) return '';
  return [a.code ?? a.moneyAccountCode, a.name ?? a.moneyAccountName].filter(Boolean).join(' · ');
}

/** Today as YYYY-MM-DD. @param {Date} [now] */
export function todayText(now = new Date()) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A cheque dated after today is post-dated: it cannot be cleared yet. @param {any} cheque @param {string} today */
export function isPostDated(cheque, today) {
  return Boolean(cheque?.date && String(cheque.date).slice(0, 10) > today);
}

/**
 * Transfer form check. Returns the request body, or an error sentence.
 * @param {{ fromAccountId: string, toAccountId: string, amount: string, date: string, memo: string }} f
 */
export function transferDraft(f) {
  const amount = tidyAmount(f.amount);
  /** @type {string | null} */
  let error = null;
  if (!f.fromAccountId || !f.toAccountId) error = 'Choose both accounts.';
  else if (f.fromAccountId === f.toAccountId) error = 'Choose two different accounts.';
  else if (!isPositive(amount)) error = 'Enter an amount above 0, like 5000 or 5000.50.';
  else if (!f.date) error = 'Choose the date.';
  return {
    ok: error === null,
    error,
    body: {
      fromAccountId: f.fromAccountId,
      toAccountId: f.toAccountId,
      amount,
      date: f.date,
      memo: f.memo.trim() || null,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Receipts

/** Invoice in another currency than the receipt (needs a rate). @param {any} inv */
export function needsRate(inv) {
  const r = String(inv?.baseRate ?? '1').trim() || '1';
  return /^\d+(\.\d+)?$/.test(r) ? decCmp(r, '1') !== 0 : true;
}

/** @typedef {{ selected: boolean, amount: string, withholding: string, rate: string }} AllocationRow */

/** A row for an open invoice or bill; ticking it settles the whole open amount. @param {any} doc @returns {AllocationRow} */
export function allocationRow(doc) {
  return {
    selected: false,
    amount: String(doc?.openAmount ?? ''),
    withholding: '',
    rate: needsRate(doc) ? String(doc?.baseRate ?? '') : '',
  };
}

/**
 * Live totals for a new receipt. `rows` is keyed by invoice id.
 * @param {string} amountText what was received
 * @param {any[]} invoices open invoices
 * @param {Record<string, AllocationRow>} rows
 * @returns {{ ok: boolean, error: string | null, received: string, allocated: string, withholding: string, unallocated: string, allocations: { invoiceId: string, amount: string, rate: string | null, withholdingAmount: string }[] }}
 */
export function receiptDraft(amountText, invoices, rows) {
  const received = tidyAmount(amountText);
  /** @type {string | null} */
  let error = null;
  if (!isPositive(received)) error = 'Enter the amount received, like 25000 or 25000.50.';
  const allocations = [];
  for (const inv of invoices ?? []) {
    const row = rows?.[inv.id];
    if (!row?.selected) continue;
    const amount = tidyAmount(row.amount);
    const wht = tidyAmount(row.withholding) || '0';
    const foreign = needsRate(inv);
    const rate = foreign ? tidyAmount(row.rate) : '1';
    const name = inv.number ? `invoice ${inv.number}` : 'an invoice';
    if (!isPositive(amount)) error ??= `Enter the amount settled for ${name}.`;
    else if ((inv.openAmount ?? null) !== null && decCmp(amount, inv.openAmount) > 0) {
      error ??= `The amount for ${name} is more than what is still to be paid.`;
    }
    if (!isMoneyText(wht)) error ??= `Withholding tax for ${name} must be a number.`;
    if (foreign && !/^\d{1,9}(\.\d{1,6})?$/.test(rate)) {
      error ??= `Enter the exchange rate for ${name}.`;
    }
    allocations.push({
      invoiceId: inv.id,
      amount,
      rate: foreign ? rate : null,
      withholdingAmount: wht,
    });
  }
  const zero = {
    received: isMoneyText(received) ? decAdd(received, '0', 2) : '0.00',
    allocated: '0.00',
    withholding: '0.00',
    unallocated: '0.00',
  };
  if (error) return { ok: false, error, ...zero, allocations };
  const t = receiptAllocationTotals(
    received,
    allocations.map((a) => ({ ...a, rate: a.rate ?? '1' })),
  );
  return {
    ok: t.ok,
    error: t.error ?? null,
    received: zero.received,
    allocated: t.allocated,
    withholding: t.withholding,
    unallocated: t.unallocated,
    allocations,
  };
}

/**
 * Which buttons a receipt shows. The server checks everything again.
 * @param {any} rc @param {boolean} canManage @param {string} today
 * @returns {('post' | 'void' | 'clear' | 'bounce')[]}
 */
export function receiptActions(rc, canManage, today) {
  if (!canManage || !rc) return [];
  if (rc.status === 'draft') return ['post', 'void'];
  if (rc.status !== 'posted') return [];
  /** @type {('post' | 'void' | 'clear' | 'bounce')[]} */
  const out = [];
  const cheque = rc.method === 'cheque' ? rc.cheque : null;
  if (cheque && (cheque.status ?? 'pending') === 'pending') {
    if (!isPostDated(cheque, today)) out.push('clear');
    out.push('bounce');
  }
  out.push('void');
  return out;
}

// ---------------------------------------------------------------------------------------------
// Vendor payments

/**
 * Live totals for a new vendor payment: what is paid out is the bills settled less the withholding
 * tax kept back. `rows` is keyed by bill id.
 * @param {any[]} bills @param {Record<string, AllocationRow>} rows
 * @returns {{ ok: boolean, error: string | null, settled: string, withholding: string, amount: string, allocations: { billId: string, amount: string, withholdingAmount: string }[] }}
 */
export function vendorPaymentDraft(bills, rows) {
  /** @type {string | null} */
  let error = null;
  let settled = '0.00';
  let withholding = '0.00';
  const allocations = [];
  for (const bill of bills ?? []) {
    const row = rows?.[bill.id];
    if (!row?.selected) continue;
    const amount = tidyAmount(row.amount);
    const wht = tidyAmount(row.withholding) || '0';
    const name = bill.number ? `bill ${bill.number}` : 'a bill';
    if (!isPositive(amount)) {
      error ??= `Enter the amount to pay for ${name}.`;
    } else if ((bill.openAmount ?? null) !== null && decCmp(amount, bill.openAmount) > 0) {
      error ??= `The amount for ${name} is more than what is still owed.`;
    }
    if (!isMoneyText(wht)) error ??= `Withholding tax for ${name} must be a number.`;
    else if (isMoneyText(amount) && decCmp(wht, amount) > 0) {
      error ??= `Withholding tax for ${name} cannot be more than the amount.`;
    }
    if (isMoneyText(amount)) settled = decAdd(settled, amount, 2);
    if (isMoneyText(wht)) withholding = decAdd(withholding, wht, 2);
    allocations.push({ billId: bill.id, amount, withholdingAmount: wht });
  }
  if (!error && allocations.length === 0) error = 'Tick at least one bill to pay.';
  const amount = decSub(settled, withholding, 2);
  return { ok: error === null, error, settled, withholding, amount, allocations };
}

// ---------------------------------------------------------------------------------------------
// Bills and expenses (lines with an account)

/** @typedef {{ key: string, description: string, accountId: string, quantity: string, unitPrice: string, taxRate: string }} BillLine */
/** @typedef {{ key: string, description: string, accountId: string, amount: string, taxRate: string }} ExpenseLine */

let seq = 0;
const nextKey = () => {
  seq += 1;
  return `p${seq}`;
};

/** @param {any} [l] @returns {BillLine} */
export function billLine(l) {
  return {
    key: nextKey(),
    description: l?.description ?? '',
    accountId: l?.accountId ?? '',
    quantity: (l?.quantity ?? null) !== null ? String(l.quantity) : '1',
    unitPrice: (l?.unitPrice ?? null) !== null ? String(l.unitPrice) : '',
    taxRate: (l?.taxRate ?? null) !== null ? String(l.taxRate) : '0',
  };
}

/** @param {any} [l] @returns {ExpenseLine} */
export function expenseLine(l) {
  return {
    key: nextKey(),
    description: l?.description ?? '',
    accountId: l?.accountId ?? '',
    amount: (l?.amount ?? null) !== null ? String(l.amount) : '',
    taxRate: (l?.taxRate ?? null) !== null ? String(l.taxRate) : '0',
  };
}

const rateOk = (/** @type {string} */ v) =>
  /^\d{1,3}(\.\d{1,2})?$/.test(v) && decCmp(v, '100') <= 0;

/**
 * Live totals and the request lines for a bill.
 * @param {BillLine[]} lines
 * @returns {{ ok: boolean, error: string | null, net: string, tax: string, total: string, lines: any[] }}
 */
export function billDraft(lines) {
  /** @type {string | null} */
  let error = null;
  const out = (lines ?? []).map((l, i) => {
    const n = i + 1;
    const quantity = tidyAmount(l.quantity);
    const unitPrice = tidyAmount(l.unitPrice);
    const taxRate = tidyAmount(l.taxRate) || '0';
    if (!l.description.trim()) error ??= `Write what line ${n} is for.`;
    if (!l.accountId) error ??= `Choose an account on line ${n}.`;
    if (!/^\d{1,12}(\.\d{1,3})?$/.test(quantity) || decCmp(quantity, '0') <= 0) {
      error ??= `Enter a quantity above 0 on line ${n}.`;
    }
    if (!isMoneyText(unitPrice)) error ??= `Enter the price on line ${n}, like 1500 or 1500.50.`;
    if (!rateOk(taxRate)) error ??= `Enter a tax rate from 0 to 100 on line ${n}.`;
    return {
      description: l.description.trim(),
      accountId: l.accountId,
      quantity,
      unitPrice,
      taxRate,
    };
  });
  if (out.length === 0) error ??= 'Add at least one line.';
  if (error) return { ok: false, error, net: '0.00', tax: '0.00', total: '0.00', lines: out };
  const t = computePurchaseOrderTotals(
    out.map((l) => ({ quantity: l.quantity, unitCost: l.unitPrice, taxRate: l.taxRate })),
  );
  return { ok: true, error, net: t.subtotal, tax: t.taxTotal, total: t.grandTotal, lines: out };
}

/**
 * Live totals and the request lines for an expense (amount before tax per line).
 * @param {ExpenseLine[]} lines
 * @returns {{ ok: boolean, error: string | null, net: string, tax: string, total: string, lines: any[] }}
 */
export function expenseDraft(lines) {
  /** @type {string | null} */
  let error = null;
  const out = (lines ?? []).map((l, i) => {
    const n = i + 1;
    const amount = tidyAmount(l.amount);
    const taxRate = tidyAmount(l.taxRate) || '0';
    if (!l.accountId) error ??= `Choose an expense account on line ${n}.`;
    if (!isPositive(amount)) error ??= `Enter an amount above 0 on line ${n}.`;
    if (!rateOk(taxRate)) error ??= `Enter a tax rate from 0 to 100 on line ${n}.`;
    return {
      accountId: l.accountId,
      description: l.description.trim() || null,
      amount,
      taxRate,
    };
  });
  if (out.length === 0) error ??= 'Add at least one line.';
  if (error) return { ok: false, error, net: '0.00', tax: '0.00', total: '0.00', lines: out };
  const t = computePurchaseOrderTotals(
    out.map((l) => ({ quantity: '1', unitCost: l.amount, taxRate: l.taxRate })),
  );
  return { ok: true, error, net: t.subtotal, tax: t.taxTotal, total: t.grandTotal, lines: out };
}

/**
 * Buttons for a bill or an expense. Approval is only needed above the company limit, so a draft
 * offers both "Post" and "Send for approval"; the server says when approval is needed.
 * @param {string} status
 * @param {{ manage: boolean, approve: boolean }} can
 * @returns {('edit' | 'submit' | 'approve' | 'post' | 'void' | 'pay')[]}
 */
export function approvalDocActions(status, can) {
  /** @type {('edit' | 'submit' | 'approve' | 'post' | 'void' | 'pay')[]} */
  const out = [];
  if (status === 'draft' && can.manage) out.push('post', 'submit', 'edit', 'void');
  if (status === 'submitted') {
    if (can.approve) out.push('approve');
    if (can.manage) out.push('void');
  }
  if (status === 'approved' && can.manage) out.push('post', 'void');
  if ((status === 'posted' || status === 'partially_paid') && can.manage) out.push('pay');
  if (status === 'posted' && can.manage) out.push('void');
  return out;
}

/** Vendor payments: drafts post or void; posted payments void. @param {string} status @param {boolean} canManage */
export function vendorPaymentActions(status, canManage) {
  if (!canManage) return [];
  if (status === 'draft') return ['post', 'void'];
  if (status === 'posted') return ['void'];
  return [];
}
