import { describe, expect, it } from 'vitest';
import { formatAmount } from './money.js';

describe('formatAmount', () => {
  it.each([
    ['4999.00', '4,999.00'],
    ['1234567.5', '1,234,567.50'],
    ['0', '0.00'],
    ['999999999999.99', '999,999,999,999.99'],
    ['abc', 'abc'],
  ])('%s -> %s', (input, out) => {
    expect(formatAmount(input)).toBe(out);
  });
});
