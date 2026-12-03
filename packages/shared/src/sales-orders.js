// @ts-check
// Sales orders and sales targets (goal 16): request schemas and the target period and progress maths.
// Shared by the API and the web screens. Contract: docs/planning/goal-16-plan.md.
import Decimal from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const SALES_ORDER_STATUSES = Object.freeze([
  'draft',
  'confirmed',
  'in_fulfilment',
  'partially_delivered',
  'delivered',
  'invoiced',
  'closed',
  'cancelled',
]);

export const SALES_ORDER_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  confirmed: 'Confirmed',
  in_fulfilment: 'In fulfilment',
  partially_delivered: 'Partially delivered',
  delivered: 'Delivered',
  invoiced: 'Invoiced',
  closed: 'Closed',
  cancelled: 'Cancelled',
});

/** Orders whose value counts towards targets (confirmed and later, never cancelled). */
export const COUNTED_ORDER_STATUSES = Object.freeze(
  SALES_ORDER_STATUSES.filter((s) => s !== 'draft' && s !== 'cancelled'),
);

const uuid = z.uuid();
const isoDate = z.iso.date({ error: 'Enter a date like 2026-12-31.' });
const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

export const createSalesOrderSchema = z.object({ quotationId: uuid });

export const updateSalesOrderSchema = z
  .object({
    version: z.number().int().min(1),
    customerReference: optionalText(100).optional(),
    expectedDeliveryDate: isoDate
      .nullish()
      .transform((v) => v ?? null)
      .optional(),
    deliveryAddress: optionalText(500).optional(),
    notes: optionalText(4000).optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change.');

export const confirmSalesOrderSchema = z.object({
  version: z.number().int().min(1),
  // 1 unit of the order currency = baseRate units of the company base currency.
  baseRate: z
    .string({ error: 'Enter the rate as text, for example "280.50".' })
    .trim()
    .refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
      message: 'Enter an exchange rate above 0.',
    })
    .optional(),
});

export const cancelSalesOrderSchema = z.object({
  version: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Say briefly why.').max(1000),
});

export const salesOrderListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...SALES_ORDER_STATUSES, 'all']).default('all'),
  customerId: uuid.optional(),
  dealId: uuid.optional(),
  ownerId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Targets -------------------------------------------------------------------------------------

export const TARGET_PERIOD_KINDS = Object.freeze(['3m', '6m', '12m', 'custom']);

/** @param {string} d YYYY-MM-DD @returns {number} days since 1970-01-01 (UTC, no time zone surprises) */
const dayNumber = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
/** @param {number} n */
const fromDayNumber = (n) => new Date(n * 864e5).toISOString().slice(0, 10);

/**
 * The last day of a 3, 6 or 12 month period that starts on `start` (a month's first day).
 * @param {'3m' | '6m' | '12m'} kind @param {string} start YYYY-MM-01
 */
export function periodEnd(kind, start) {
  const months = { '3m': 3, '6m': 6, '12m': 12 }[kind];
  const y = +start.slice(0, 4);
  const m = +start.slice(5, 7) - 1 + months;
  // Day 0 of the month after the period = its last day.
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export const setTargetSchema = z
  .object({
    userId: uuid,
    periodKind: z.enum(['3m', '6m', '12m', 'custom']),
    periodStart: isoDate,
    periodEnd: isoDate,
    amount: z
      .string({ error: 'Enter the amount as text, for example "5000000".' })
      .trim()
      .transform((v) => v.replace(/,/g, ''))
      .refine((v) => /^\d{1,16}(\.\d{1,2})?$/.test(v), {
        message: 'Enter an amount like 5000000 or 5000000.50.',
      }),
    notes: optionalText(1000),
    version: z.number().int().min(1).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.periodEnd < v.periodStart) {
      ctx.addIssue({
        code: 'custom',
        path: ['periodEnd'],
        message: 'The end is before the start.',
      });
      return;
    }
    if (dayNumber(v.periodEnd) - dayNumber(v.periodStart) > 366) {
      ctx.addIssue({ code: 'custom', path: ['periodEnd'], message: 'Use at most one year.' });
    }
    if (v.periodKind !== 'custom') {
      if (!v.periodStart.endsWith('-01')) {
        ctx.addIssue({
          code: 'custom',
          path: ['periodStart'],
          message: 'A 3, 6 or 12 month period starts on the first day of a month.',
        });
      } else if (periodEnd(v.periodKind, v.periodStart) !== v.periodEnd) {
        ctx.addIssue({
          code: 'custom',
          path: ['periodEnd'],
          message: `This period should end on ${periodEnd(v.periodKind, v.periodStart)}.`,
        });
      }
    }
  });

export const targetPeriodQuerySchema = z
  .object({ periodStart: isoDate, periodEnd: isoDate })
  .refine((v) => v.periodEnd >= v.periodStart, {
    path: ['periodEnd'],
    message: 'The end is before the start.',
  });

/**
 * Progress against a target (exact decimals; amounts as text).
 * expected = target x elapsed days / total days (both ends included), on pace when achieved >= expected.
 * @param {{ target: string, achieved: string, periodStart: string, periodEnd: string, today: string }} p
 */
export function targetProgress({ target, achieved, periodStart, periodEnd: end, today }) {
  const t = new D(target);
  const a = new D(achieved);
  const totalDays = dayNumber(end) - dayNumber(periodStart) + 1;
  const elapsed = Math.min(totalDays, Math.max(0, dayNumber(today) - dayNumber(periodStart) + 1));
  const expected = t.mul(elapsed).div(totalDays).toDecimalPlaces(2);
  const percent = t.isZero() ? null : a.div(t).mul(100).toDecimalPlaces(2);
  const shortfall = D.max(0, t.minus(a));
  return {
    percent: percent === null ? null : percent.toFixed(2),
    expected: expected.toFixed(2),
    onPace: a.gte(expected),
    shortfall: shortfall.toFixed(2),
    elapsedDays: elapsed,
    totalDays,
    endsOn: fromDayNumber(dayNumber(end)),
  };
}
