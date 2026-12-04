// @ts-check
// Bank reconciliation (goal 21 decision 2). Contract: docs/planning/goal-21-plan.md.
// Rules:
// - Statements belong to one bank money account (money_kind 'bank'); cash and petty cash are refused.
// - Every change takes the statement row lock and then the account's reconciliation lock, so matching,
//   adjusting and closing on one bank account never interleave.
// - A statement line is matched once, to journal lines of that bank account whose entries are posted
//   (share-locked, so a reversal waits), not matched before, with the same signed total
//   (debit - credit = statement amount). The database also enforces "once" and "same account".
// - Suggestions: matchable book lines with the same amount, dated within 3 days of the bank line.
// - Unmatched lines can become a journal through postEntry (source 'bank_adjustment'): money in =
//   Dr bank, Cr the chosen account; money out = Dr the chosen account, Cr bank. Adjustments stay
//   matched (the journal is in the ledger for good).
// - difference = closing balance - (opening balance + matched lines). Close only when every line is
//   matched and the difference is zero; a closed statement is locked (also by database triggers).
// - Every change is audited.
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { DOCUMENT_ONLY_ACCOUNT_KEYS, postEntry } from '../accounting/posting.js';
import { getMoneyAccount } from '../accounting/money-lock.js';
import * as repo from './repository.js';
import { MAX_CSV_ROWS } from './csv.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {{ date: string, description: string, reference: string | null, amount: string }} LineInput */
/**
 * @typedef {{ bankAccountId: string, periodStart: string, periodEnd: string, openingBalance?: string,
 *   closingBalance: string, lines: LineInput[], source: 'csv' | 'manual', fileName?: string | null }} CreateInput
 */

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const money = (/** @type {Decimal.Value} */ v) => new D(v).toFixed(2);

const notFound = () => new AppError('NOT_FOUND', 404, 'This bank statement was not found.');
const closedError = () =>
  new AppError('STATEMENT_CLOSED', 409, 'This statement is closed and cannot be changed.');
const canAdjustTo = (account) =>
  !account.is_money_account && !DOCUMENT_ONLY_ACCOUNT_KEYS.includes(account.system_key);

/** @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003')
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  if (err?.code === '23514') {
    if (err.constraint === 'bank_statements_closed_locked') return closedError();
    if (err.constraint === 'bank_match_lines_account') {
      return new AppError(
        'WRONG_ACCOUNT',
        409,
        'Choose book entries on this statement’s bank account.',
      );
    }
    if (err.constraint?.startsWith('fiscal_periods_')) {
      return new AppError(
        'DATE_OUT_OF_RANGE',
        400,
        'Choose a date in a financial year from 2000 to 2100.',
      );
    }
    if (err.constraint === 'journal_period_locked') {
      return new AppError(
        'PERIOD_LOCKED',
        409,
        'This fiscal period is locked. Choose a date in an open period.',
      );
    }
  }
  if (err?.code === '23505') {
    return new AppError(
      'ALREADY_MATCHED',
      409,
      'This bank line or book entry was matched by someone else. Reload and try again.',
    );
  }
  if (err?.code === '23514') {
    return new AppError('CONFLICT', 409, 'Someone else changed this statement. Reload it.');
  }
  return err;
}

/** @param {any} s @param {any} totals */
function publicStatement(s, totals) {
  const difference = new D(s.closing_balance)
    .minus(new D(s.opening_balance).plus(totals.matched_total))
    .toFixed(2);
  return {
    id: s.id,
    bankAccountId: s.bank_account_id,
    bankAccountCode: s.account_code,
    bankAccountName: s.account_name,
    periodStart: s.period_start,
    periodEnd: s.period_end,
    source: s.source,
    fileName: s.file_name ?? null,
    status: s.status,
    openingBalance: money(s.opening_balance),
    closingBalance: money(s.closing_balance),
    linesTotal: totals.lines_total,
    matchedTotal: totals.matched_total,
    unmatchedCount: totals.unmatched_count,
    bookBalance: s.status === 'closed' ? money(s.book_balance) : totals.book_balance,
    difference: s.status === 'closed' ? money(s.difference) : difference,
    closedAt: s.closed_at ?? null,
    closedBy: s.closed_by ?? null,
    version: s.version,
    createdAt: s.created_at,
  };
}

/** @param {any} l */
const publicBookLine = (l) => ({
  id: l.id,
  journalEntryId: l.journal_entry_id,
  number: l.number,
  source: l.source,
  date: l.entry_date,
  memo: l.memo ?? null,
  amount: l.amount,
});

