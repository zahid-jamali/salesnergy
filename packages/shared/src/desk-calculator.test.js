import { describe, expect, it } from 'vitest';
import { calculateDeskValue } from './desk-calculator.js';

describe('My Desk calculator', () => {
  it('calculates gross margin as a percentage of the selling price', () => {
    expect(calculateDeskValue({ mode: 'margin', sellingPrice: '120', cost: '150' })).toEqual({
      profit: '-30.00',
      marginPercent: '-25.00',
    });
  });

  it('rounds tax before adding it to the subtotal', () => {
    expect(calculateDeskValue({ mode: 'tax', subtotal: '1.05', rate: '10' })).toEqual({
      tax: '0.11',
      total: '1.16',
    });
  });

  it('converts using the given rate without losing cents on large amounts', () => {
    expect(
      calculateDeskValue({ mode: 'currency', amount: '9007199254740993.01', rate: '1' }),
    ).toEqual({ convertedAmount: '9007199254740993.01' });
  });

  it.each([
    { mode: 'margin', sellingPrice: '0', cost: '5' },
    { mode: 'currency', amount: '1', rate: '0' },
    { mode: 'currency', amount: '1e6', rate: '1' },
    { mode: 'tax', subtotal: 1.05, rate: '10' },
  ])('rejects invalid input %j', (values) => {
    expect(() => calculateDeskValue(values)).toThrow();
  });
});
