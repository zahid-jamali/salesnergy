// Pure helpers for the invoice and credit note screens (goal 19). Contract: docs/planning/goal-19-plan.md.
// Money and quantities stay exact text: comparisons use the shared decimal helpers, never Number().
import { decCmp, decSub } from '@salesnergy/shared';

// ---------------------------------------------------------------------------------------------
// Status

export const INVOICE_STATUSES = Object.freeze([
  'draft',
  'posted',
  'partially_paid',
  'paid',
  'cancelled',
]);

const STATUS_LABELS = /** @type {Record<string, string>} */ ({
  draft: 'Draft',
  posted: 'Posted',
  partially_paid: 'Partly paid',
  paid: 'Paid',
  cancelled: 'Cancelled',
});

/** @param {string} status */
export const invoiceStatusLabel = (status) => STATUS_LABELS[status] ?? status;

/** Statuses of a posted (locked) invoice. */
export const POSTED_STATUSES = Object.freeze(['posted', 'partially_paid', 'paid']);

/**
 * What this person may do with an invoice. The server checks again.
 * @param {string} status @param {boolean} canManage
 * @returns {('edit' | 'post' | 'cancel' | 'credit' | 'print')[]}
 */
export function invoiceActions(status, canManage) {
  /** @type {('edit' | 'post' | 'cancel' | 'credit' | 'print')[]} */
  const out = [];
  if (POSTED_STATUSES.includes(status)) out.push('print');
  if (!canManage) return out;
  if (status === 'draft') out.push('edit', 'post', 'cancel');
  if (POSTED_STATUSES.includes(status)) out.push('credit');
  return out;
}

/** True when posting needs a rate to the company base currency. @param {any} inv */
export function needsBaseRate(inv) {
  return Boolean(inv?.baseCurrency && inv?.currency && inv.baseCurrency !== inv.currency);
}

/** Cleans a typed rate: "280.50" ok, "1,234.5" -> "1234.5"; null when not a positive number. @param {string} text */
export function cleanRate(text) {
  const v = String(text ?? '').replace(/[,\s]/g, '');
  if (!/^\d{1,10}(\.\d{1,8})?$/.test(v)) return null;
  return /^0*(\.0*)?$/.test(v) ? null : v;
}

// ---------------------------------------------------------------------------------------------
// List filters (kept in the page address)

export const INVOICE_FILTER_STATUSES = Object.freeze(['all', ...INVOICE_STATUSES]);

/** @typedef {{ search: string, status: string, page: number }} InvoiceFilters */

/** @param {URLSearchParams} params @returns {InvoiceFilters} */
export function readInvoiceFilters(params) {
  const status = params.get('status') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    search: (params.get('search') ?? '').trim().slice(0, 100),
    status: INVOICE_FILTER_STATUSES.includes(status) ? status : 'all',
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/** @param {InvoiceFilters} f @returns {Record<string, string>} */
export function invoiceFiltersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.search) out.search = f.search;
  if (f.status !== 'all') out.status = f.status;
  if (f.page > 1) out.page = String(f.page);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Amounts (several shapes accepted while the invoice API settles)

/** @param {any} v */
const has = (v) => v !== undefined && v !== null && v !== '';

/** @param {...any} values */
const first = (...values) => values.find(has) ?? null;

/** Net, tax and total of a document. @param {any} doc */
export function docTotals(doc) {
  const t = doc?.totals ?? {};
  return {
    net: first(t.net, t.subtotal, doc?.netTotal, doc?.subtotal),
    tax: first(t.tax, t.taxTotal, doc?.taxTotal),
    total: first(t.total, t.grandTotal, doc?.total, doc?.grandTotal),
  };
}

/** Net, tax and total of one line. @param {any} line */
export function docLineAmounts(line) {
  const a = line?.amounts ?? {};
  return {
    net: first(line?.netAmount, a.net),
    tax: first(line?.taxAmount, a.tax),
    total: first(line?.totalAmount, a.total, line?.amount),
  };
}

// ---------------------------------------------------------------------------------------------
// Make invoice from a sales order

const INVOICEABLE_ORDER_STATUSES = Object.freeze([
  'confirmed',
  'in_fulfilment',
  'partially_delivered',
  'delivered',
]);

/**
 * True when an order can be invoiced: confirmed or later, not cancelled or fully invoiced. When the
 * order lines say how much is invoiced already, at least one line must have some left.
 * @param {any} order
 */
export function canInvoiceOrder(order) {
  if (!order || !INVOICEABLE_ORDER_STATUSES.includes(order.status)) return false;
  const lines = Array.isArray(order.lines) ? order.lines : [];
  const known = lines.filter((l) => has(l?.invoicedQuantity));
  if (lines.length === 0 || known.length !== lines.length) return true;
  return known.some((l) => decCmp(l.quantity ?? '0', l.invoicedQuantity) > 0);
}

