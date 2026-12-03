import { describe, expect, it } from 'vitest';
import {
  COUNTED_ORDER_STATUSES,
  confirmSalesOrderSchema,
  periodEnd,
  setTargetSchema,
  targetProgress,
  updateSalesOrderSchema,
} from './sales-orders.js';

const userId = '0f5d1c1e-8a4e-4c55-9c5a-1a2b3c4d5e6f';

describe('target periods', () => {
  it('ends 3, 6 and 12 month periods on the right day, leap years included', () => {
    expect(periodEnd('3m', '2026-01-01')).toBe('2026-03-31');
    expect(periodEnd('6m', '2026-07-01')).toBe('2026-12-31');
    expect(periodEnd('12m', '2026-07-01')).toBe('2027-06-30');
    expect(periodEnd('3m', '2027-12-01')).toBe('2028-02-29');
  });

  it('checks the period matches its kind', () => {
    const base = { userId, amount: '5,000,000' };
    expect(
      setTargetSchema.parse({
        ...base,
        periodKind: '3m',
        periodStart: '2026-01-01',
        periodEnd: '2026-03-31',
      }).amount,
    ).toBe('5000000');
    expect(
      setTargetSchema.safeParse({
        ...base,
        periodKind: '3m',
        periodStart: '2026-01-15',
        periodEnd: '2026-04-14',
      }).success,
    ).toBe(false);
    expect(
      setTargetSchema.safeParse({
        ...base,
        periodKind: '6m',
        periodStart: '2026-01-01',
        periodEnd: '2026-03-31',
      }).success,
    ).toBe(false);
    expect(
      setTargetSchema.safeParse({
        ...base,
        periodKind: 'custom',
        periodStart: '2026-01-10',
        periodEnd: '2026-02-20',
      }).success,
    ).toBe(true);
    expect(
      setTargetSchema.safeParse({
        ...base,
        periodKind: 'custom',
        periodStart: '2026-01-10',
        periodEnd: '2027-02-20',
      }).success,
    ).toBe(false);
    expect(
      setTargetSchema.safeParse({
        ...base,
        periodKind: 'custom',
        periodStart: '2026-02-10',
        periodEnd: '2026-01-20',
      }).success,
    ).toBe(false);
    expect(
      setTargetSchema.safeParse({
        ...base,
        amount: 5000000,
        periodKind: '3m',
        periodStart: '2026-01-01',
        periodEnd: '2026-03-31',
      }).success,
    ).toBe(false);
  });
});

describe('target progress', () => {
  const p = { periodStart: '2026-01-01', periodEnd: '2026-03-31' }; // 90 days

  it('works out percent, expected by today, pace and shortfall exactly', () => {
    const r = targetProgress({
      ...p,
      target: '9000000',
      achieved: '3500000.50',
      today: '2026-01-30',
    });
    expect(r).toMatchObject({
      percent: '38.89',
      expected: '3000000.00',
      onPace: true,
      shortfall: '5499999.50',
      elapsedDays: 30,
      totalDays: 90,
    });
  });

  it('is behind pace when below the expected amount, and caps days at the period', () => {
    expect(
      targetProgress({ ...p, target: '900', achieved: '100', today: '2026-02-14' }).onPace,
    ).toBe(false);
    const after = targetProgress({ ...p, target: '900', achieved: '1000', today: '2026-06-01' });
    expect(after).toMatchObject({
      elapsedDays: 90,
      expected: '900.00',
      shortfall: '0.00',
      percent: '111.11',
    });
    const before = targetProgress({ ...p, target: '900', achieved: '0', today: '2025-12-01' });
    expect(before).toMatchObject({ elapsedDays: 0, expected: '0.00', onPace: true });
  });

  it('has no percent for a zero target', () => {
    expect(
      targetProgress({ ...p, target: '0', achieved: '10', today: '2026-01-10' }).percent,
    ).toBeNull();
  });
});

describe('sales order schemas', () => {
  it('counts confirmed and later orders, never drafts or cancelled ones', () => {
    expect(COUNTED_ORDER_STATUSES).toContain('confirmed');
    expect(COUNTED_ORDER_STATUSES).toContain('invoiced');
    expect(COUNTED_ORDER_STATUSES).not.toContain('draft');
    expect(COUNTED_ORDER_STATUSES).not.toContain('cancelled');
  });

  it('validates edits and the base rate', () => {
    expect(updateSalesOrderSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateSalesOrderSchema.parse({ version: 1, customerReference: '' })).toEqual({
      version: 1,
      customerReference: null,
    });
    expect(confirmSalesOrderSchema.safeParse({ version: 1, baseRate: '0' }).success).toBe(false);
    expect(confirmSalesOrderSchema.safeParse({ version: 1, baseRate: 280.5 }).success).toBe(false);
    expect(confirmSalesOrderSchema.parse({ version: 1, baseRate: '280.50' }).baseRate).toBe(
      '280.50',
    );
  });
});