/** Dates the API renders as YYYY-MM-DD. @param {any} s */
function dateText(s) {
  for (const k of ['period_start', 'period_end']) {
    if (s[k] instanceof Date) {
      const d = s[k];
      s[k] =
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
  return s;
}

/** @param {{ db: import('knex').Knex }} deps */
export function createBankService({ db }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapDbError(err);
    }
  };

  /**
   * @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} entityId
   * @param {Record<string, unknown>} newValues @param {RequestMeta} meta
   */
  const audit = (trx, auth, action, entityId, newValues, meta) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType: 'bank_statement',
      entityId,
      newValues,
      meta,
    });

  /** @param {Trx} trx @param {AuthContext} auth @param {string} accountId */
  const lockAccount = (trx, auth, accountId) =>
    trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`bank:${auth.tenantId}:${accountId}`]);

  /** Locked open statement. @param {Trx} trx @param {AuthContext} auth @param {string} id */
  async function openStatement(trx, auth, id) {
    const s = await repo.getStatement(trx, id, { lock: true });
    if (!s) throw notFound();
    if (s.status !== 'open') throw closedError();
    await lockAccount(trx, auth, s.bank_account_id);
    return dateText(s);
  }

  /** @param {Trx} trx @param {string} id */
  async function detail(trx, id) {
    const s = await repo.getStatement(trx, id);
    if (!s) throw notFound();
    dateText(s);
    const totals = await repo.getTotals(trx, id, s.bank_account_id, s.period_end);
    const lines = await repo.getLines(trx, id);
    const booked = await repo.getMatchedJournalLines(trx, id);
    const suggestions =
      s.status === 'open' ? await repo.getSuggestions(trx, id, s.bank_account_id) : [];
    /** @type {Map<string, any[]>} */
    const byMatch = new Map();
    for (const b of booked) {
      if (!byMatch.has(b.match_id)) byMatch.set(b.match_id, []);
      byMatch.get(b.match_id)?.push(publicBookLine(b));
    }
    /** @type {Map<string, any[]>} */
    const byLine = new Map();
    for (const c of suggestions) {
      if (!byLine.has(c.statement_line_id)) byLine.set(c.statement_line_id, []);
      byLine.get(c.statement_line_id)?.push(publicBookLine(c));
    }
    return {
      ...publicStatement(s, totals),
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        date: l.txn_date,
        description: l.description,
        reference: l.reference ?? null,
        amount: l.amount,
        match: l.match_id
          ? {
              id: l.match_id,
              kind: l.match_kind,
              journalEntryId: l.match_journal_entry_id ?? null,
              journalLines: byMatch.get(l.match_id) ?? [],
            }
          : null,
        suggestions: l.match_id ? [] : (byLine.get(l.id) ?? []),
      })),
    };
  }

  /** @param {{ periodStart: string, periodEnd: string }} s @param {LineInput[]} lines */
  function checkLineDates(s, lines) {
    const outside = lines
      .map((l, i) => ({ row: i + 1, date: l.date }))
      .filter((l) => l.date < s.periodStart || l.date > s.periodEnd);
    if (outside.length) {
      throw new AppError(
        'LINE_OUTSIDE_PERIOD',
        400,
        `Line dates must be from ${s.periodStart} to ${s.periodEnd}.`,
        { rows: outside.slice(0, 50).map((o) => o.row) },
      );
    }
  }

  return {
    /** @param {AuthContext} auth */
    options: (auth) =>
      inTenant(auth, async (trx) => {
        const accounts = await repo.listActiveAccounts(trx);
        const choice = ({ id, code, name, type }) => ({ id, code, name, type });
        return {
          banks: accounts.filter((a) => a.is_money_account && a.money_kind === 'bank').map(choice),
          adjustmentAccounts: accounts.filter(canAdjustTo).map(choice),
        };
      }),

    /** @param {AuthContext} auth @param {{ bankAccountId?: string, status: string }} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const rows = await repo.listStatements(trx, q);
        return rows.map((r) => {
          dateText(r);
          return {
            id: r.id,
            bankAccountId: r.bank_account_id,
            bankAccountCode: r.account_code,
            bankAccountName: r.account_name,
            periodStart: r.period_start,
            periodEnd: r.period_end,
            source: r.source,
            status: r.status,
            openingBalance: money(r.opening_balance),
            closingBalance: money(r.closing_balance),
            lineCount: r.line_count,
            matchedCount: r.matched_count,
            difference: r.difference,
            createdAt: r.created_at,
          };
        });
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => detail(trx, id)),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const account = await getMoneyAccount(trx, input.bankAccountId, { kinds: ['bank'] });
        checkLineDates(input, input.lines);
        await lockAccount(trx, auth, account.id);
        const opening =
          input.openingBalance ??
          (await repo.lastClosingBalance(trx, account.id, input.periodStart)) ??
          '0.00';
        const id = await repo.insertStatement(trx, {
          tenant_id: auth.tenantId,
          bank_account_id: account.id,
          period_start: input.periodStart,
          period_end: input.periodEnd,
          opening_balance: money(opening),
          closing_balance: money(input.closingBalance),
          source: input.source,
          file_name: input.fileName ?? null,
          created_by: auth.userId,
        });
        await repo.insertLines(
          trx,
          input.lines.map((l, i) => ({
            tenant_id: auth.tenantId,
            statement_id: id,
            line_no: i + 1,
            txn_date: l.date,
            description: l.description,
            reference: l.reference,
            amount: money(l.amount),
            created_by: auth.userId,
          })),
        );
        await audit(
          trx,
          auth,
          'bank_statement.created',
          id,
          {
            bankAccountId: account.id,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            openingBalance: money(opening),
            closingBalance: money(input.closingBalance),
            source: input.source,
            lineCount: input.lines.length,
          },
          meta,
        );
        return detail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {LineInput} line @param {RequestMeta} meta */
    addLine: (auth, id, line, meta) =>
      inTenant(auth, async (trx) => {
        const s = await openStatement(trx, auth, id);
        checkLineDates({ periodStart: s.period_start, periodEnd: s.period_end }, [line]);
        const lineNo = await repo.nextLineNo(trx, id);
        if (lineNo > MAX_CSV_ROWS) {
          throw new AppError(
            'TOO_MANY_LINES',
            400,
            `A statement can have up to ${MAX_CSV_ROWS} lines.`,
          );
        }
        await repo.insertLines(trx, [
          {
            tenant_id: auth.tenantId,
            statement_id: id,
            line_no: lineNo,
            txn_date: line.date,
            description: line.description,
            reference: line.reference,
            amount: money(line.amount),
            created_by: auth.userId,
          },
        ]);
        await audit(
          trx,
          auth,
          'bank_statement.line_added',
          id,
          { lineNo, date: line.date, amount: money(line.amount) },
          meta,
        );
        return detail(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {string} id
     * @param {{ statementLineId: string, journalLineIds: string[] }} input @param {RequestMeta} meta
     */
    match: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const s = await openStatement(trx, auth, id);
        const line = await repo.getLine(trx, id, input.statementLineId);
        if (!line) throw new AppError('LINE_NOT_FOUND', 404, 'This bank line was not found.');
        if (line.match_id) {
          throw new AppError('ALREADY_MATCHED', 409, 'This bank line is already matched.');
        }
        const booked = await repo.lockJournalLines(trx, input.journalLineIds);
        if (booked.length !== input.journalLineIds.length) {
          throw new AppError('JOURNAL_LINE_NOT_FOUND', 404, 'A book entry was not found.');
        }
        if (booked.some((b) => b.account_id !== s.bank_account_id)) {
          throw new AppError(
            'WRONG_ACCOUNT',
            409,
            'Choose book entries on this statement’s bank account.',
          );
        }
        if (booked.some((b) => b.status !== 'posted')) {
          throw new AppError(
            'NOT_POSTED',
            409,
            'A chosen book entry was reversed and cannot be matched.',
          );
        }
        if (booked.some((b) => b.matched)) {
          throw new AppError('ALREADY_MATCHED', 409, 'A chosen book entry is already matched.');
        }
        if (booked.some((b) => !b.matchable || b.entry_date > s.period_end)) {
          throw new AppError(
            'NOT_MATCHABLE',
            409,
            'Choose unreconciled book entries dated on or before the statement end.',
          );
        }
        const total = booked.reduce((sum, b) => sum.plus(b.amount), new D(0));
        if (!total.eq(line.amount)) {
          throw new AppError(
            'TOTALS_DIFFER',
            409,
            `The book entries total ${total.toFixed(2)}, but the bank line is ${money(line.amount)}.`,
            { bookTotal: total.toFixed(2), lineAmount: money(line.amount) },
          );
        }
        const matchId = await repo.insertMatch(trx, {
          tenant_id: auth.tenantId,
          statement_id: id,
          statement_line_id: line.id,
          kind: 'match',
          created_by: auth.userId,
        });
        await repo.insertMatchLines(
          trx,
          input.journalLineIds.map((journalLineId) => ({
            tenant_id: auth.tenantId,
            match_id: matchId,
            journal_line_id: journalLineId,
          })),
        );
        await audit(
          trx,
          auth,
          'bank_statement.matched',
          id,
          {
            matchId,
            statementLineId: line.id,
            journalLineIds: input.journalLineIds,
            amount: money(line.amount),
          },
          meta,
        );
        return detail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {string} matchId @param {RequestMeta} meta */
    unmatch: (auth, id, matchId, meta) =>
      inTenant(auth, async (trx) => {
        await openStatement(trx, auth, id);
        const m = await repo.getMatch(trx, id, matchId);
        if (!m) throw new AppError('MATCH_NOT_FOUND', 404, 'This match was not found.');
        if (m.kind === 'adjustment') {
          throw new AppError(
            'ADJUSTMENT_LOCKED',
            409,
            'A bank adjustment is posted to the books and stays matched.',
          );
        }
        const journalLineIds = await repo.getMatchLineIds(trx, matchId);
        await repo.deleteMatch(trx, matchId);
        await audit(
          trx,
          auth,
          'bank_statement.unmatched',
          id,
          { matchId, statementLineId: m.statement_line_id, journalLineIds },
          meta,
        );
        return detail(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {string} id @param {string} lineId
     * @param {{ accountId: string, memo?: string }} input @param {RequestMeta} meta
     */
    adjust: (auth, id, lineId, input, meta) =>
      inTenant(auth, async (trx) => {
        const s = await openStatement(trx, auth, id);
        const line = await repo.getLine(trx, id, lineId);
        if (!line) throw new AppError('LINE_NOT_FOUND', 404, 'This bank line was not found.');
        if (line.match_id) {
          throw new AppError('ALREADY_MATCHED', 409, 'This bank line is already matched.');
        }
        const account = await repo.getAccount(trx, input.accountId);
        if (!account || !account.is_active) {
          throw new AppError('ACCOUNT_NOT_FOUND', 400, 'Choose an active account.');
        }
        if (!canAdjustTo(account)) {
          throw new AppError(
            'ACCOUNT_NOT_ALLOWED',
            400,
            'Choose an income, expense or other account. Money between bank and cash is a money transfer.',
          );
        }
        const amount = new D(line.amount);
        const abs = amount.abs().toFixed(2);
        const bankSide = amount.gt(0) ? { debit: abs } : { credit: abs };
        const otherSide = amount.gt(0) ? { credit: abs } : { debit: abs };
        const memo = (input.memo ?? `Bank: ${line.description}`).slice(0, 500);
        const entry = await postEntry(
          trx,
          auth,
          /** @type {any} */ ({
            date: line.txn_date,
            memo,
            source: 'bank_adjustment',
            sourceId: line.id,
            lines: [
              { accountId: s.bank_account_id, ...bankSide, memo: line.description.slice(0, 500) },
              { accountId: account.id, ...otherSide, memo: memo },
            ],
          }),
          meta,
        );
        const journalLineId = await repo.getEntryLineOn(trx, entry.id, s.bank_account_id);
        const matchId = await repo.insertMatch(trx, {
          tenant_id: auth.tenantId,
          statement_id: id,
          statement_line_id: line.id,
          kind: 'adjustment',
          journal_entry_id: entry.id,
          created_by: auth.userId,
        });
        await repo.insertMatchLines(trx, [
          { tenant_id: auth.tenantId, match_id: matchId, journal_line_id: journalLineId },
        ]);
        await audit(
          trx,
          auth,
          'bank_statement.adjusted',
          id,
          {
            matchId,
            statementLineId: line.id,
            journalEntryId: entry.id,
            journalNumber: entry.number,
            accountId: account.id,
            amount: money(line.amount),
          },
          meta,
        );
        return detail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {RequestMeta} meta */
    close: (auth, id, meta) =>
      inTenant(auth, async (trx) => {
        const s = await openStatement(trx, auth, id);
        const totals = await repo.getTotals(trx, id, s.bank_account_id, s.period_end);
        const difference = new D(s.closing_balance)
          .minus(new D(s.opening_balance).plus(totals.matched_total))
          .toFixed(2);
        if (totals.unmatched_count > 0 || !new D(difference).isZero()) {
          throw new AppError(
            'DIFFERENCE_NOT_ZERO',
            409,
            totals.unmatched_count > 0
              ? `Match or adjust every bank line first (${totals.unmatched_count} left).`
              : `The statement does not balance: the difference is ${difference}.`,
            { difference, unmatchedCount: totals.unmatched_count },
          );
        }
        await repo.updateStatement(trx, id, {
          status: 'closed',
          book_balance: totals.book_balance,
          difference: '0.00',
          closed_at: trx.fn.now(),
          closed_by: auth.userId,
        });
        await audit(
          trx,
          auth,
          'bank_statement.closed',
          id,
          {
            openingBalance: money(s.opening_balance),
            closingBalance: money(s.closing_balance),
            bookBalance: totals.book_balance,
            difference: '0.00',
          },
          meta,
        );
        return detail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} accountId @param {{ from?: string, to?: string }} q */
    unreconciled: (auth, accountId, q) =>
      inTenant(auth, async (trx) => {
        const account = await repo.getAccount(trx, accountId);
        if (!account?.is_money_account || account.money_kind !== 'bank') {
          throw new AppError('NOT_FOUND', 404, 'This bank account was not found.');
        }
        return (await repo.getUnreconciled(trx, accountId, q)).map(publicBookLine);
      }),
  };
}
