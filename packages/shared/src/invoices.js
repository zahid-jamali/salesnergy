// @ts-check
// Invoices and credit notes (goal 19): request schemas, status labels and the invoice line maths.
// Shared by the API and the web screens. Contract: docs/planning/goal-19-plan.md items 6-8.
//
// Line amounts follow the order engine (quotation-totals.js), rounded half-up to 2 decimals:
//   gross    = round(source gross x quantity / source quantity), but when the quantity uses up what is
//              left on the source line: source gross - gross already billed on it (so the pieces add
//              up to the source gross exactly, e.g. 1 + 1 + 1 of 200.00 for 3 = 66.67 + 66.67 + 66.66)
//   discount = round(gross x discount% / 100)
//   net      = gross - discount
//   tax      = round(net x tax% / 100)
//   total    = net + tax
// The source is the sales order line (invoices) or the invoice line (credit notes). Taking the gross
// from the source keeps lines priced in another currency exact (the order already converted them).
// Document totals are sums of the rounded line amounts. Base-currency amounts: round(amount x rate).
import Decimal from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const INVOICE_STATUSES = Object.freeze([
  'draft',
  'posted',
  'partially_paid',
  'paid',
  'cancelled',
]);

export const INVOICE_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  posted: 'Posted',
  partially_paid: 'Partly paid',
  paid: 'Paid',
  cancelled: 'Cancelled',
});

/** Statuses of an invoice that is in the books (can be printed and credited). */
export const POSTED_INVOICE_STATUSES = Object.freeze(['posted', 'partially_paid', 'paid']);

export const CREDIT_NOTE_STATUSES = Object.freeze(['draft', 'posted']);

export const CREDIT_NOTE_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  posted: 'Posted',
});

const uuid = z.uuid();
const isoDate = z.iso
  .date({ error: 'Enter a date like 2026-12-31.' })
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Choose a date from 2000 to 2100.');
const version = z.number().int().min(1);
const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

const qtyText = z
  .string({ error: 'Enter a quantity as text, for example "2".' })
  .trim()
  .refine((v) => /^\d{1,14}(\.\d{1,3})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter a quantity greater than 0.',
  });

/** True when no value repeats. @param {string[]} values */
const unique = (values) => new Set(values).size === values.length;

export const createInvoiceSchema = z.union([
  z.strictObject({
    salesOrderId: uuid,
    lines: z
      .array(z.object({ salesOrderLineId: uuid, quantity: qtyText }))
      .min(1, 'Choose at least one line.')
      .max(500)
      .refine((l) => unique(l.map((x) => x.salesOrderLineId)), {
        message: 'Each order line can appear once.',
      })
      .optional(),
    invoiceDate: isoDate.optional(),
    dueDate: isoDate.optional(),
  }),
  z.strictObject({
    deliveryNoteId: uuid,
    invoiceDate: isoDate.optional(),
    dueDate: isoDate.optional(),
  }),
]);

export const updateInvoiceSchema = z
  .object({
    version,
    invoiceDate: isoDate.optional(),
    dueDate: isoDate
      .nullish()
      .transform((v) => v ?? null)
      .optional(),
    notes: optionalText(4000).optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change.');

export const postInvoiceSchema = z.object({
  version,
  // 1 unit of the invoice currency = baseRate units of the company base currency.
  baseRate: z
    .string({ error: 'Enter the rate as text, for example "280.50".' })
    .trim()
    .refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
      message: 'Enter an exchange rate above 0.',
    })
    .optional(),
});

export const cancelInvoiceSchema = z.object({
  version,
  reason: optionalText(1000).optional(),
});

export const invoiceListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...INVOICE_STATUSES, 'all']).default('all'),
  customerId: uuid.optional(),
  salesOrderId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const createCreditNoteSchema = z.object({
  invoiceId: uuid,
  lines: z
    .array(z.object({ invoiceLineId: uuid, quantity: qtyText }))
    .min(1, 'Choose at least one line.')
    .max(500)
    .refine((l) => unique(l.map((x) => x.invoiceLineId)), {
      message: 'Each invoice line can appear once.',
    }),
  reason: z.string().trim().min(3, 'Say briefly why.').max(1000),
  creditDate: isoDate.optional(),
});

export const postCreditNoteSchema = z.object({ version });

export const creditNoteListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...CREDIT_NOTE_STATUSES, 'all']).default('all'),
  invoiceId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Maths --------------------------------------------------------------------------------------

/** @param {Decimal} d */
const money = (d) => d.toDecimalPlaces(2, D.ROUND_HALF_UP);