// ---------------------------------------------------------------------------------------------
// Draft edit

/** @typedef {{ invoiceDate: string, dueDate: string, notes: string }} InvoiceForm */

/** @param {any} inv @returns {InvoiceForm} */
export function formFromInvoice(inv) {
  const s = (/** @type {unknown} */ v) => (v === null || v === undefined ? '' : String(v));
  return {
    invoiceDate: s(inv?.invoiceDate).slice(0, 10),
    dueDate: s(inv?.dueDate).slice(0, 10),
    notes: s(inv?.notes),
  };
}

/**
 * Only the changed fields (empty becomes null) plus the version; null when nothing changed.
 * @param {any} inv @param {InvoiceForm} form
 */
export function invoiceChanges(inv, form) {
  const before = formFromInvoice(inv);
  /** @type {Record<string, string | number | null>} */
  const out = {};
  for (const key of /** @type {(keyof InvoiceForm)[]} */ (['invoiceDate', 'dueDate', 'notes'])) {
    const now = form[key].trim();
    if (now !== before[key].trim()) out[key] = now === '' ? null : now;
  }
  if (Object.keys(out).length === 0) return null;
  if (out.invoiceDate === null) return { error: 'Enter the invoice date.' };
  if (out.dueDate && (out.invoiceDate ?? before.invoiceDate) > String(out.dueDate)) {
    return { error: 'The due date must be on or after the invoice date.' };
  }
  return { version: inv.version, ...out };
}

// ---------------------------------------------------------------------------------------------
// Credit notes

/** How much of an invoice line can still be credited. @param {any} line */
export function creditableQuantity(line) {
  const left = decSub(line?.quantity ?? '0', first(line?.creditedQuantity, '0'), 3);
  return decCmp(left, '0') > 0 ? left.replace(/\.?0+$/, '') : '0';
}

/**
 * Checks the typed credit quantities and builds the request body.
 * @param {any[]} lines invoice lines
 * @param {Record<string, string>} quantities typed per invoice line id
 * @param {string} reason
 * @returns {{ ok: true, lines: { invoiceLineId: string, quantity: string }[], reason: string } | { ok: false, error: string, lineId?: string }}
 */
export function creditNoteDraft(lines, quantities, reason) {
  /** @type {{ invoiceLineId: string, quantity: string }[]} */
  const out = [];
  for (const line of lines ?? []) {
    const typed = String(quantities?.[line.id] ?? '').replace(/[,\s]/g, '');
    if (!typed) continue;
    if (!/^\d{1,12}(\.\d{1,3})?$/.test(typed)) {
      return { ok: false, error: 'Enter quantities as numbers, for example 2.', lineId: line.id };
    }
    if (decCmp(typed, '0') === 0) continue;
    const max = creditableQuantity(line);
    if (decCmp(typed, max) > 0) {
      return {
        ok: false,
        error: `At most ${max} can be credited for "${line.description}".`,
        lineId: line.id,
      };
    }
    out.push({ invoiceLineId: line.id, quantity: typed });
  }
  if (out.length === 0) return { ok: false, error: 'Enter a quantity on at least one line.' };
  const why = String(reason ?? '').trim();
  if (why.length < 3) return { ok: false, error: 'Write why the credit note is given.' };
  return { ok: true, lines: out, reason: why };
}

// ---------------------------------------------------------------------------------------------
// Print

/**
 * The single tax rate of all lines ("18"), or '' when lines have different rates.
 * @param {any[]} lines
 */
export function commonTaxRate(lines) {
  const rates = [...new Set((lines ?? []).map((l) => String(l?.taxRate ?? '').trim()))];
  if (rates.length !== 1 || !rates[0]) return '';
  return rates[0].replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/**
 * The invoice as the flat document layout needs it.
 * @param {any} inv
 */
export function toInvoicePrintDoc(inv) {
  const lines = Array.isArray(inv?.lines) ? inv.lines : [];
  const t = docTotals(inv);
  return {
    number: inv?.number ?? '',
    date: String(inv?.invoiceDate ?? inv?.date ?? '').slice(0, 10),
    dueDate: inv?.dueDate ?? null,
    currency: inv?.currency,
    party: {
      name: inv?.customerName ?? '',
      address: inv?.billingAddress ?? inv?.customerAddress ?? '',
    },
    lines: lines.map((/** @type {any} */ l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      amount: docLineAmounts(l).net ?? '',
    })),
    subtotal: t.net ?? '',
    taxRate: commonTaxRate(lines),
    tax: t.tax ?? '',
    total: t.total ?? '',
    notes: inv?.notes ?? '',
  };
}
