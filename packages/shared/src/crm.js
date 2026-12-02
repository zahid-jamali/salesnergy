// @ts-check
// Customers, contact people, brands and products (goal 13). Shared by the API and the web screens.
// Contract: docs/planning/goal-13-plan.md.
import { z } from 'zod';
import { CURRENCIES } from './settings.js';

// ---- Helpers for duplicate checks ----------------------------------------------------------------

// Company-form words that do not make two names different ("Falcon Tech Pvt Ltd" = "Falcon Tech").
const COMPANY_WORDS = new Set([
  'pvt',
  'private',
  'ltd',
  'limited',
  'co',
  'company',
  'llc',
  'smc',
  'inc',
  'the',
]);

/**
 * Name used to find possible duplicates: lower case, no punctuation, no company-form words.
 * @param {string} name
 */
export function customerNameKey(name) {
  const words = String(name ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const kept = words.filter((w) => !COMPANY_WORDS.has(w));
  return (kept.length ? kept : words).join(' ').slice(0, 200);
}

/**
 * Phone digits used to find duplicates: local Pakistani 03XX... and +92 3XX... compare equal.
 * @param {string | null | undefined} phone
 * @returns {string | null}
 */
export function phoneKey(phone) {
  let digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0092')) digits = digits.slice(4);
  else if (digits.startsWith('92')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return digits.length >= 6 ? digits.slice(0, 20) : null;
}

// ---- Field schemas -------------------------------------------------------------------------------

/** Optional text: empty input becomes null. @param {number} max */
const optional = (max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || z.email().safeParse(v).success, 'Enter a valid email address.');

const optionalPhone = z
  .string()
  .trim()
  .max(30)
  .nullish()
  .transform((v) => (v ? v : null))
  .refine(
    (v) => v === null || /^\+?[0-9 ()-]{6,30}$/.test(v),
    'Enter a phone number, for example 0300 1234567 or 021 3583 0000.',
  );

/** Money as exact decimal text, up to 2 decimals (never a float). */
// Text only: a JSON number has already lost precision before it reaches us. Commas are allowed only
// as thousands separators ("1,500.50").
export const moneyText = z
  .string({ error: 'Enter the amount as text, for example "1500.50".' })
  .trim()
  .transform((v) => (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replace(/,/g, '') : v))
  .refine((v) => /^\d{1,16}(\.\d{1,2})?$/.test(v), {
    message: 'Enter an amount like 1500 or 1500.50.',
  });

/** Percentage as exact decimal text from 0 to 100. */
const rateText = z
  .string({ error: 'Enter the percentage as text, for example "18".' })
  .trim()
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number.parseFloat(v) <= 100, {
    message: 'Enter a percentage from 0 to 100, for example 18.',
  });

/** Empty input means "not set". @param {z.ZodType} schema */
const blankIsNull = (schema) =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), schema.nullable());

const uuid = z.uuid();
const version = z.number().int().min(1);

// ---- Customers -----------------------------------------------------------------------------------

const customerFields = {
  name: z.string().trim().min(1, 'Enter the customer name.').max(200),
  ntn: optional(30),
  strn: optional(30),
  phone: optionalPhone,
  email: optionalEmail,
  website: optional(200),
  industry: optional(100),
  city: optional(100),
  address: optional(500),
  notes: optional(2000),
};

export const createCustomerSchema = z.object({
  ...customerFields,
  ownerId: uuid.optional(),
  allowDuplicate: z.boolean().optional().default(false),
});

export const updateCustomerSchema = z
  .object({
    version,
    ...Object.fromEntries(Object.entries(customerFields).map(([k, v]) => [k, v.optional()])),
    allowDuplicate: z.boolean().optional().default(false),
  })
  .refine(
    (v) => Object.keys(v).some((k) => !['version', 'allowDuplicate'].includes(k)),
    'Nothing to change.',
  );

export const customerOwnerSchema = z.object({ ownerId: uuid });

// Deep pages are slow (OFFSET); search narrows the list instead.
const page = z.coerce.number().int().min(1).max(1000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const search = z.string().trim().max(100).optional();

export const customerListQuerySchema = z.object({
  search,
  status: z.enum(['active', 'archived']).default('active'),
  ownerId: uuid.optional(),
  page,
  pageSize,
});

export const duplicateCheckQuerySchema = z.object({
  name: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(254).optional(),
  ntn: z.string().trim().max(30).optional(),
  excludeId: uuid.optional(),
});

// ---- Contact people ------------------------------------------------------------------------------

const contactFields = {
  fullName: z.string().trim().min(1, 'Enter the name.').max(200),
  designation: optional(100),
  email: optionalEmail,
  phone: optionalPhone,
  notes: optional(1000),
};

export const createContactSchema = z.object({
  ...contactFields,
  isPrimary: z.boolean().optional(),
});

export const updateContactSchema = z
  .object({
    ...Object.fromEntries(Object.entries(contactFields).map(([k, v]) => [k, v.optional()])),
    isPrimary: z.literal(true).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');

// ---- Brands and products -------------------------------------------------------------------------

export const brandSchema = z.object({
  name: z.string().trim().min(1, 'Enter the brand name.').max(100),
});

export const updateBrandSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter the brand name.').max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');

const productFields = {
  sku: optional(60),
  name: z.string().trim().min(1, 'Enter the product name.').max(200),
  description: optional(2000),
  brandId: blankIsNull(uuid),
  unit: z.string().trim().min(1).max(20).default('pcs'),
  salePrice: moneyText,
  costPrice: blankIsNull(moneyText),
  currency: z.enum(/** @type {[string, ...string[]]} */ (CURRENCIES)).default('PKR'),
  taxRate: blankIsNull(rateText),
};

export const createProductSchema = z.object(productFields);

export const updateProductSchema = z
  .object({
    version,
    sku: productFields.sku.optional(),
    name: productFields.name.optional(),
    description: productFields.description.optional(),
    brandId: productFields.brandId.optional(),
    unit: z.string().trim().min(1).max(20).optional(),
    salePrice: moneyText.optional(),
    costPrice: productFields.costPrice.optional(),
    currency: z.enum(/** @type {[string, ...string[]]} */ (CURRENCIES)).optional(),
    taxRate: productFields.taxRate.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change.');

export const productListQuerySchema = z.object({
  search,
  brandId: uuid.optional(),
  status: z.enum(['active', 'inactive', 'all']).default('active'),
  page,
  pageSize,
});
