import { describe, expect, it } from 'vitest';
import {
  computeQuotationTotals,
  convertQuotationAmount,
  QuotationTotalsError,
} from './quotation-totals.js';

const line = (o = {}) => ({ quantity: '1', unitPrice: '0', ...o });
const q = (sections, extra = {}) => ({ currency: 'USD', sections, ...extra });

describe('quotation totals: sections', () => {
  it('never adds optional alternatives (HP 300 + Dell 400 is not 700)', () => {
    const r = computeQuotationTotals(
      q([
        { mode: 'optional', lines: [line({ unitPrice: '300' })] },
        { mode: 'optional', lines: [line({ unitPrice: '400' })] },
      ]),
    );
    expect(r.totals.grandTotal).toBe('0.00');
    expect(r.sections.map((s) => s.totals.total)).toEqual(['300.00', '400.00']);
  });

  it('counts included and selected, not optional or declined', () => {
    const r = computeQuotationTotals(
      q([
        { mode: 'included', lines: [line({ unitPrice: '100' })] },
        { mode: 'selected', lines: [line({ unitPrice: '300' })] },
        { mode: 'declined', lines: [line({ unitPrice: '400' })] },
        { mode: 'optional', lines: [line({ unitPrice: '50' })] },
      ]),
    );
    expect(r.totals.grandTotal).toBe('400.00');
  });

  it('handles empty quotations and sections', () => {
    expect(computeQuotationTotals(q([])).totals.grandTotal).toBe('0.00');
    const r = computeQuotationTotals(q([{ mode: 'included', lines: [] }]));
    expect(r.sections[0].totals).toMatchObject({ subtotal: '0.00', total: '0.00' });
    expect(r.totals.margin).toBeNull();
  });

  it('refuses an unknown mode', () => {
    expect(() => computeQuotationTotals(q([{ mode: 'maybe', lines: [] }]))).toThrow(
      QuotationTotalsError,
    );
  });
});

describe('quotation totals: lines and rounding', () => {
  it('applies discount then tax per line, rounding half-up at fixed points', () => {
    const r = computeQuotationTotals(
      q([
        {
          mode: 'included',
          lines: [
            line({ quantity: '3', unitPrice: '33.335', discountPercent: '10', taxRate: '18' }),
          ],
        },
      ]),
    );
    // gross 100.005 -> 100.01; discount 10.001 -> 10.00; net 90.01; tax 16.2018 -> 16.20
    expect(r.sections[0].lines[0].amounts).toEqual({
      gross: '100.01',
      discount: '10.00',
      net: '90.01',
      tax: '16.20',
      total: '106.21',
    });
  });

  it('sums rounded line amounts (no hidden fractions)', () => {
    const lines = Array.from({ length: 3 }, () => line({ unitPrice: '0.005' }));
    const r = computeQuotationTotals(q([{ mode: 'included', lines }]));
    expect(r.totals.grandTotal).toBe('0.03');
  });

  it('is exact where floats are not (0.1 + 0.2)', () => {
    const r = computeQuotationTotals(
      q([{ mode: 'included', lines: [line({ unitPrice: '0.1' }), line({ unitPrice: '0.2' })] }]),
    );
    expect(r.totals.grandTotal).toBe('0.30');
  });

  it('keeps very large amounts exact', () => {
    const r = computeQuotationTotals(
      q([{ mode: 'included', lines: [line({ quantity: '1000', unitPrice: '9999999999999.99' })] }]),
    );
    expect(r.totals.grandTotal).toBe('9999999999999990.00');
  });

  it('allows fractional quantities and zero prices, refuses bad numbers', () => {
    const r = computeQuotationTotals(
      q([{ mode: 'included', lines: [line({ quantity: '2.5', unitPrice: '10' }), line()] }]),
    );
    expect(r.totals.grandTotal).toBe('25.00');
    for (const bad of [
      line({ quantity: '0' }),
      line({ unitPrice: '-1' }),
      line({ discountPercent: '101' }),
      line({ taxRate: '-5' }),
      line({ unitPrice: 'abc' }),
      line({ unitPrice: 12 }),
    ]) {
      expect(() => computeQuotationTotals(q([{ mode: 'included', lines: [bad] }]))).toThrow(
        QuotationTotalsError,
      );
    }
  });

  it('allows a 100% discount', () => {
    const r = computeQuotationTotals(
      q([
        {
          mode: 'included',
          lines: [line({ unitPrice: '50', discountPercent: '100', taxRate: '18' })],
        },
      ]),
    );
    expect(r.totals.grandTotal).toBe('0.00');
  });
});

describe('quotation totals: currencies', () => {
  it('converts foreign lines with the saved rate before adding', () => {
    const r = computeQuotationTotals({
      currency: 'PKR',
      exchangeRates: { USD: '280.50' },
      sections: [
        {
          mode: 'included',
          lines: [
            line({ unitPrice: '100', currency: 'USD' }),
            line({ unitPrice: '1000', currency: 'PKR' }),
          ],
        },
      ],
    });
    expect(r.totals.grandTotal).toBe('29050.00');
  });

  it('refuses a foreign line without a rate, or a zero rate', () => {
    const sections = [{ mode: 'included', lines: [line({ unitPrice: '1', currency: 'EUR' })] }];
    expect(() => computeQuotationTotals({ currency: 'PKR', sections })).toThrow(/EUR/);
    expect(() =>
      computeQuotationTotals({ currency: 'PKR', exchangeRates: { EUR: '0' }, sections }),
    ).toThrow(QuotationTotalsError);
  });
});

