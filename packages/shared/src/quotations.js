// @ts-check
// Quotation request schemas and status helpers (goal 15). Shared by the API and the web screens.
// Contract: docs/planning/goal-15-plan.md. Totals come from ./quotation-totals.js.
import { z } from 'zod';
import { moneyText } from './crm.js';
import { CURRENCIES } from './settings.js';

export const QUOTATION_STATUSES = Object.freeze([
  'draft',
  'pending_approval',
  'approved',
  'sent',
  'accepted',
  'rejected',
  'revised',
]);

/** Plain words for statuses (plus the shown-only 'expired'). */
export const QUOTATION_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  sent: 'Sent',
  accepted: 'Accepted (final)',
  rejected: 'Rejected',
  revised: 'Revised',
  expired: 'Expired',
});

/** Statuses from which a new version may be made. */
export const REVISABLE_STATUSES = Object.freeze([
  'pending_approval',
  'approved',
  'sent',
  'rejected',
]);

/**
 * The status to show: an approved or sent quotation past its valid-until date is expired.
 * @param {string} status @param {string | null | undefined} validUntil YYYY-MM-DD
 * @param {string} today YYYY-MM-DD in the company's time zone
 */
export function shownQuotationStatus(status, validUntil, today) {
  if ((status === 'approved' || status === 'sent') && validUntil && validUntil < today) {
    return 'expired';
  }
  return status;
}

const currency = z.enum(/** @type {[string, ...string[]]} */ (CURRENCIES));
const uuid = z.uuid();

/** Percentage 0 to 100 as exact text. */
const percentText = z
  .string({ error: 'Enter the percentage as text, for example "10".' })
  .trim()
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number.parseFloat(v) <= 100, {
    message: 'Enter a percentage from 0 to 100.',
  });

/** Quantity above 0 with up to 3 decimals, as text. */
const quantityText = z
  .string({ error: 'Enter the quantity as text, for example "2".' })
  .trim()
  .refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter a quantity above 0 (up to 3 decimals).',
  });

/** Exchange rate above 0 with up to 6 decimals, as text. */
const rateText = z
  .string({ error: 'Enter the rate as text, for example "280.50".' })
  .trim()
  .refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter an exchange rate above 0.',
  });

const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

export const createQuotationSchema = z.object({ dealId: uuid, currency: currency.optional() });

const lineSchema = z.object({
  productId: uuid.nullish().transform((v) => v ?? null),
  description: z.string().trim().min(1, 'Describe the item.').max(2000),
  quantity: quantityText,
  unit: z.string().trim().min(1).max(20).default('pcs'),
  unitPrice: moneyText,
  currency,
  discountPercent: percentText.default('0'),
  taxRate: percentText.default('0'),
  // Only people who may see cost send it; for others the server takes it from the product.
  costPrice: moneyText.nullish(),
});

const sectionSchema = z.object({
  title: z.string().trim().min(1, 'Give the section a title, for example "HP Solution".').max(200),
  brandId: uuid.nullish().transform((v) => v ?? null),
  // 'selected' and 'declined' are only set when the customer decides (accept).
  mode: z.enum(['included', 'optional']).default('included'),
  lines: z.array(lineSchema).max(200, 'Use at most 200 lines in a section.'),
});

export const saveQuotationVersionSchema = z.object({
  lockVersion: z.number().int().min(1),
  currency,
  exchangeRates: z.partialRecord(currency, rateText).default({}),
  // Required; the server also checks it is from today up to a year ahead.
  validUntil: z.iso.date({ error: 'Enter the valid-until date, like 2026-12-31.' }),
  notes: optionalText(4000),
  terms: optionalText(8000),
  sections: z
    .array(sectionSchema)
    .min(1, 'Keep at least one section.')
    .max(20, 'Use at most 20 sections.'),
});

export const approveQuotationSchema = z.object({ note: optionalText(1000) });

const reason = z.string().trim().min(3, 'Say briefly why.').max(1000);
export const returnQuotationSchema = z.object({ reason });
export const rejectQuotationSchema = z.object({ reason });

export const acceptQuotationSchema = z.object({
  selectedSectionIds: z.array(uuid).max(20).default([]),
});

export const quotationListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...QUOTATION_STATUSES, 'expired', 'all']).default('all'),
  dealId: uuid.optional(),
  customerId: uuid.optional(),
  ownerId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const quotationSettingsSchema = z.object({
  version: z.number().int().min(1),
  validityDays: z.number().int().min(1).max(365),
  discountApprovalPercent: percentText,
  minMarginPercent: z
    .string()
    .trim()
    .refine((v) => /^-?\d{1,3}(\.\d{1,2})?$/.test(v) && Math.abs(Number.parseFloat(v)) <= 100, {
      message: 'Enter a margin from -100 to 100, or leave it empty.',
    })
    .nullish()
    .transform((v) => v ?? null),
  lowMarginAction: z.enum(['approval', 'block']),
});
