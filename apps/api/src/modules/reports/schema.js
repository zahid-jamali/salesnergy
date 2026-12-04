// @ts-check
// Query schemas for the goal 21 reports. Every report takes dates from 2000 to 2100 and `format=csv`.
import { z } from 'zod';

const isoDate = z.iso
  .date({ error: 'Enter a date like 2026-12-31.' })
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Choose a date from 2000 to 2100.');

const format = z.enum(['json', 'csv']).default('json');

/** Whole days from a to b (both YYYY-MM-DD). @param {string} a @param {string} b */
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5;

/** @param {{ from: string, to: string }} v */
const ordered = (v) => v.from <= v.to;
const orderedIssue = { message: 'The start date must be on or before the end date.', path: ['to'] };

const range = { from: isoDate, to: isoDate, format };

export const rangeQuerySchema = z.object(range).refine(ordered, orderedIssue);

export const dayBookQuerySchema = z
  .object(range)
  .refine(ordered, orderedIssue)
  .refine((v) => daysBetween(v.from, v.to) <= 3 * 366, {
    message: 'Choose a range of at most 3 years.',
    path: ['to'],
  });

export const profitAndLossQuerySchema = z
  .object({ ...range, compareFrom: isoDate.optional(), compareTo: isoDate.optional() })
  .refine(ordered, orderedIssue)
  .refine((v) => !v.compareFrom === !v.compareTo, {
    message: 'Choose both comparison dates, or neither.',
    path: ['compareTo'],
  })
  .refine((v) => !v.compareFrom || !v.compareTo || v.compareFrom <= v.compareTo, {
    message: 'The comparison start must be on or before its end.',
    path: ['compareTo'],
  });

export const asOfQuerySchema = z.object({ asOf: isoDate, format });

export const customerStatementQuerySchema = z
  .object({ customerId: z.uuid(), ...range })
  .refine(ordered, orderedIssue);

export const vendorStatementQuerySchema = z
  .object({ vendorId: z.uuid(), ...range })
  .refine(ordered, orderedIssue);

export const cashBookQuerySchema = z
  .object({ accountId: z.uuid(), ...range })
  .refine(ordered, orderedIssue);