describe('quotation totals: margin and approval', () => {
  const costed = (price, cost, extra = {}) => line({ unitPrice: price, costPrice: cost, ...extra });

  it('works out cost and margin over counted lines with a cost', () => {
    const r = computeQuotationTotals(
      q([
        { mode: 'included', lines: [costed('100', '80'), line({ unitPrice: '50' })] },
        { mode: 'optional', lines: [costed('100', '10')] },
      ]),
    );
    expect(r.totals.cost).toBe('80.00');
    expect(r.totals.margin).toBe('20.00');
  });

  it('needs approval for a discount above the limit', () => {
    const r = computeQuotationTotals(
      q([{ mode: 'included', lines: [line({ unitPrice: '10', discountPercent: '15' })] }]),
      { discountLimitPercent: '10' },
    );
    expect(r.approval.needed).toBe(true);
    expect(r.approval.reasons[0]).toMatch(/Discount above the 10% limit/);
    const ok = computeQuotationTotals(
      q([{ mode: 'included', lines: [line({ unitPrice: '10', discountPercent: '10' })] }]),
      { discountLimitPercent: '10' },
    );
    expect(ok.approval.needed).toBe(false);
  });

  it('checks the lowest margin over every optional choice', () => {
    const r = computeQuotationTotals(
      q([
        { mode: 'included', lines: [costed('100', '70')] },
        { mode: 'optional', lines: [costed('100', '99')] },
        { mode: 'optional', lines: [costed('100', '50')] },
      ]),
      { minMarginPercent: '20' },
    );
    expect(r.totals.margin).toBe('30.00');
    expect(r.totals.lowestMargin).toBe('15.50');
    expect(r.approval).toMatchObject({ needed: true, marginTooLow: true });
  });

  it('does not judge margin without any cost', () => {
    const r = computeQuotationTotals(q([{ mode: 'included', lines: [line({ unitPrice: '5' })] }]), {
      minMarginPercent: '20',
    });
    expect(r.totals.margin).toBeNull();
    expect(r.approval.needed).toBe(false);
  });

  it('treats cost on a zero or negative costed net as -100% margin', () => {
    const r = computeQuotationTotals(
      q([{ mode: 'included', lines: [costed('100', '40', { discountPercent: '100' })] }]),
      { minMarginPercent: '-50' },
    );
    expect(r.totals.margin).toBe('-100.00');
    expect(r.totals.lowestMargin).toBe('-100.00');
    expect(r.approval).toMatchObject({ needed: true, marginTooLow: true });
    const free = computeQuotationTotals(q([{ mode: 'included', lines: [costed('0', '0')] }]));
    expect(free.totals.margin).toBeNull();
  });

  it('needs approval when a minimum margin is set and some lines have no cost', () => {
    const sections = [
      { mode: 'included', lines: [costed('100', '50')] },
      { mode: 'optional', lines: [line({ unitPrice: '10' })] },
    ];
    const r = computeQuotationTotals(q(sections), {
      minMarginPercent: '20',
      requireCostForMargin: true,
    });
    expect(r.approval.needed).toBe(true);
    expect(r.approval.marginTooLow).toBe(false);
    expect(r.approval.reasons).toEqual([
      'Some lines have no cost price, so the margin cannot be checked.',
    ]);
    expect(computeQuotationTotals(q(sections), { minMarginPercent: '20' }).approval.needed).toBe(
      false,
    );
    const declined = computeQuotationTotals(
      q([sections[0], { mode: 'declined', lines: [line({ unitPrice: '10' })] }]),
      { minMarginPercent: '20', requireCostForMargin: true },
    );
    expect(declined.approval.needed).toBe(false);
  });
});

describe('quotation totals: converting amounts', () => {
  const pkr = { currency: 'PKR', exchangeRates: { USD: '280.50', EUR: '300' } };

  it('converts through the quotation currency and rounds half up', () => {
    expect(convertQuotationAmount('50.00', 'USD', 'PKR', pkr)).toBe('14025.00');
    expect(convertQuotationAmount('14025', 'PKR', 'USD', pkr)).toBe('50.00');
    expect(convertQuotationAmount('100', 'USD', 'EUR', pkr)).toBe('93.50');
    expect(convertQuotationAmount('1', 'PKR', 'USD', pkr)).toBe('0.00');
    expect(convertQuotationAmount('7.005', 'PKR', 'PKR', pkr)).toBe('7.01');
  });

  it('returns null without a usable rate', () => {
    expect(convertQuotationAmount('10', 'GBP', 'PKR', pkr)).toBeNull();
    expect(convertQuotationAmount('10', 'PKR', 'GBP', pkr)).toBeNull();
    expect(
      convertQuotationAmount('10', 'USD', 'PKR', { currency: 'PKR', exchangeRates: { USD: '0' } }),
    ).toBeNull();
  });
});
