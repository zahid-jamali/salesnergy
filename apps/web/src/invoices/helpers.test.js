import { describe, expect, it } from 'vitest';
import {
  canInvoiceOrder,
  cleanRate,
  commonTaxRate,
  creditNoteDraft,
  creditableQuantity,
  docTotals,
  invoiceActions,
  invoiceChanges,
  invoiceFiltersToParams,
  invoiceStatusLabel,
  needsBaseRate,
  readInvoiceFilters,
  toInvoicePrintDoc,
} from './helpers.js';

describe('status and actions', () => {
  it('offers draft actions only to managers', () => {
    expect(invoiceActions('draft', false)).toEqual([]);
    expect(invoiceActions('draft', true)).toEqual(['edit', 'post', 'cancel']);
    expect(invoiceActions('posted', false)).toEqual(['print']);
    expect(invoiceActions('partially_paid', true)).toEqual(['print', 'credit']);
    expect(invoiceActions('cancelled', true)).toEqual([]);
    expect(invoiceStatusLabel('partially_paid')).toBe('Partly paid');
  });
  it('asks for a rate only in a foreign currency', () => {
    expect(needsBaseRate({ currency: 'USD', baseCurrency: 'PKR' })).toBe(true);
    expect(needsBaseRate({ currency: 'PKR', baseCurrency: 'PKR' })).toBe(false);
    expect(cleanRate('1,280.50')).toBe('1280.50');
    expect(cleanRate('0')).toBeNull();
    expect(cleanRate('abc')).toBeNull();
  });
});

describe('filters', () => {
  it('round-trips and drops defaults', () => {
    const f = readInvoiceFilters(new URLSearchParams('status=paid&page=2&search=INV'));
    expect(f).toEqual({ search: 'INV', status: 'paid', page: 2 });
    expect(invoiceFiltersToParams(f)).toEqual({ search: 'INV', status: 'paid', page: '2' });
    expect(readInvoiceFilters(new URLSearchParams('status=x')).status).toBe('all');
  });
});

describe('canInvoiceOrder', () => {
  it('needs a confirmed or later order that is not fully invoiced', () => {
    expect(canInvoiceOrder({ status: 'draft', lines: [] })).toBe(false);
    expect(canInvoiceOrder({ status: 'cancelled' })).toBe(false);
    expect(canInvoiceOrder({ status: 'invoiced' })).toBe(false);
    expect(canInvoiceOrder({ status: 'confirmed', lines: [{ quantity: '2' }] })).toBe(true);
    expect(
      canInvoiceOrder({
        status: 'delivered',
        lines: [{ quantity: '2', invoicedQuantity: '2.000' }],
      }),
    ).toBe(false);
    expect(
      canInvoiceOrder({
        status: 'delivered',
        lines: [
          { quantity: '2', invoicedQuantity: '2' },
          { quantity: '1.5', invoicedQuantity: '1' },
        ],
      }),
    ).toBe(true);
  });
});

describe('invoiceChanges', () => {
  const inv = { version: 4, invoiceDate: '2026-12-01', dueDate: null, notes: '' };
  it('sends only changed fields with the version', () => {
    expect(invoiceChanges(inv, { invoiceDate: '2026-12-01', dueDate: '', notes: '' })).toBeNull();
    expect(
      invoiceChanges(inv, { invoiceDate: '2026-12-01', dueDate: '2026-12-16', notes: '' }),
    ).toEqual({
      version: 4,
      dueDate: '2026-12-16',
    });
  });
  it('refuses a due date before the invoice date and an empty invoice date', () => {
    expect(
      invoiceChanges(inv, { invoiceDate: '2026-12-01', dueDate: '2026-11-01', notes: '' }),
    ).toEqual({
      error: 'The due date must be on or after the invoice date.',
    });
    expect(invoiceChanges(inv, { invoiceDate: '', dueDate: '', notes: '' })).toEqual({
      error: 'Enter the invoice date.',
    });
  });
});

describe('credit notes', () => {
  const lines = [
    { id: 'l1', description: 'Laptop', quantity: '3', creditedQuantity: '1' },
    { id: 'l2', description: 'Cable', quantity: '2.5' },
  ];
  it('works out what is left to credit exactly', () => {
    expect(creditableQuantity(lines[0])).toBe('2');
    expect(creditableQuantity(lines[1])).toBe('2.5');
    expect(creditableQuantity({ quantity: '1', creditedQuantity: '1' })).toBe('0');
  });
  it('builds the body from typed quantities', () => {
    expect(creditNoteDraft(lines, { l1: '2', l2: '' }, ' faulty ')).toEqual({
      ok: true,
      lines: [{ invoiceLineId: 'l1', quantity: '2' }],
      reason: 'faulty',
    });
  });
  it('refuses too much, bad numbers, nothing and no reason', () => {
    expect(creditNoteDraft(lines, { l1: '3' }, 'faulty')).toMatchObject({
      ok: false,
      lineId: 'l1',
    });
    expect(creditNoteDraft(lines, { l2: 'x' }, 'faulty')).toMatchObject({
      ok: false,
      lineId: 'l2',
    });
    expect(creditNoteDraft(lines, { l1: '0' }, 'faulty')).toMatchObject({ ok: false });
    expect(creditNoteDraft(lines, { l1: '1' }, '')).toMatchObject({
      ok: false,
      error: 'Write why the credit note is given.',
    });
  });
});

describe('print document', () => {
  it('maps the invoice to the flat layout with one tax rate when all lines share it', () => {
    const doc = toInvoicePrintDoc({
      number: 'INV-1',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-16',
      currency: 'PKR',
      customerName: 'Acme',
      lines: [
        {
          description: 'A',
          quantity: '1',
          unitPrice: '100.00',
          taxRate: '18.00',
          netAmount: '100.00',
        },
        {
          description: 'B',
          quantity: '2',
          unitPrice: '50.00',
          taxRate: '18.00',
          netAmount: '100.00',
        },
      ],
      totals: { net: '200.00', tax: '36.00', total: '236.00' },
    });
    expect(doc.taxRate).toBe('18');
    expect(doc.lines[1].amount).toBe('100.00');
    expect(doc.total).toBe('236.00');
    expect(doc.dueDate).toBe('2026-12-16');
    expect(commonTaxRate([{ taxRate: '18' }, { taxRate: '17.5' }])).toBe('');
  });
  it('accepts grandTotal / subtotal names too', () => {
    expect(docTotals({ totals: { subtotal: '1.00', tax: '0.18', grandTotal: '1.18' } })).toEqual({
      net: '1.00',
      tax: '0.18',
      total: '1.18',
    });
  });
});
