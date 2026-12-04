// @ts-check
// Company UI settings (docs/product/company-ui-settings.md). Only fixed choices and plain words are
// accepted: never raw CSS, HTML or script. The effective config for a user is built from
// platform defaults, then the company, then the user's roles, then the user's own choices.
import { z } from 'zod';
import { DASHBOARD_WIDGETS } from './reporting.js';

/** Modules a company can hide from the menu. Keys for modules built in later goals are listed now. */
export const UI_MODULES = Object.freeze([
  'sales',
  'operations',
  'finance',
  'reports',
  'desk',
  'chat',
  'notifications',
]);

/** Optional standard fields a company may hide or make required (never system fields). */
export const UI_OPTIONAL_FIELDS = Object.freeze([
  'customer.ntn',
  'customer.strn',
  'customer.website',
  'customer.industry',
  'contact.designation',
  'contact.mobile',
  'deal.source',
  'deal.expectedCloseDate',
  'quotation.validityDays',
  'quotation.notes',
]);

/** Key words a company may rename (for example Deal -> Opportunity). */
export const UI_LABEL_KEYS = Object.freeze([
  'customer',
  'contact',
  'deal',
  'quotation',
  'salesOrder',
  'product',
  'vendor',
]);

export const DEFAULT_LABELS = Object.freeze({
  customer: 'Customer',
  contact: 'Contact',
  deal: 'Deal',
  quotation: 'Quotation',
  salesOrder: 'Sales order',
  product: 'Product',
  vendor: 'Vendor',
});

export const DEFAULT_UI_CONFIG = Object.freeze({
  textSize: 'normal',
  density: 'comfortable',
  labels: DEFAULT_LABELS,
  hiddenModules: [],
  hiddenFields: [],
  requiredFields: [],
  logoFileId: null,
  dashboardWidgets: DASHBOARD_WIDGETS,
});

const textSize = z.enum(['normal', 'large']);
const density = z.enum(['comfortable', 'compact']);
// Letters (any language), digits, spaces and a few joining marks. No < > { } ; or quotes.
const label = z
  .string()
  .trim()
  .min(1, 'Enter a word.')
  .max(40, 'Use at most 40 characters.')
  .regex(/^[\p{L}\p{N} .&/-]+$/u, 'Use letters, numbers and spaces only.');
const unique = (list) =>
  z
    .array(list)
    .max(50)
    .transform((v) => [...new Set(v)]);
const moduleList = unique(z.enum(/** @type {[string, ...string[]]} */ ([...UI_MODULES])));
const fieldList = unique(z.enum(/** @type {[string, ...string[]]} */ ([...UI_OPTIONAL_FIELDS])));
const dashboardWidgets = unique(z.enum(DASHBOARD_WIDGETS));

/** Company-wide settings (all optional: missing keys use the defaults). */
export const companyUiConfigSchema = z
  .object({
    textSize: textSize.optional(),
    density: density.optional(),
    labels: z
      .partialRecord(z.enum(/** @type {[string, ...string[]]} */ ([...UI_LABEL_KEYS])), label)
      .optional(),
    hiddenModules: moduleList.optional(),
    hiddenFields: fieldList.optional(),
    requiredFields: fieldList.optional(),
    logoFileId: z.string().uuid().nullable().optional(),
    dashboardWidgets: dashboardWidgets.optional(),
  })
  .strict()
  .refine((c) => !(c.hiddenFields ?? []).some((f) => (c.requiredFields ?? []).includes(f)), {
    message: 'A field cannot be hidden and required at the same time.',
    path: ['requiredFields'],
  });

/** Per-role settings: what that role sees. */
export const roleUiConfigSchema = z
  .object({
    dashboardWidgets: dashboardWidgets.optional(),
    hiddenModules: moduleList.optional(),
    hiddenFields: fieldList.optional(),
    requiredFields: fieldList.optional(),
  })
  .strict();

/** A user's own choices. */
export const userUiConfigSchema = z
  .object({ textSize: textSize.optional(), density: density.optional() })
  .strict();

/**
 * Builds the effective config for one user.
 * A module or field hidden by the company is hidden for everyone. With several roles, a module or field
 * is hidden only if every one of the user's roles hides it, and required if any role requires it.
 * @param {{ company?: any, roles?: any[], user?: any }} layers
 */
export function resolveUiConfig({ company = {}, roles = [], user = {} } = {}) {
  /** @param {string} key */
  const allRolesHide = (key) =>
    roles.length > 0
      ? roles
          .map((r) => new Set(r?.[key] ?? []))
          .reduce((a, b) => new Set([...a].filter((x) => b.has(x))))
      : new Set();

  const hiddenModules = new Set([
    ...(company.hiddenModules ?? []),
    ...allRolesHide('hiddenModules'),
  ]);
  const hiddenFields = new Set([...(company.hiddenFields ?? []), ...allRolesHide('hiddenFields')]);
  const requiredFields = new Set([
    ...(company.requiredFields ?? []),
    ...roles.flatMap((r) => r?.requiredFields ?? []),
  ]);
  for (const f of hiddenFields) requiredFields.delete(f);
  const availableWidgets = company.dashboardWidgets ?? DEFAULT_UI_CONFIG.dashboardWidgets;
  const widgetOrder = [
    ...new Set([...roles.flatMap((r) => r?.dashboardWidgets ?? []), ...availableWidgets]),
  ];
  const visibleWidgets = widgetOrder.filter(
    (widget) =>
      availableWidgets.includes(widget) &&
      (!roles.length ||
        roles.some((r) => !r?.dashboardWidgets || r.dashboardWidgets.includes(widget))),
  );

  return {
    textSize: user.textSize ?? company.textSize ?? DEFAULT_UI_CONFIG.textSize,
    density: user.density ?? company.density ?? DEFAULT_UI_CONFIG.density,
    labels: { ...DEFAULT_LABELS, ...(company.labels ?? {}) },
    hiddenModules: UI_MODULES.filter((m) => hiddenModules.has(m)),
    hiddenFields: UI_OPTIONAL_FIELDS.filter((f) => hiddenFields.has(f)),
    requiredFields: UI_OPTIONAL_FIELDS.filter((f) => requiredFields.has(f)),
    logoFileId: company.logoFileId ?? null,
    dashboardWidgets: visibleWidgets,
  };
}

/**
 * Server-side check for later modules: required optional fields that are empty.
 * @param {{ requiredFields: string[] }} effective
 * @param {string} entity e.g. 'customer'
 * @param {Record<string, unknown>} values
 * @returns {{ path: string, message: string }[]}
 */
export function missingRequiredFields(effective, entity, values) {
  return effective.requiredFields
    .filter((f) => f.startsWith(`${entity}.`))
    .map((f) => f.slice(entity.length + 1))
    .filter((field) => {
      const v = values[field];
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    })
    .map((field) => ({ path: field, message: 'This field is required by your company.' }));
}
