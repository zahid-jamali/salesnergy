import { describe, expect, it } from 'vitest';
import { salesReportFiltersSchema } from './reporting.js';

describe('sales report filters', () => {
  const year = { from: '2028-01-01', to: '2028-12-31' };
  const id = '9652b809-3a1e-4530-ac66-d4d57ef9832f';

  it('accepts an inclusive leap year and the supported filters', () => {
    const filters = { ...year, teamId: id, ownerId: id, brandId: id, customerId: id };
    expect(salesReportFiltersSchema.parse(filters)).toEqual(filters);
  });

  it.each([
    { to: '2029-01-01' },
    { to: '2027-12-31' },
    { to: '2028-02-30' },
    { from: '1999-01-01' },
    { brandId: 'not-a-brand-id' },
  ])('rejects invalid report input %j', (change) => {
    expect(salesReportFiltersSchema.safeParse({ ...year, ...change }).success).toBe(false);
  });

  it('strips fields outside the report filter contract', () => {
    expect(salesReportFiltersSchema.parse({ ...year, tenantId: id, scope: 'all' })).toEqual(year);
  });
});
