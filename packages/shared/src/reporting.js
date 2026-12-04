// @ts-check
import { z } from 'zod';

export const DASHBOARD_QUERY = `query SalesDashboard($from: String!, $to: String!) {
  dashboard(from: $from, to: $to) {
    sales { currency count amount }
    pipeline { name count }
    targets { name amount achieved currency periodStart periodEnd }
  }
}`;

export const DASHBOARD_WIDGETS = Object.freeze(['sales', 'pipeline', 'targets']);

const reportDate = z.iso.date().refine((date) => date >= '2000-01-01' && date <= '2100-12-31', {
  message: 'Choose a date from 2000 to 2100.',
});

export const salesReportFiltersSchema = z
  .object({
    from: reportDate,
    to: reportDate,
    teamId: z.uuid().optional(),
    ownerId: z.uuid().optional(),
    brandId: z.uuid().optional(),
    customerId: z.uuid().optional(),
  })
  .refine((filters) => filters.from <= filters.to, {
    path: ['to'],
    message: 'The end date must be on or after the start date.',
  })
  .refine(
    (filters) =>
      Date.parse(`${filters.to}T00:00:00Z`) - Date.parse(`${filters.from}T00:00:00Z`) <=
      365 * 86_400_000,
    { path: ['to'], message: 'Choose a range of at most 366 days.' },
  );
