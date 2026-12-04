// @ts-check
// The posting engine (goal 19). Everything that writes to the general ledger (manual journals, invoices,
// credit notes, reversals) goes through postEntry, inside the caller's withTenant transaction.
// Rules (docs/rules/money-accounting.md):
// - Debits = credits, at least two lines, each line one-sided: checked here with decimal.js and again by
//   a deferred database trigger at commit.
// - The entry date's fiscal period must be open (periods of a year are created on first use from the
//   company's fiscalYearStartMonth). The period row is share-locked, so a concurrent lock waits.
// - Every account must exist in this company and be active (share-locked while posting).
// - Idempotent per (source, sourceId): posting the same document again returns the existing entry.
// - Posted entries are never edited or deleted; reverseEntry posts the mirror entry and marks the
//   original reversed.
import Decimal from 'decimal.js';
import { checkJournalBalance } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { checkJournalMoneyOut } from './money-lock.js';
import * as repo from './repository.js';

/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ accountId: string, debit?: string | null, credit?: string | null, memo?: string | null }} PostingLine */
/**
 * @typedef {{
 *   date: string,
 *   memo: string,
 *   source: 'manual' | 'invoice' | 'credit_note' | 'reversal' | 'receipt' | 'cheque_clearing'
 *     | 'money_transfer' | 'bill' | 'vendor_payment' | 'expense' | 'bank_adjustment',
 *   sourceId?: string | null,
 *   lines: PostingLine[],
 * }} PostingInput
 */

/**
 * System accounts that only their own documents post to (invoices, credit notes, and later payments,
 * bills and stock), so subledgers and the general ledger always agree. Manual journals cannot use them.
 */
export const DOCUMENT_ONLY_ACCOUNT_KEYS = Object.freeze([
  'receivable',
  'payable',
  'sales',
  'sales_returns',
  'sales_tax_payable',
  'withholding_receivable',
  'inventory',
  'cheques_in_hand',
  'customer_advances',
  'input_sales_tax',
  'withholding_payable',
]);

/** Today's date in Pakistan as YYYY-MM-DD. */
export const todayInKarachi = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

/** Financial year a date falls in, named by the calendar year it starts in. @param {string} date @param {number} startMonth */
export const fiscalYearOfDate = (date, startMonth) => {
  const [y, m] = date.split('-').map(Number);
  return m >= startMonth ? y : y - 1;
};

/**
 * Makes sure the fiscal year of `date` has its 12 periods and returns the period the date is in.
 * @param {Trx} trx @param {AuthContext} auth @param {string} date
 */
export async function periodFor(trx, auth, date) {
  const profile = await repo.getCompanyProfile(trx, { share: true });
  const startMonth = profile?.fiscal_year_start_month ?? 7;
  await repo.ensureYearPeriods(trx, auth.tenantId, fiscalYearOfDate(date, startMonth), startMonth);
  const period = await repo.periodForDate(trx, date);
  if (!period) throw new AppError('NO_PERIOD', 400, 'No fiscal period covers this date.');
  return { period, baseCurrency: /** @type {string} */ (profile?.base_currency ?? 'PKR').trim() };
}

/**
 * @param {Trx} trx @param {AuthContext} auth @param {PostingInput} input @param {RequestMeta} [meta]
 * @param {{ reversalOfId?: string }} [internal]
 * @returns {Promise<{ id: string, number: string, created: boolean }>}
 */
async function post(trx, auth, input, meta, internal = {}) {
  const sourceId = input.sourceId ?? null;
  if ((input.source === 'manual') !== (sourceId === null)) {
    throw new AppError('INVALID_SOURCE', 400, 'Only manual journals have no source document.');
  }
  if (sourceId) {
    await repo.lockSource(trx, `journal:${auth.tenantId}:${input.source}:${sourceId}`);
    const existingId = await repo.findBySource(trx, input.source, sourceId);
    if (existingId) {
      const existing = await repo.getEntry(trx, existingId);
      return { id: existingId, number: existing.number, created: false };
    }
  }

  const balance = checkJournalBalance(input.lines);
  if (!balance.ok || new Decimal(balance.debit).lte(0)) {
    throw new AppError('UNBALANCED', 400, balance.error ?? 'Enter the journal amounts.');
  }

  const accountIds = [...new Set(input.lines.map((l) => l.accountId))];
  const accounts = await repo.getAccountsForPosting(trx, accountIds);
  if (accounts.length !== accountIds.length) {
    throw new AppError('ACCOUNT_NOT_FOUND', 400, 'An account on this journal was not found.');
  }
  if (input.source === 'manual') {
    const kept = accounts.find((a) => DOCUMENT_ONLY_ACCOUNT_KEYS.includes(a.system_key));
    if (kept) {
      throw new AppError(
        'SYSTEM_ACCOUNT_MANUAL',
        409,
        `Account ${kept.code} ${kept.name} is posted by its documents (invoices, credit notes, payments), not by manual journals.`,
      );
    }
  }
  // A reversal undoes what was posted, even on an account that was deactivated since.
  const inactive = internal.reversalOfId ? null : accounts.find((a) => !a.is_active);
  if (inactive) {
    throw new AppError(
      'ACCOUNT_INACTIVE',
      400,
      `Account ${inactive.code} ${inactive.name} is not active.`,
    );
  }

  // Money out of cash or petty cash never takes it below zero, for every journal (manual journals and
  // reversals too), at the entry date and after it.
  await checkJournalMoneyOut(trx, auth.tenantId, input.lines, input.date);

  const { period, baseCurrency } = await periodFor(trx, auth, input.date);
  if (period.status !== 'open') {
    throw new AppError(
      'PERIOD_LOCKED',
      409,
      'This fiscal period is locked. Choose a date in an open period.',
    );
  }

  const number = await repo.nextJournalNumber(trx);
  const id = await repo.insertEntry(trx, {
    tenant_id: auth.tenantId,
    number,
    entry_date: input.date,
    period_id: period.id,
    memo: input.memo.trim(),
    source: input.source,
    source_id: sourceId,
    currency: baseCurrency,
    total: balance.debit,
    reversal_of_id: internal.reversalOfId ?? null,
    created_by: auth.userId,
  });
  await repo.insertLines(
    trx,
    input.lines.map((l, i) => ({
      tenant_id: auth.tenantId,
      journal_entry_id: id,
      position: i + 1,
      account_id: l.accountId,
      debit: new Decimal(l.debit || '0').toFixed(2),
      credit: new Decimal(l.credit || '0').toFixed(2),
      currency: baseCurrency,
      memo: l.memo ?? null,
    })),
  );
  await recordAudit(trx, auth.tenantId, {
    action: 'journal.posted',
    actorUserId: auth.userId,
    entityType: 'journal_entry',
    entityId: id,
    newValues: {
      number,
      date: input.date,
      source: input.source,
      sourceId,
      total: balance.debit,
      lines: input.lines.length,
    },
    meta,
  });
  return { id, number, created: true };
}

