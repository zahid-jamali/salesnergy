// @ts-check
// Goal 19: accounting core schemas (chart of accounts, fiscal periods, journals, ledger) and the exact
// double-entry balance check. Money is text in JSON and decimal.js in code, never JavaScript floats.
import Decimal from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const ACCOUNT_TYPES = Object.freeze(['asset', 'liability', 'equity', 'income', 'expense']);

export const ACCOUNT_TYPE_LABELS = Object.freeze({
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense',
});

/** Accounts the system posts to. Each company has exactly one account per key. */
export const SYSTEM_ACCOUNT_KEYS = Object.freeze([
  'cash',
  'bank',
  'receivable',
  'withholding_receivable',
  'inventory',
  'payable',
  'sales_tax_payable',
  'retained_earnings',
  'sales',
  'sales_returns',
  'cogs',
  'rounding',
  // Goal 20
  'petty_cash',
  'cheques_in_hand',
  'input_sales_tax',
  'withholding_payable',
  'customer_advances',
  'exchange_gain_loss',
]);

/** Kinds of money accounts (goal 20): asset accounts money is received into or paid from. */
export const MONEY_KINDS = Object.freeze(['cash', 'bank', 'petty_cash']);
export const MONEY_KIND_LABELS = Object.freeze({
  cash: 'Cash',
  bank: 'Bank',
  petty_cash: 'Petty cash',
});

export const JOURNAL_SOURCES = Object.freeze([
  'manual',
  'invoice',
  'credit_note',
  'reversal',
  'receipt',
  'cheque_clearing',
  'money_transfer',
  'bill',
  'vendor_payment',
  'expense',
  'bank_adjustment',
]);
export const JOURNAL_STATUSES = Object.freeze(['posted', 'reversed']);
export const PERIOD_STATUSES = Object.freeze(['open', 'locked']);

/** Types whose balance is normally on the debit side (the rest are credit-side). */
export const DEBIT_NATURE_TYPES = Object.freeze(['asset', 'expense']);

const uuid = z.uuid();
const isoDate = z.iso
  .date({ error: 'Enter a date like 2026-12-31.' })
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Choose a date from 2000 to 2100.');

const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

/** Non-negative money as text with up to 2 decimals ("1,500.5" is accepted as "1500.5"). */
export const accountingMoneyText = z
  .string({ error: 'Enter an amount as text, for example "1500.00".' })
  .trim()
  .transform((v) => v.replace(/,/g, ''))
  .refine((v) => /^\d{1,16}(\.\d{1,2})?$/.test(v), {
    message: 'Enter a non-negative amount with up to 2 decimals.',
  });

// ---- Chart of accounts --------------------------------------------------------------------------

const accountCode = z
  .string()
  .trim()
  .min(1, 'Enter an account code.')
  .max(20, 'Use at most 20 characters.')
  .regex(/^[0-9A-Za-z][0-9A-Za-z.-]*$/, 'Use letters, numbers, dots or dashes.');
const accountName = z
  .string()
  .trim()
  .min(1, 'Enter an account name.')
  .max(120, 'Use at most 120 characters.');

export const createGlAccountSchema = z.object({
  code: accountCode,
  name: accountName,
  type: z.enum(ACCOUNT_TYPES),
  parentId: uuid.nullish().transform((v) => v ?? null),
});

export const updateGlAccountSchema = z
  .object({
    version: z.number().int().min(1),
    code: accountCode.optional(),
    name: accountName.optional(),
    type: z.enum(ACCOUNT_TYPES).optional(),
    parentId: uuid.nullable().optional(),
    isActive: z.boolean().optional(),
    // Goal 20: money accounts (asset accounts only; the kind is required when it is one).
    isMoneyAccount: z.boolean().optional(),
    moneyKind: z.enum(MONEY_KINDS).nullish(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), {
    message: 'Change at least one field.',
  })
  .refine((v) => v.isMoneyAccount !== true || !!v.moneyKind, {
    message: 'Choose the kind of money account.',
    path: ['moneyKind'],
  })
  .refine((v) => !v.moneyKind || v.isMoneyAccount === true, {
    message: 'Only a money account has a kind.',
    path: ['moneyKind'],
  });

export const glAccountListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  type: z.enum(ACCOUNT_TYPES).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

// ---- Fiscal periods -----------------------------------------------------------------------------

export const fiscalPeriodQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});

/** A period by its fiscal year and number (1 = first month of the year). */
export const fiscalPeriodRefSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  periodNo: z.number().int().min(1).max(12),
});

// ---- Journals -----------------------------------------------------------------------------------

export const journalLineSchema = z
  .object({
    accountId: uuid,
    debit: accountingMoneyText.default('0'),
    credit: accountingMoneyText.default('0'),
    memo: optionalText(500),
  })
  .refine((l) => new D(l.debit).gt(0) !== new D(l.credit).gt(0), {
    message: 'Enter a debit or a credit on each line, not both.',
  });

/**
 * Exact double-entry check. Lines need at least two rows, each with exactly one of debit or credit
 * above zero, and total debits equal to total credits.
 * @param {ReadonlyArray<{ debit?: string | null, credit?: string | null }>} lines
 * @returns {{ ok: boolean, debit: string, credit: string, error: string | null }}
 */
export function checkJournalBalance(lines) {
  let debit = new D(0);
  let credit = new D(0);
  let error = null;
  if (!Array.isArray(lines) || lines.length < 2) error = 'A journal needs at least two lines.';
  for (const l of Array.isArray(lines) ? lines : []) {
    let dr;
    let cr;
    try {
      dr = new D(l.debit || '0');
      cr = new D(l.credit || '0');
    } catch {
      error = 'An amount is not a number.';
      continue;
    }
    if (dr.isNegative() || cr.isNegative() || dr.gt(0) === cr.gt(0)) {
      error ??= 'Enter a debit or a credit on each line, not both.';
    }
    if (dr.decimalPlaces() > 2 || cr.decimalPlaces() > 2) {
      error ??= 'Use at most 2 decimals.';
    }
    debit = debit.plus(dr);
    credit = credit.plus(cr);
  }
  if (!error && !debit.eq(credit)) error = 'Total debits must equal total credits.';
  return { ok: error === null, debit: debit.toFixed(2), credit: credit.toFixed(2), error };
}

export const createJournalSchema = z
  .object({
    date: isoDate,
    memo: z.string().trim().min(3, 'Write what this journal is for.').max(500),
    lines: z.array(journalLineSchema).min(2, 'A journal needs at least two lines.').max(200),
  })
  .superRefine((v, ctx) => {
    const r = checkJournalBalance(v.lines);
    if (!r.ok) ctx.addIssue({ code: 'custom', path: ['lines'], message: r.error ?? 'Invalid.' });
  });

export const reverseJournalSchema = z.object({
  date: isoDate.optional(),
  memo: optionalText(500),
});

export const journalListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  source: z.enum([...JOURNAL_SOURCES, 'all']).default('all'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Ledger and trial balance -------------------------------------------------------------------

export const ledgerQuerySchema = z
  .object({
    accountId: uuid,
    from: isoDate.optional(),
    to: isoDate.optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(500).default(100),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'The start date must be on or before the end date.',
    path: ['to'],
  });

export const trialBalanceQuerySchema = z.object({ asOf: isoDate.optional() });
