import { describe, expect, it } from 'vitest';
import {
  createCustomerSchema,
  createProductSchema,
  customerNameKey,
  moneyText,
  phoneKey,
  updateCustomerSchema,
  updateProductSchema,
} from './crm.js';

describe('duplicate keys', () => {
  it('treats company-form words and punctuation as the same name', () => {
    const key = customerNameKey('Falcon Tech');
    expect(customerNameKey('FALCON TECH (Pvt.) Ltd.')).toBe(key);
    expect(customerNameKey('Falcon-Tech Private Limited')).toBe(key);
    expect(customerNameKey('Falcon Tech SMC-Pvt Ltd')).toBe(key);
    expect(customerNameKey('Falcon Systems')).not.toBe(key);
  });

  it('keeps a name made only of company words', () => {
    expect(customerNameKey('The Company')).toBe('the company');
  });

  it('compares local and international phone numbers', () => {
    expect(phoneKey('0300-1234567')).toBe('3001234567');
    expect(phoneKey('+92 300 1234567')).toBe('3001234567');
    expect(phoneKey('0092 300 1234567')).toBe('3001234567');
    expect(phoneKey('021 3583 0000')).toBe('2135830000');
    expect(phoneKey('12')).toBeNull();
    expect(phoneKey('')).toBeNull();
  });
});

describe('customer schemas', () => {
  it('turns empty optional fields into null and lower-cases email', () => {
    const v = createCustomerSchema.parse({ name: ' Falcon ', email: 'A@B.PK', ntn: '' });
    expect(v).toMatchObject({ name: 'Falcon', email: 'a@b.pk', ntn: null, allowDuplicate: false });
  });

  it('rejects a bad email or phone', () => {
    expect(createCustomerSchema.safeParse({ name: 'X', email: 'nope' }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: 'X', phone: 'call me' }).success).toBe(false);
  });

  it('needs a version and something to change', () => {
    expect(updateCustomerSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateCustomerSchema.safeParse({ name: 'X' }).success).toBe(false);
    const v = updateCustomerSchema.parse({ version: 2, city: 'Lahore' });
    expect(v).toEqual({ version: 2, city: 'Lahore', allowDuplicate: false });
  });
});

describe('money and products', () => {
  it('keeps money as exact text', () => {
    expect(moneyText.parse('1,500')).toBe('1500');
    expect(moneyText.parse('0.10')).toBe('0.10');
    expect(moneyText.parse('9999999999999999.99')).toBe('9999999999999999.99');
    expect(moneyText.safeParse('12.345').success).toBe(false);
    expect(moneyText.safeParse('-1').success).toBe(false);
    expect(moneyText.safeParse('1e3').success).toBe(false);
    // A JSON number has already lost precision, and commas must be real thousands separators.
    expect(moneyText.safeParse(1500.5).success).toBe(false);
    expect(moneyText.safeParse('1,2,3,4').success).toBe(false);
    expect(moneyText.parse('1,250,000.75')).toBe('1250000.75');
  });

  it('fills product defaults and treats blanks as not set', () => {
    const v = createProductSchema.parse({
      name: 'Laptop',
      salePrice: '250000',
      costPrice: '',
      taxRate: '',
    });
    expect(v).toMatchObject({
      unit: 'pcs',
      currency: 'PKR',
      costPrice: null,
      taxRate: null,
      brandId: null,
    });
  });

  it('leaves out fields that were not sent in an update', () => {
    expect(updateProductSchema.parse({ version: 1, name: 'A' })).toEqual({ version: 1, name: 'A' });
    expect(updateProductSchema.parse({ version: 1, costPrice: null })).toEqual({
      version: 1,
      costPrice: null,
    });
    expect(updateProductSchema.safeParse({ version: 1, taxRate: '101' }).success).toBe(false);
  });
});