/**
 * @typedef {{
 *   sourceQuantity: string, sourceGross: string, quantity: string,
 *   billedQuantity?: string | null, billedGross?: string | null,
 *   discountPercent?: string | null, taxRate?: string | null,
 * }} InvoiceLineInput
 * billedQuantity / billedGross: what other documents already took from the source line.
 * @typedef {{ gross: string, discount: string, net: string, tax: string, total: string }} LineAmounts
 */

/**
 * Amounts of one invoice or credit note line taken from its source line.
 * @param {InvoiceLineInput} l @returns {LineAmounts}
 */
export function computeInvoiceLine(l) {
  const sourceQty = new D(l.sourceQuantity);
  const qty = new D(l.quantity);
  if (sourceQty.lte(0) || qty.lte(0)) throw new Error('Quantities must be above 0.');
  const left = sourceQty.minus(l.billedQuantity || 0);
  if (qty.gt(left)) throw new Error('The quantity cannot be more than is left on the source line.');
  const sourceGross = new D(l.sourceGross);
  const gross = qty.eq(left)
    ? D.max(money(sourceGross.minus(l.billedGross || 0)), 0)
    : money(sourceGross.mul(qty).div(sourceQty));
  const discount = money(gross.mul(l.discountPercent || 0).div(100));
  const net = gross.minus(discount);
  const tax = money(net.mul(l.taxRate || 0).div(100));
  return {
    gross: gross.toFixed(2),
    discount: discount.toFixed(2),
    net: net.toFixed(2),
    tax: tax.toFixed(2),
    total: net.plus(tax).toFixed(2),
  };
}

/**
 * Lines, document totals and tax per rate (rates sorted, as "17.00").
 * @param {InvoiceLineInput[]} lines
 */
export function computeInvoiceTotals(lines) {
  const sum = { gross: new D(0), discount: new D(0), net: new D(0), tax: new D(0) };
  /** @type {Map<string, { taxable: Decimal, tax: Decimal }>} */
  const byRate = new Map();
  const computed = lines.map((l) => {
    const a = computeInvoiceLine(l);
    sum.gross = sum.gross.plus(a.gross);
    sum.discount = sum.discount.plus(a.discount);
    sum.net = sum.net.plus(a.net);
    sum.tax = sum.tax.plus(a.tax);
    const rate = new D(l.taxRate || 0).toFixed(2);
    const r = byRate.get(rate) ?? { taxable: new D(0), tax: new D(0) };
    byRate.set(rate, { taxable: r.taxable.plus(a.net), tax: r.tax.plus(a.tax) });
    return a;
  });
  return {
    lines: computed,
    subtotal: sum.gross.toFixed(2),
    discount: sum.discount.toFixed(2),
    net: sum.net.toFixed(2),
    tax: sum.tax.toFixed(2),
    grandTotal: sum.net.plus(sum.tax).toFixed(2),
    taxByRate: [...byRate.entries()]
      .sort(([a], [b]) => new D(a).comparedTo(new D(b)))
      .map(([rate, v]) => ({ rate, taxable: v.taxable.toFixed(2), tax: v.tax.toFixed(2) })),
  };
}

/**
 * The base-currency amounts of a document and its journal lines' rounding difference.
 * base net and tax are rounded on their own; the receivable is round(total x rate); `rounding` is
 * receivable - net - tax (a few paisa at most), posted to the rounding account.
 * @param {{ net: string, tax: string, grandTotal: string }} totals @param {string} rate
 */
export function toBaseAmounts(totals, rate) {
  const r = new D(rate);
  const net = money(new D(totals.net).mul(r));
  const tax = money(new D(totals.tax).mul(r));
  const grandTotal = money(new D(totals.grandTotal).mul(r));
  return {
    net: net.toFixed(2),
    tax: tax.toFixed(2),
    grandTotal: grandTotal.toFixed(2),
    rounding: grandTotal.minus(net).minus(tax).toFixed(2),
  };
}

/** round(amount x rate, 2) as text. @param {string} amount @param {string} rate */
export const toBaseAmount = (amount, rate) => money(new D(amount).mul(rate)).toFixed(2);

/**
 * Open amount of an invoice: total - posted credit notes - settled by posted receipts (goal 20).
 * @param {string} total @param {string} credited @param {string} [paid]
 */
export const invoiceOpenAmount = (total, credited, paid) =>
  new D(total)
    .minus(credited || 0)
    .minus(paid || 0)
    .toFixed(2);
