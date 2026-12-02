import { describe, expect, it } from 'vitest';
import {
  buildProductPayload,
  emptyProductForm,
  fieldErrors,
  productToForm,
} from './product-form.js';

const form = {
  ...emptyProductForm,
  name: 'HP ProBook',
  salePrice: '285,000.50',
  costPrice: '250000',
};

describe('product form', () => {
  it('keeps money as exact text and sends cost only with the cost permission', () => {
    const withCost = buildProductPayload(form, { canCost: true });
    expect(withCost).toMatchObject({
      ok: true,
      data: { salePrice: '285000.50', costPrice: '250000' },
    });
    const without = buildProductPayload(form, { canCost: false });
    expect(without.ok).toBe(true);
    expect(without.ok && 'costPrice' in without.data).toBe(false);
  });

  it('adds the version for an update', () => {
    const r = buildProductPayload(form, { canCost: false, version: 3 });
    expect(r.ok && r.data.version).toBe(3);
  });

  it('puts schema messages on the fields', () => {
    const r = buildProductPayload({ ...form, name: '', salePrice: '12.345' }, { canCost: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && Object.keys(r.errors).sort()).toEqual(['name', 'salePrice']);
  });

  it('reads API validation details and product objects', () => {
    expect(
      fieldErrors([
        { path: 'sku', message: 'Taken' },
        { path: 'sku', message: 'x' },
      ]),
    ).toEqual({
      sku: 'Taken',
    });
    expect(
      productToForm({ name: 'A', salePrice: '1.00', costPrice: null, taxRate: null }),
    ).toMatchObject({
      name: 'A',
      costPrice: '',
      taxRate: '',
      unit: 'pcs',
    });
  });
});
