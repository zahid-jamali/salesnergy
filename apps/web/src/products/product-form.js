// Product form state <-> API payload. Money and rates stay as text the whole way (never floats).
import { createProductSchema, updateProductSchema } from '@salesnergy/shared';

export const emptyProductForm = {
  sku: '',
  name: '',
  brandId: '',
  unit: 'pcs',
  salePrice: '',
  costPrice: '',
  currency: 'PKR',
  taxRate: '',
  description: '',
};

/** @typedef {typeof emptyProductForm} ProductForm */

/** Form values from a product object. @param {any} p @returns {ProductForm} */
export function productToForm(p) {
  return {
    sku: p.sku ?? '',
    name: p.name ?? '',
    brandId: p.brandId ?? '',
    unit: p.unit ?? 'pcs',
    salePrice: p.salePrice ?? '',
    costPrice: p.costPrice ?? '',
    currency: p.currency ?? 'PKR',
    taxRate: p.taxRate ?? '',
    description: p.description ?? '',
  };
}

/** First message per field from Zod issues or the API's validation details. @param {{ path: unknown, message: string }[]} issues */
export function fieldErrors(issues) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const i of issues ?? []) {
    const key = Array.isArray(i.path)
      ? String(i.path[0] ?? '')
      : String(i.path ?? '').split('.')[0];
    if (key && !out[key]) out[key] = i.message;
  }
  return out;
}

/**
 * Validates the form with the same schema as the API and builds the request body.
 * Cost price is left out completely without the cost permission (the server refuses it).
 * @param {ProductForm} form
 * @param {{ canCost: boolean, version?: number }} options `version` means an update
 * @returns {{ ok: true, data: Record<string, unknown> } | { ok: false, errors: Record<string, string> }}
 */
export function buildProductPayload(form, { canCost, version }) {
  const input = { ...form };
  if (!canCost) delete (/** @type {any} */ (input).costPrice);
  const parsed =
    version === undefined
      ? createProductSchema.safeParse(input)
      : updateProductSchema.safeParse({ ...input, version });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error.issues) };
  const data = /** @type {Record<string, unknown>} */ ({ ...parsed.data });
  if (!canCost) delete data.costPrice;
  return { ok: true, data };
}
