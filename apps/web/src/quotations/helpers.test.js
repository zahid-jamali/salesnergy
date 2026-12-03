import { describe, expect, it } from 'vitest';
import { saveQuotationVersionSchema } from '@salesnergy/shared';
import {
  brandTitle,
  buildSavePayload,
  cleanNumber,
  computeLive,
  errorsUnder,
  fieldErrorsFrom,
  foreignCurrencies,
  formToEngineInput,
  listFiltersToParams,
  moveItem,
  productToLine,
  readListFilters,
  rowStatus,
  rulesFromSettings,
  statusLabel,
  todayText,
  versionToForm,
} from './helpers.js';

const version = {
  versionNo: 1,
  status: 'draft',
  currency: 'PKR',
  exchangeRates: { USD: '280.50', EUR: '300' },
  validUntil: '2026-12-31',
  notes: null,
  terms: 'Payment in 30 days',
  lockVersion: 3,
  sections: [
    {
      id: 's1',
      title: 'HP Solution',
      brandId: '22222222-2222-4222-8222-222222222222',
      mode: 'included',
      lines: [
        {
          id: 'l1',
          productId: '11111111-1111-4111-8111-111111111111',
          description: 'Laptop',
          quantity: '2',
          unit: 'pcs',
          unitPrice: '100000.00',
          currency: 'PKR',
          discountPercent: '10',
          taxRate: '18',
          costPrice: '80000.00',
        },
      ],
    },
    {
      id: 's2',
      title: 'Dell option',
      brandId: null,
      mode: 'optional',
      lines: [
        {
          id: 'l2',
          productId: null,
          description: 'Server',
          quantity: '1',
          unit: 'pcs',
          unitPrice: '1000',
          currency: 'USD',
          discountPercent: '0',
          taxRate: '0',
        },
      ],
    },
  ],
};