/**
 * Posts a balanced journal entry. Idempotent per (source, sourceId).
 * @param {Trx} trx caller's withTenant transaction
 * @param {AuthContext} auth
 * @param {PostingInput} input
 * @param {RequestMeta} [meta]
 * @returns {Promise<{ id: string, number: string, created: boolean }>}
 */
export const postEntry = (trx, auth, input, meta) => post(trx, auth, input, meta);

/**
 * Reverses a posted entry with a mirror entry (debits and credits swapped) and marks it reversed.
 * Only manual journals are reversed directly; a document's journal (receipt, bill, payment, expense,
 * cheque clearing, transfer) only by its own service (void, bounce), which passes `fromDocument`.
 * @param {Trx} trx @param {AuthContext} auth @param {string} entryId
 * @param {{ date?: string, memo?: string | null }} [opts] @param {RequestMeta} [meta]
 * @param {{ fromDocument?: boolean }} [internal]
 * @returns {Promise<{ id: string, number: string, created: boolean }>}
 */
export async function reverseEntry(trx, auth, entryId, opts = {}, meta, internal = {}) {
  const original = await repo.lockEntry(trx, entryId);
  if (!original) throw new AppError('NOT_FOUND', 404, 'This journal was not found.');
  if (original.status !== 'posted') {
    throw new AppError('ALREADY_REVERSED', 409, 'This journal was already reversed.');
  }
  if (
    !internal.fromDocument &&
    !['manual', 'invoice', 'credit_note', 'reversal'].includes(original.source)
  ) {
    throw new AppError(
      'DOCUMENT_JOURNAL',
      409,
      'This journal belongs to a document (receipt, bill, payment, expense or transfer). Void the document instead.',
    );
  }
  if (original.source === 'invoice' || original.source === 'credit_note') {
    throw new AppError(
      'USE_CREDIT_NOTE',
      409,
      'This journal belongs to an invoice or credit note. Make a credit note instead.',
    );
  }
  if (original.source === 'reversal') {
    throw new AppError(
      'CANNOT_REVERSE',
      409,
      'A reversal cannot be reversed. Post a new journal instead.',
    );
  }
  const date = opts.date ?? todayInKarachi();
  if (date < original.entry_date) {
    throw new AppError(
      'REVERSAL_DATE',
      400,
      'The reversal date cannot be before the journal date.',
    );
  }
  const lines = await repo.getEntryLines(trx, entryId);
  const reversal = await post(
    trx,
    auth,
    {
      date,
      memo: opts.memo || `Reversal of ${original.number}`,
      source: 'reversal',
      sourceId: entryId,
      lines: lines.map((l) => ({
        accountId: l.account_id,
        debit: l.credit,
        credit: l.debit,
        memo: l.memo,
      })),
    },
    meta,
    { reversalOfId: entryId },
  );
  // The database lets a document journal become reversed only when this transaction names it.
  if (original.source !== 'manual') {
    await trx.raw("select set_config('app.document_reversal', ?, true)", [entryId]);
  }
  await repo.markReversed(trx, entryId, reversal.id);
  await recordAudit(trx, auth.tenantId, {
    action: 'journal.reversed',
    actorUserId: auth.userId,
    entityType: 'journal_entry',
    entityId: entryId,
    newValues: {
      number: original.number,
      reversalId: reversal.id,
      reversalNumber: reversal.number,
    },
    meta,
  });
  return reversal;
}
