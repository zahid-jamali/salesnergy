// @ts-check
// Goal 17: vendors, purchase orders, goods receipts and stock schemas + exact PO totals.
import Decimal from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const PO_STATUSES = Object.freeze([
  'draft',
  'pending_approval',
  'approved',
  'sent',
  'partially_received',
  'received',
  'cancelled',
]);

export const PO_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  sent: 'Sent to vendor',
  partially_received: 'Partially received',
  received: 'Received',
  cancelled: 'Cancelled',
});

export const STOCK_MOVEMENT_TYPES = Object.freeze(['receipt', 'adjustment', 'delivery', 'return']);
export const STOCK_SERIAL_STATUSES = Object.freeze([
  'in_stock',
  'delivered',
  'returned',
  'written_off',
]);

const uuid = z.uuid();
const isoDate = z.iso.date({ error: 'Enter a date like 2026-12-31.' });
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code like PKR or USD.');

const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

const moneyText = z
  .string({ error: 'Enter an amount as text, for example "1500.00".' })
  .trim()
  .refine((v) => /^\d{1,14}(\.\d{1,2})?$/.test(v), {
    message: 'Enter a non-negative amount with up to 2 decimals.',
  });

const qtyText = z
  .string({ error: 'Enter a quantity as text, for example "5".' })
  .trim()
  .refine((v) => /^\d{1,14}(\.\d{1,3})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter a quantity greater than 0.',
  });

const signedQtyText = z
  .string({ error: 'Enter a quantity delta as text, for example "-2" or "5".' })
  .trim()
  .refine((v) => /^-?\d{1,14}(\.\d{1,3})?$/.test(v) && !/^-?0+(\.0+)?$/.test(v), {
    message: 'Enter a non-zero quantity adjustment.',
  });

/** Exchange rate to the company base currency, more than 0, up to 6 decimals. */
const exchangeRateText = z
  .string({ error: 'Enter the exchange rate as text, for example "278.50".' })
  .trim()
  .refine((v) => /^\d{1,12}(\.\d{1,6})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter an exchange rate greater than 0 with up to 6 decimals.',
  });

/** Serial numbers are matched exactly, so they are trimmed and upper-cased. */
const serialNumber = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'Enter a serial number.')
  .max(120, 'Use at most 120 characters.');
const serialList = z.array(serialNumber).max(500).optional().default([]);

const rateText = z
  .string()
  .trim()
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) <= 100, {
    message: 'Enter a percentage from 0 to 100.',
  })
  .default('0');

// ---- Vendors ----

export const vendorCreateSchema = z.object({
  name: z.string().trim().min(1, 'Enter a vendor name.').max(200),
  ntn: optionalText(30),
  strn: optionalText(30),
  phone: optionalText(30),
  email: z
    .string()
    .trim()
    .email('Enter a valid email address.')
    .max(254)
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v.toLowerCase() : null)),
  website: optionalText(254),
  city: optionalText(100),
  address: optionalText(500),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
  notes: optionalText(2000),
  confirmDuplicate: z.boolean().optional().default(false),
});

export const vendorUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(200).optional(),
    ntn: optionalText(30).optional(),
    strn: optionalText(30).optional(),
    phone: optionalText(30).optional(),
    email: z
      .string()
      .trim()
      .email('Enter a valid email address.')
      .max(254)
      .nullish()
      .or(z.literal(''))
      .transform((v) => (v ? v.toLowerCase() : null))
      .optional(),
    website: optionalText(254).optional(),
    city: optionalText(100).optional(),
    address: optionalText(500).optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    notes: optionalText(2000).optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version' && k !== 'confirmDuplicate'), {
    message: 'Nothing to change.',
  });

export const vendorListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const vendorContactSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter a contact name.').max(200),
  designation: optionalText(100),
  email: z
    .string()
    .trim()
    .email('Enter a valid email address.')
    .max(254)
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v.toLowerCase() : null)),
  phone: optionalText(30),
  isPrimary: z.boolean().default(false),
  notes: optionalText(1000),
});

// ---- Purchase orders ----

export const poLineInputSchema = z.object({
  salesOrderLineId: uuid.nullish().transform((v) => v ?? null),
  productId: uuid.nullish().transform((v) => v ?? null),
  description: z.string().trim().min(1, 'Enter a description.').max(2000),
  quantity: qtyText,
  unit: z.string().trim().min(1).max(20).default('pcs'),
  unitCost: moneyText,
  taxRate: rateText,
});