describe('list filters', () => {
  it('reads safe defaults and keeps dealId when writing back', () => {
    const f = readListFilters(new URLSearchParams('status=bogus&page=-2'));
    expect(f).toEqual({ search: '', status: 'all', page: 1 });
    expect(
      listFiltersToParams(
        { search: 'QT', status: 'expired', page: 2 },
        new URLSearchParams('dealId=d1'),
      ),
    ).toEqual({ dealId: 'd1', search: 'QT', status: 'expired', page: '2' });
    expect(listFiltersToParams({ search: '', status: 'all', page: 1 })).toEqual({});
  });

  it('labels statuses and shows expired for approved past valid-until', () => {
    expect(statusLabel('pending_approval')).toBe('Pending approval');
    expect(statusLabel('expired')).toBe('Expired');
    expect(rowStatus({ status: 'sent', validUntil: '2026-01-01' }, '2026-02-01')).toBe('expired');
    expect(rowStatus({ status: 'draft', validUntil: '2026-01-01' }, '2026-02-01')).toBe('draft');
    expect(todayText(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('versionToForm / buildSavePayload', () => {
  it('round-trips a version into a payload the shared schema accepts', () => {
    const form = versionToForm(version);
    expect(form.sections[0].titleTouched).toBe(true);
    expect(form.sections[1].lines[0].costPrice).toBe('');
    const payload = buildSavePayload(form, { lockVersion: 3, canCost: true });
    expect(payload.exchangeRates).toEqual({ USD: '280.50' }); // EUR not used: dropped
    expect(payload.notes).toBeNull();
    expect(payload.sections[0].lines[0]).toEqual({
      productId: '11111111-1111-4111-8111-111111111111',
      description: 'Laptop',
      quantity: '2',
      unit: 'pcs',
      unitPrice: '100000.00',
      currency: 'PKR',
      discountPercent: '10',
      taxRate: '18',
      costPrice: '80000.00',
    });
    expect(payload.sections[1].lines[0].costPrice).toBeNull();
    expect(saveQuotationVersionSchema.safeParse(payload).success).toBe(true);
  });

  it('never sends costPrice without the cost permission', () => {
    const payload = buildSavePayload(versionToForm(version), { lockVersion: 3, canCost: false });
    for (const s of payload.sections) {
      for (const l of s.lines) expect('costPrice' in l).toBe(false);
    }
  });

  it('keeps amounts as exact text and strips grouping commas', () => {
    const form = versionToForm(version);
    form.sections[0].lines[0].unitPrice = '1,234,567.89';
    form.sections[0].lines[0].discountPercent = '';
    form.validUntil = '';
    const payload = buildSavePayload(form, { lockVersion: 1, canCost: false });
    expect(payload.sections[0].lines[0].unitPrice).toBe('1234567.89');
    expect(payload.sections[0].lines[0].discountPercent).toBe('0');
    expect(payload.validUntil).toBeNull();
    expect(cleanNumber('12,34')).toBe('12,34');
  });
});

describe('engine input and live totals', () => {
  it('lists foreign currencies and builds engine input', () => {
    const form = versionToForm(version);
    expect(foreignCurrencies(form)).toEqual(['USD']);
    const input = formToEngineInput(form, { canCost: false });
    expect(input.sections[0].lines[0].costPrice).toBeNull();
    expect(input.exchangeRates).toEqual({ USD: '280.50' });
  });

  it('computes totals with optional sections left out of the grand total', () => {
    const form = versionToForm(version);
    const live = computeLive(form, { canCost: true, rules: null });
    expect(live.problem).toBe('');
    // 2 x 100000 = 200000, -10% = 180000, +18% = 212400
    expect(live.result?.totals.grandTotal).toBe('212400.00');
    expect(live.result?.sections[1].totals.total).toBe('280500.00');
    expect(live.lineResults[form.sections[0].lines[0].key].total).toBe('212400.00');
    expect(live.result?.totals.margin).toBe('11.11');
  });

  it('shows approval warnings from company rules', () => {
    const live = computeLive(versionToForm(version), {
      canCost: true,
      rules: rulesFromSettings({ discountApprovalPercent: '5', minMarginPercent: '15' }),
    });
    expect(live.result?.approval.needed).toBe(true);
    expect(live.result?.approval.reasons).toHaveLength(2);
  });

  it('keeps line problems by line and totals the valid lines only', () => {
    const form = versionToForm(version);
    form.exchangeRates = {};
    const live = computeLive(form, { canCost: false, rules: null });
    const badKey = form.sections[1].lines[0].key;
    expect(live.lineProblems[badKey]).toBe('Add the exchange rate for USD to PKR.');
    expect(live.partial).toBe(true);
    expect(live.problem).toMatch(/One line has a problem/);
    expect(live.result?.totals.grandTotal).toBe('212400.00');
  });

  it('strips the line prefix from engine messages', () => {
    const form = versionToForm(version);
    form.sections[0].lines[0].quantity = 'abc';
    const live = computeLive(form, { canCost: false, rules: null });
    expect(live.lineProblems[form.sections[0].lines[0].key]).toBe(
      'quantity is not a valid number.',
    );
  });
});

describe('small helpers', () => {
  it('fills a line from a product, cost only with permission', () => {
    const p = {
      id: 'p9',
      name: 'Switch',
      description: null,
      unit: 'pcs',
      salePrice: '5000.00',
      costPrice: '4000.00',
      currency: 'USD',
      taxRate: null,
    };
    expect(productToLine(p, { canCost: false, currency: 'PKR' })).toMatchObject({
      productId: 'p9',
      description: 'Switch',
      unitPrice: '5000.00',
      currency: 'USD',
      taxRate: '0',
      costPrice: '',
    });
    expect(productToLine(p, { canCost: true, currency: 'PKR' }).costPrice).toBe('4000.00');
  });

  it('moves items and builds titles and error maps', () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    const same = [1, 2];
    expect(moveItem(same, 0, -1)).toBe(same);
    expect(brandTitle('HP')).toBe('HP Solution');
    expect(
      errorsUnder(
        { 'sections.0.lines.1.quantity': 'Bad', 'sections.0.title': 'T', 'sections.1.title': 'X' },
        'sections.0.lines.1.',
      ),
    ).toEqual({ quantity: 'Bad' });
    expect(errorsUnder({ 'sections.0.title': 'T' }, 'sections.0.')).toEqual({ title: 'T' });
  });
});

describe('fieldErrorsFrom', () => {
  it('accepts text and array paths', () => {
    expect(
      fieldErrorsFrom({
        details: [
          { path: 'sections.0.title', message: 'A' },
          { path: ['sections', 0, 'lines', 1, 'quantity'], message: 'B' },
          { path: 'sections.0.title', message: 'C' },
          { message: 'no path' },
        ],
      }),
    ).toEqual({ 'sections.0.title': 'A', 'sections.0.lines.1.quantity': 'B' });
    expect(fieldErrorsFrom(new Error('x'))).toEqual({});
  });
});
