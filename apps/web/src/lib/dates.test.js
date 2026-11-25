import { describe, expect, it } from 'vitest';
import { formatDate } from './dates.js';

describe('formatDate', () => {
  it.each([
    ['DD/MM/YYYY', '25/11/2026'],
    ['MM/DD/YYYY', '11/25/2026'],
    ['YYYY-MM-DD', '2026-11-25'],
    [undefined, '25/11/2026'],
  ])('%s', (format, out) => {
    expect(formatDate('2026-11-25', format)).toBe(out);
  });

  it('returns unknown input unchanged', () => {
    expect(formatDate('soon')).toBe('soon');
  });
});