export const poCreateSchema = z.object({
  vendorId: uuid,
  salesOrderId: uuid.nullish().transform((v) => v ?? null),
  currency: currency.default('PKR'),
  expectedDate: isoDate.nullish().transform((v) => v ?? null),
  deliveryAddress: optionalText(500),
  notes: optionalText(4000),
  lines: z.array(poLineInputSchema).min(1, 'Add at least one line.').max(200),
});

export const poUpdateSchema = z.object({
  version: z.number().int().min(1),
  vendorId: uuid.optional(),
  currency: currency.optional(),
  expectedDate: isoDate
    .nullish()
    .transform((v) => v ?? null)
    .optional(),
  deliveryAddress: optionalText(500).optional(),
  notes: optionalText(4000).optional(),
  lines: z.array(poLineInputSchema).min(1).max(200).optional(),
});

export const poActionSchema = z.object({ version: z.number().int().min(1) });

/** Submit: a PO in another currency than the company base currency needs the exchange rate. */
export const poSubmitSchema = z.object({
  version: z.number().int().min(1),
  baseRate: exchangeRateText.optional(),
});

/** Company-wide PO approval limit in the base currency; null means no limit. */
export const purchaseSettingsSchema = z.object({
  version: z.number().int().min(0),
  approvalLimit: moneyText.nullable(),
});

export const vendorStatusSchema = z.object({ version: z.number().int().min(1) });

export const poRejectCancelSchema = z.object({
  version: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Say briefly why.').max(1000),
});

export const poListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...PO_STATUSES, 'all']).default('all'),
  vendorId: uuid.optional(),
  salesOrderId: uuid.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Goods receipts ----

export const grLineInputSchema = z.object({
  purchaseOrderLineId: uuid,
  quantity: qtyText,
  serialNumbers: serialList,
});

export const grCreateSchema = z.object({
  version: z.number().int().min(1),
  receivedDate: isoDate,
  notes: optionalText(2000),
  lines: z.array(grLineInputSchema).min(1, 'Receive at least one line.').max(200),
});

// ---- Stock ----

export const stockListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const stockSerialQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  productId: uuid.optional(),
  status: z.enum([...STOCK_SERIAL_STATUSES, 'all']).default('in_stock'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const stockAdjustSchema = z.object({
  productId: uuid,
  quantityDelta: signedQtyText,
  notes: z.string().trim().min(3, 'Say why you are adjusting stock.').max(1000),
  serialNumbers: serialList,
});

/**
 * Exact PO line and order totals using Decimal (round half-up to 2 decimals per line).
 * @param {Array<{ quantity: string|number, unitCost: string|number, taxRate?: string|number }>} lines
 */
export function computePurchaseOrderTotals(lines) {
  let subtotal = new D(0);
  let taxTotal = new D(0);
  const computedLines = lines.map((line) => {
    const qty = new D(line.quantity);
    const cost = new D(line.unitCost);
    const rate = new D(line.taxRate ?? 0);
    const net = qty.times(cost).toDecimalPlaces(2, D.ROUND_HALF_UP);
    const tax = net.times(rate).div(100).toDecimalPlaces(2, D.ROUND_HALF_UP);
    const total = net.plus(tax);
    subtotal = subtotal.plus(net);
    taxTotal = taxTotal.plus(tax);
    return {
      netAmount: net.toFixed(2),
      taxAmount: tax.toFixed(2),
      totalAmount: total.toFixed(2),
    };
  });
  return {
    lines: computedLines,
    subtotal: subtotal.toFixed(2),
    taxTotal: taxTotal.toFixed(2),
    grandTotal: subtotal.plus(taxTotal).toFixed(2),
  };
}

/** Exact decimal helpers for quantities and stock (avoids importing decimal.js in every workspace). */
export const decAdd = (/** @type {string|number} */ a, /** @type {string|number} */ b, dp = 3) =>
  new D(a).plus(new D(b)).toFixed(dp);

export const decSub = (/** @type {string|number} */ a, /** @type {string|number} */ b, dp = 3) =>
  new D(a).minus(new D(b)).toFixed(dp);

export const decCmp = (/** @type {string|number} */ a, /** @type {string|number} */ b) =>
  new D(a).comparedTo(new D(b));

export const decIsInteger = (/** @type {string|number} */ a) => new D(a).isInteger();

/** True for "0", "0.000" and the like (quantities as text). */
export const decIsZero = (/** @type {string|number} */ a) => new D(a).isZero();
