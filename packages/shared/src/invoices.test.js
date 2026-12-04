import { describe, expect, it } from 'vitest';
import {
  computeInvoiceLine,
  computeInvoiceTotals,
  createCreditNoteSchema,
  createInvoiceSchema,
  invoiceOpenAmount,
  postInvoiceSchema,
  toBaseAmounts,
  updateInvoiceSchema,
} from './invoices.js';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

describe('computeInvoiceLine', () => {
  it('takes the whole source gross for the full quantity', () => {
    expect(
      computeInvoiceLine({
        sourceQuantity: '3',
        sourceGross: '1000.00',
        quantity: '3',
        discountPercent: '10',
        taxRate: '18',
      }),
    ).toEqual({
      gross: '1000.00',
      discount: '100.00',
      net: '900.00',
      tax: '162.00',
      total: '1062.00',
    });
  });

  it('prorates partial quantities with half-up rounding', () => {
    // 1000 x 1/3 = 333.333.. -> 333.33; 2/3 -> 666.67
    expect(
      computeInvoiceLine({ sourceQuantity: '3', sourceGross: '1000', quantity: '1' }).gross,
    ).toBe('333.33');
    const two = computeInvoiceLine({
      sourceQuantity: '3',
      sourceGross: '1000',
      quantity: '2',
      taxRate: '17',
    });
    expect(two).toEqual({
      gross: '666.67',
      discount: '0.00',
      net: '666.67',
      tax: '113.33',
      total: '780.00',
    });
    // 0.005 rounds up
    expect(
      computeInvoiceLine({ sourceQuantity: '2', sourceGross: '0.01', quantity: '1' }).gross,
    ).toBe('0.01');
  });

  it('gives the last piece the rest of the source gross, so pieces add up exactly', () => {
    const src = { sourceQuantity: '3', sourceGross: '200.00' };
    const one = computeInvoiceLine({ ...src, quantity: '1' }).gross;
    const two = computeInvoiceLine({
      ...src,
      quantity: '1',
      billedQuantity: '1',
      billedGross: one,
    }).gross;
    const three = computeInvoiceLine({
      ...src,
      quantity: '1',
      billedQuantity: '2',
      billedGross: '133.34',
    }).gross;
    expect([one, two, three]).toEqual(['66.67', '66.67', '66.66']);
    expect(() =>
      computeInvoiceLine({ ...src, quantity: '2', billedQuantity: '2', billedGross: '133.34' }),
    ).toThrow();
  });

  it('handles zero prices and refuses bad quantities', () => {
    expect(
      computeInvoiceLine({ sourceQuantity: '1', sourceGross: '0', quantity: '1', taxRate: '18' })
        .total,
    ).toBe('0.00');
    expect(() =>
      computeInvoiceLine({ sourceQuantity: '1', sourceGross: '10', quantity: '2' }),
    ).toThrow();
    expect(() =>
      computeInvoiceLine({ sourceQuantity: '1', sourceGross: '10', quantity: '0' }),
    ).toThrow();
  });
});

describe('computeInvoiceTotals', () => {
  it('sums rounded lines and groups tax per rate', () => {
    const t = computeInvoiceTotals([
      { sourceQuantity: '1', sourceGross: '100.00', quantity: '1', taxRate: '18' },
      { sourceQuantity: '2', sourceGross: '50.00', quantity: '1', taxRate: '0' },
      { sourceQuantity: '1', sourceGross: '200.00', quantity: '1', taxRate: '18.00' },
    ]);
    expect(t).toMatchObject({
      subtotal: '325.00',
      discount: '0.00',
      net: '325.00',
      tax: '54.00',
      grandTotal: '379.00',
    });
    expect(t.taxByRate).toEqual([
      { rate: '0.00', taxable: '25.00', tax: '0.00' },
      { rate: '18.00', taxable: '300.00', tax: '54.00' },
    ]);
  });

  it('is zero for no lines', () => {
    expect(computeInvoiceTotals([])).toMatchObject({ grandTotal: '0.00', taxByRate: [] });
  });
});

describe('toBaseAmounts', () => {
  it('is the same amounts at rate 1', () => {
    expect(toBaseAmounts({ net: '900.00', tax: '162.00', grandTotal: '1062.00' }, '1')).toEqual({
      net: '900.00',
      tax: '162.00',
      grandTotal: '1062.00',
      rounding: '0.00',
    });
  });

  it('converts with a rate and returns the rounding difference', () => {
    // 0.03 x 0.5 = 0.015 -> 0.02 each; total 0.06 x 0.5 = 0.03 -> rounding -0.01
    expect(toBaseAmounts({ net: '0.03', tax: '0.03', grandTotal: '0.06' }, '0.5')).toEqual({
      net: '0.02',
      tax: '0.02',
      grandTotal: '0.03',
      rounding: '-0.01',
    });
    expect(
      toBaseAmounts({ net: '1000.00', tax: '180.00', grandTotal: '1180.00' }, '280.125'),
    ).toEqual({ net: '280125.00', tax: '50422.50', grandTotal: '330547.50', rounding: '0.00' });
  });
});

describe('schemas', () => {
  it('accepts an order or a delivery note, not both', () => {
    expect(createInvoiceSchema.safeParse({ salesOrderId: ID }).success).toBe(true);
    expect(
      createInvoiceSchema.safeParse({
        salesOrderId: ID,
        lines: [{ salesOrderLineId: ID2, quantity: '1.5' }],
      }).success,
    ).toBe(true);
    expect(createInvoiceSchema.safeParse({ deliveryNoteId: ID }).success).toBe(true);
    expect(createInvoiceSchema.safeParse({ salesOrderId: ID, deliveryNoteId: ID2 }).success).toBe(
      false,
    );
    expect(
      createInvoiceSchema.safeParse({
        salesOrderId: ID,
        lines: [{ salesOrderLineId: ID2, quantity: 1 }],
      }).success,
    ).toBe(false);
    expect(
      createInvoiceSchema.safeParse({
        salesOrderId: ID,
        lines: [
          { salesOrderLineId: ID2, quantity: '1' },
          { salesOrderLineId: ID2, quantity: '1' },
        ],
      }).success,
    ).toBe(false);
  });

  it('checks edits, rates and credit notes', () => {
    expect(updateInvoiceSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateInvoiceSchema.safeParse({ version: 1, dueDate: null }).success).toBe(true);
    expect(postInvoiceSchema.safeParse({ version: 1, baseRate: '0' }).success).toBe(false);
    expect(postInvoiceSchema.safeParse({ version: 1, baseRate: '280.5' }).success).toBe(true);
    expect(
      createCreditNoteSchema.safeParse({
        invoiceId: ID,
        lines: [{ invoiceLineId: ID2, quantity: '1' }],
        reason: 'Returned damaged',
      }).success,
    ).toBe(true);
    expect(
      createCreditNoteSchema.safeParse({
        invoiceId: ID,
        lines: [{ invoiceLineId: ID2, quantity: '1' }],
        reason: 'x',
      }).success,
    ).toBe(false);
  });

  it('works out the open amount', () => {
    expect(invoiceOpenAmount('1180.00', '118.00')).toBe('1062.00');
    expect(invoiceOpenAmount('1180.00', '0')).toBe('1180.00');
  });
});
