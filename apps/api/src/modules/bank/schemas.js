// @ts-check
// Request validation for bank reconciliation (goal 21 decision 2).
import { z } from 'zod';
import { MAX_CSV_ROWS, cleanText } from './csv.js';

const uuid = z.uuid();
const isoDate = z.iso
  .date({ error: 'Enter a date like 2026-12-31.' })
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Choose a date from 2000 to 2100.');

/** Signed money text with up to 2 decimals ("-1,500.5" is accepted as "-1500.5"). */
const signedMoney = z
  .string({ error: 'Enter an amount as text, for example "1500.00".' })
  .trim()
  .transform((v) => v.replace(/,/g, ''))
  .refine((v) => /^-?\d{1,16}(\.\d{1,2})?$/.test(v), {
    message: 'Enter an amount with up to 2 decimals.',
  });

const nonZeroMoney = signedMoney.refine((v) => !/^-?0+(\.0+)?$/.test(v), {
  message: 'Enter an amount other than zero.',
});

/** Text with formula characters and control characters removed. */
const safeText = (/** @type {number} */ max) =>
  z
    .string()
    .transform((v) => cleanText(v))
    .pipe(z.string().max(max, `Use at most ${max} characters.`));

export const statementLineSchema = z.object({
  date: isoDate,
  description: safeText(500).pipe(z.string().min(1, 'Enter a description.')),
  reference: safeText(100)
    .nullish()
    .transform((v) => (v ? v : null)),
  amount: nonZeroMoney,
});

const statementFields = {
  bankAccountId: uuid,
  periodStart: isoDate,
  periodEnd: isoDate,
  openingBalance: signedMoney.optional(),
  closingBalance: signedMoney,
};

/** @param {{ periodStart: string, periodEnd: string }} v @param {z.RefinementCtx} ctx */
const periodCheck = (v, ctx) => {
  if (v.periodEnd < v.periodStart) {
    ctx.addIssue({
      code: 'custom',
      path: ['periodEnd'],
      message: 'The end date cannot be before the start date.',
    });
  }
};

/** Header fields of a CSV upload (multipart form fields). */
export const statementHeaderSchema = z.object(statementFields).superRefine(periodCheck);

/** A statement typed by hand (JSON). */
export const createStatementSchema = z
  .object({
    ...statementFields,
    lines: z.array(statementLineSchema).max(MAX_CSV_ROWS).default([]),
  })
  .superRefine(periodCheck);

export const statementListQuerySchema = z.object({
  bankAccountId: uuid.optional(),
  status: z.enum(['open', 'closed', 'all']).default('all'),
});

export const matchSchema = z.object({
  statementLineId: uuid,
  journalLineIds: z
    .array(uuid)
    .min(1, 'Choose at least one book entry.')
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each book entry once.'),
});

export const adjustSchema = z.object({
  accountId: uuid,
  memo: z.string().trim().min(3, 'Write what this entry is for.').max(500).optional(),
});

export const unreconciledQuerySchema = z
  .object({ from: isoDate.optional(), to: isoDate.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ['to'],
    message: 'The end date cannot be before the start date.',
  });
