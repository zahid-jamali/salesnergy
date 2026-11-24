// @ts-check
// Company settings after the setup wizard (goal 11). Shared by the API and the settings screens.
import { z } from 'zod';
import { BUSINESS_TYPES, COMPANY_SIZES, INDUSTRIES } from './onboarding.js';

/** Percentage as exact decimal text, 0 to 100 with up to 2 decimals (never a float). */
const rate = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number.parseFloat(v) <= 100, {
    message: 'Enter a percentage from 0 to 100, for example 18 or 4.5.',
  });

const optionalText = (max) => z.string().trim().max(max).optional().default('');

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
export const CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'CNY'];

export const companySettingsSchema = z.object({
  legalName: z.string().trim().min(2, 'Enter the legal company name.').max(200),
  brandName: optionalText(200),
  businessType: z.enum(BUSINESS_TYPES),
  industry: z.enum(INDUSTRIES),
  companySize: z.enum(COMPANY_SIZES),
  ntn: optionalText(30),
  strn: optionalText(30),
  registrationNumber: optionalText(50),
  website: optionalText(200),
  headOfficeAddress: z.string().trim().min(3, 'Enter the head office address.').max(300),
  city: z.string().trim().min(2, 'Enter the city.').max(100),
  country: z.string().trim().min(2).max(100),
  contactPhone: optionalText(30),
  contactEmail: z
    .string()
    .trim()
    .email('Enter a valid email.')
    .or(z.literal(''))
    .optional()
    .default(''),
  billingAddress: optionalText(300),
  shippingAddress: optionalText(300),
  baseCurrency: z.enum(CURRENCIES),
  extraCurrencies: z.array(z.enum(CURRENCIES)).max(6).default([]),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  timezone: z.literal('Asia/Karachi'),
  dateFormat: z.enum(DATE_FORMATS),
  salesTaxRate: rate,
  withholdingTaxRate: rate,
});

/** Edit request: the full settings plus the version the user started from. */
export const updateCompanySettingsSchema = companySettingsSchema.extend({
  version: z.number().int().min(1),
});

export const DOCUMENT_TYPES = [
  'quotation',
  'sales_order',
  'invoice',
  'delivery_note',
  'purchase_order',
];

export const DOCUMENT_TYPE_LABELS = Object.freeze({
  quotation: 'Quotation',
  sales_order: 'Sales order',
  invoice: 'Invoice',
  delivery_note: 'Delivery note',
  purchase_order: 'Purchase order',
});

export const numberSeriesSchema = z.object({
  prefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{1,6}$/, 'Use 1 to 6 letters or numbers, for example INV.'),
  padding: z.number().int().min(3).max(8),
});

export const numberSeriesUpdateSchema = z.object({
  series: z
    .array(numberSeriesSchema.extend({ docType: z.enum(DOCUMENT_TYPES) }))
    .min(1)
    .max(DOCUMENT_TYPES.length),
});

/**
 * Example of how a number will look, e.g. ('INV', 4, 2026, 1) -> 'INV-2026-0001'.
 * @param {string} prefix @param {number} padding @param {number} fiscalYear @param {number} n
 */
export function formatDocumentNumber(prefix, padding, fiscalYear, n) {
  return `${prefix}-${fiscalYear}-${String(n).padStart(padding, '0')}`;
}
