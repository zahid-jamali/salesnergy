// @ts-check
// Accounting core (goal 19): chart of accounts, fiscal periods (lock/unlock), journals (list, get,
// manual post, reverse), ledger and trial balance. Contract: docs/planning/goal-19-plan.md.
// Finance is company-wide, so permissions are unscoped; the routes check them (and the finance package
// feature and requireWritable on writes) before calling here. Posting goes through posting.js.
import Decimal from 'decimal.js';
import { createHash } from 'node:crypto';
import { DEBIT_NATURE_TYPES } from '@salesnergy/shared';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { fiscalYearOfDate, postEntry, reverseEntry, todayInKarachi } from './posting.js';
import { lockMoneyAccount, moneyAccountBalance } from './money-lock.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createGlAccountSchema>} CreateAccountInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateGlAccountSchema>} UpdateAccountInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').glAccountListQuerySchema>} AccountListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createJournalSchema>} CreateJournalInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').reverseJournalSchema>} ReverseJournalInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').journalListQuerySchema>} JournalListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').ledgerQuerySchema>} LedgerQuery */

const BalanceDecimal = Decimal.clone({ precision: 40 });
const accountNotFound = () => new AppError('NOT_FOUND', 404, 'This account was not found.');
const conflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this account. Reload it and try again.',
  );

/** A date whose fiscal year is outside 2000-2100. */
export const outOfRange = () =>
  new AppError('DATE_OUT_OF_RANGE', 400, 'Choose a date in a financial year from 2000 to 2100.');

/** Friendly answers for constraints a concurrent request (or the database rules) hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003')
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  if (err?.code === '23505' && err.constraint === 'gl_accounts_tenant_code_key') {
    return new AppError('DUPLICATE_CODE', 409, 'Another account already uses this code.');
  }
  if (err?.code === '23514') {
    if (err.constraint?.startsWith('fiscal_periods_')) return outOfRange();
    if (err.constraint === 'journal_period_locked') {
      return new AppError('PERIOD_LOCKED', 409, 'This fiscal period is locked.');
    }
    if (err.constraint === 'journal_entries_balanced') {
      return new AppError('UNBALANCED', 400, 'Total debits must equal total credits.');
    }
    if (err.constraint === 'gl_accounts_money_check') {
      return new AppError('MONEY_ACCOUNT_TYPE', 409, 'Only asset accounts can be money accounts.');
    }
    if (err.constraint === 'gl_accounts_system_protected') {
      return new AppError(
        'SYSTEM_ACCOUNT',
        409,
        'System accounts keep their type and stay active.',
      );
    }
  }
  if (err?.code === '23505') {
    return new AppError(
      'CONFLICT',
      409,
      'Someone else made the same change. Reload and try again.',
    );
  }
  return err;
}

const moneyAccountType = () =>
  new AppError('MONEY_ACCOUNT_TYPE', 409, 'Only asset accounts can be money accounts.');

/**
 * Goal 20: only asset accounts are money accounts, and the system Cash, Bank and Petty Cash accounts
 * stay money accounts of their own kind.
 * @param {any} current @param {string} type @param {boolean} flag @param {string | null} kind
 */
function checkMoneyFlag(current, type, flag, kind) {
  if (flag && type !== 'asset') throw moneyAccountType();
  if (
    current.is_system &&
    ['cash', 'bank', 'petty_cash'].includes(current.system_key) &&
    (!flag || kind !== current.system_key)
  ) {
    throw new AppError(
      'SYSTEM_ACCOUNT',
      409,
      'This system account stays a money account of its kind.',
    );
  }
}

/**
 * A money account's flag or kind changes only while its balance is not negative and no pending cheque
 * or unposted receipt, payment or expense uses it (they were checked against its kind).
 * @param {import('knex').Knex.Transaction} trx @param {{ tenantId: string }} auth @param {any} current
 */
async function checkMoneyAccountFree(trx, auth, current) {
  await lockMoneyAccount(trx, auth.tenantId, current.id);
  const balance = await moneyAccountBalance(trx, current.id);
  const inUse = () =>
    new AppError(
      'MONEY_ACCOUNT_IN_USE',
      409,
      `${current.code} ${current.name} cannot change now: ${balance.startsWith('-') ? 'its balance is negative' : 'pending cheques or unposted receipts, payments or expenses use it'}.`,
    );
  if (balance.startsWith('-')) throw inUse();
  if (!current.is_money_account) return;
  const used = await trx
    .select(
      trx.raw(
        `exists (select 1 from receipts where money_account_id = ? and (status = 'draft' or cheque_status = 'pending'))
         or exists (select 1 from vendor_payments where money_account_id = ? and status = 'draft')
         or exists (select 1 from expenses where money_account_id = ? and status in ('draft', 'submitted', 'approved'))
         as used`,
        [current.id, current.id, current.id],
      ),
    )
    .first();
  if (used?.used) throw inUse();
}

/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);

/** @param {any} a */
const publicAccount = (a) => ({
  id: a.id,
  code: a.code,
  name: a.name,
  type: a.type,
  parentId: a.parent_id ?? null,
  parentCode: a.parent_code ?? null,
  parentName: a.parent_name ?? null,
  systemKey: a.system_key ?? null,
  isSystem: a.is_system,
  isActive: a.is_active,
  isMoneyAccount: a.is_money_account,
  moneyKind: a.money_kind ?? null,
  version: a.version,
  createdAt: a.created_at,
  updatedAt: a.updated_at,
});

/** @param {any} p */
const publicPeriod = (p) => ({
  id: p.id,
  fiscalYear: p.fiscal_year,
  periodNo: p.period_no,
  startDate: p.start_date,
  endDate: p.end_date,
  status: p.status,
  lockedBy: p.locked_by ?? null,
  lockedAt: p.locked_at ?? null,
  version: p.version,
});

/** @param {any} e */
const publicEntry = (e) => ({
  id: e.id,
  number: e.number,
  date: e.entry_date,
  periodId: e.period_id,
  memo: e.memo,
  source: e.source,
  sourceId: e.source_id ?? null,
  currency: trimText(e.currency),
  total: e.total,
  status: e.status,
  reversalOfId: e.reversal_of_id ?? null,
  reversedById: e.reversed_by_id ?? null,
  reversedAt: e.reversed_at ?? null,
  createdBy: e.created_by ?? null,
  createdByName: e.created_by_name ?? null,
  createdAt: e.created_at,
});

/** @param {any} l */
const publicLine = (l) => ({
  id: l.id,
  position: l.position,
  accountId: l.account_id,
  accountCode: l.account_code,
  accountName: l.account_name,
  debit: l.debit,
  credit: l.credit,
  currency: trimText(l.currency),
  memo: l.memo ?? null,
});

/**
 * Balance in the account's natural direction: debit - credit for assets and expenses, credit - debit
 * for the rest. @param {string} type @param {string} net debit - credit
 */
const natural = (type, net) =>
  (DEBIT_NATURE_TYPES.includes(type) ? new Decimal(net) : new Decimal(net).neg()).toFixed(2);

/** @param {{ db: import('knex').Knex }} deps */
export function createAccountingService({ db }) {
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

  /** @param {Trx} trx @param {string} id */
  async function loadAccount(trx, id) {
    const rows = await repo.listAccounts(trx, { includeInactive: true }).where('a.id', id);
    if (!rows[0]) throw accountNotFound();
    return publicAccount(rows[0]);
  }

  /**
   * A parent must exist, have the same type and not be the account itself or one of its children.
   * @param {Trx} trx @param {string | null} parentId @param {string} type @param {string} [selfId]
   */
  async function checkParent(trx, parentId, type, selfId) {
    if (!parentId) return;
    const parent = await repo.getAccount(trx, parentId);
    if (!parent) throw new AppError('PARENT_NOT_FOUND', 400, 'The parent account was not found.');
    if (parent.type !== type) {
      throw new AppError('PARENT_TYPE', 400, 'The parent account must be of the same type.');
    }
    let cursor = parentId;
    for (let depth = 0; cursor && depth < 50; depth += 1) {
      if (cursor === selfId) {
        throw new AppError('PARENT_LOOP', 400, 'An account cannot sit under itself.');
      }
      cursor = await repo.getParentId(trx, cursor);
    }
  }

  /** @param {Trx} trx @param {string} id @param {string} action @param {AuthContext} auth @param {RequestMeta} meta @param {Record<string, unknown>} values */
  const auditAccount = (trx, id, action, auth, meta, values) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType: 'gl_account',
      entityId: id,
      newValues: values,
      meta,
    });

  /**
   * The 12 periods of a year without writing anything: saved rows, and for months not saved yet
   * (no posting or lock so far) an open period with id null.
   * @param {Trx} trx @param {number} year
   */
  async function yearPeriods(trx, year) {
    const profile = await repo.getCompanyProfile(trx);
    const startMonth = profile?.fiscal_year_start_month ?? 7;
    const saved = new Map((await repo.listPeriods(trx, year)).map((r) => [r.period_no, r]));
    return Array.from({ length: 12 }, (_, i) => {
      const row = saved.get(i + 1);
      if (row) return row;
      const index = startMonth - 1 + i;
      const y = year + Math.floor(index / 12);
      const m = (index % 12) + 1;
      const mm = String(m).padStart(2, '0');
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return {
        id: null,
        fiscal_year: year,
        period_no: i + 1,
        start_date: `${y}-${mm}-01`,
        end_date: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
        status: 'open',
        version: 0,
      };
    });
  }

  /**
   * Locks or unlocks a period chosen by id, or by year and number (its year's periods are made first).
   * @param {AuthContext} auth @param {string | { year: number, periodNo: number }} ref
   * @param {'open' | 'locked'} to @param {RequestMeta} meta
   */
  const setPeriodStatus = (auth, ref, to, meta) =>
    inTenant(auth, async (trx) => {
      let id = ref;
      if (typeof ref !== 'string') {
        const profile = await repo.getCompanyProfile(trx);
        await repo.ensureYearPeriods(
          trx,
          auth.tenantId,
          ref.year,
          profile?.fiscal_year_start_month ?? 7,
        );
        const row = (await repo.listPeriods(trx, ref.year)).find(
          (r) => r.period_no === ref.periodNo,
        );
        id = row?.id;
      }
      const period = id ? await repo.lockPeriodRow(trx, /** @type {string} */ (id)) : null;
      if (!period) throw new AppError('NOT_FOUND', 404, 'This fiscal period was not found.');
      id = period.id;
      if (period.status === to) {
        throw new AppError(
          'INVALID_STATUS',
          409,
          to === 'locked' ? 'This period is already locked.' : 'This period is already open.',
        );
      }
      await repo.updatePeriod(
        trx,
        id,
        to === 'locked'
          ? { status: 'locked', locked_by: auth.userId, locked_at: trx.fn.now() }
          : { status: 'open', locked_by: null, locked_at: null },
      );
      await recordAudit(trx, auth.tenantId, {
        action: to === 'locked' ? 'fiscal_period.locked' : 'fiscal_period.unlocked',
        actorUserId: auth.userId,
        entityType: 'fiscal_period',
        entityId: id,
        oldValues: { status: period.status },
        newValues: { status: to, fiscalYear: period.fiscal_year, periodNo: period.period_no },
        meta,
      });
      const rows = await repo.listPeriods(trx, period.fiscal_year);
      return publicPeriod(rows.find((r) => r.id === id));
    });

  /** @param {Trx} trx @param {string} id */
  async function loadEntry(trx, id) {
    const e = await repo.getEntry(trx, id);
    if (!e) throw new AppError('NOT_FOUND', 404, 'This journal was not found.');
    const lines = await repo.getEntryLines(trx, id);
    return { ...publicEntry(e), lines: lines.map(publicLine) };
  }

  return {
    // ---- Accounts ----
    /** @param {AuthContext} auth @param {AccountListQuery} q */
    listAccounts: (auth, q) =>
      inTenant(auth, async (trx) => ({
        data: (await repo.listAccounts(trx, q)).map(publicAccount),
      })),

    /** @param {AuthContext} auth @param {CreateAccountInput} input @param {RequestMeta} meta */
    createAccount: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        await checkParent(trx, input.parentId, input.type);
        const id = await repo.insertAccount(trx, {
          tenant_id: auth.tenantId,
          code: input.code,
          name: input.name,
          type: input.type,
          parent_id: input.parentId,
          created_by: auth.userId,
        });
        await auditAccount(trx, id, 'gl_account.created', auth, meta, {
          code: input.code,
          name: input.name,
          type: input.type,
        });
        return loadAccount(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {UpdateAccountInput} input @param {RequestMeta} meta */
    updateAccount: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const current = await repo.getAccount(trx, id, { lock: 'update' });
        if (!current) throw accountNotFound();
        if (current.version !== input.version) throw conflict();
        const type = input.type ?? current.type;
        if (current.is_system && (type !== current.type || input.isActive === false)) {
          throw new AppError(
            'SYSTEM_ACCOUNT',
            409,
            'System accounts keep their type and stay active.',
          );
        }
        if (type !== current.type && (await repo.accountHasLines(trx, id))) {
          throw new AppError(
            'ACCOUNT_IN_USE',
            409,
            'This account has postings, so its type cannot change.',
          );
        }
        const parentId = input.parentId === undefined ? current.parent_id : input.parentId;
        if (input.parentId !== undefined || type !== current.type) {
          await checkParent(trx, parentId, type, id);
        }
        /** @type {Record<string, unknown>} */
        const patch = {};
        if (input.code !== undefined) patch.code = input.code;
        if (input.name !== undefined) patch.name = input.name;
        if (input.type !== undefined) patch.type = input.type;
        if (input.parentId !== undefined) patch.parent_id = input.parentId;
        if (input.isActive !== undefined) patch.is_active = input.isActive;
        if (input.isMoneyAccount !== undefined) {
          checkMoneyFlag(current, type, input.isMoneyAccount, input.moneyKind ?? null);
          const kind = input.isMoneyAccount ? (input.moneyKind ?? null) : null;
          if (
            input.isMoneyAccount !== current.is_money_account ||
            kind !== (current.money_kind ?? null)
          ) {
            await checkMoneyAccountFree(trx, auth, current);
          }
          patch.is_money_account = input.isMoneyAccount;
          patch.money_kind = input.isMoneyAccount ? input.moneyKind : null;
        } else if (current.is_money_account && type !== 'asset') {
          throw moneyAccountType();
        }
        const n = await repo.updateAccount(trx, id, input.version, patch);
        if (n !== 1) throw conflict();
        const changes = Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'version'));
        await auditAccount(trx, id, 'gl_account.updated', auth, meta, {
          code: input.code ?? current.code,
          ...changes,
        });
        return loadAccount(trx, id);
      }),

    // ---- Fiscal periods ----
    /** @param {AuthContext} auth @param {{ year?: number }} q */
    listPeriods: (auth, q) =>
      inTenant(auth, async (trx) => {
        const profile = await repo.getCompanyProfile(trx);
        const year =
          q.year ?? fiscalYearOfDate(todayInKarachi(), profile?.fiscal_year_start_month ?? 7);
        return { data: (await yearPeriods(trx, year)).map(publicPeriod) };
      }),

    /** @param {AuthContext} auth @param {string | { year: number, periodNo: number }} ref @param {RequestMeta} meta */
    lockPeriod: (auth, ref, meta) => setPeriodStatus(auth, ref, 'locked', meta),

    /** @param {AuthContext} auth @param {string | { year: number, periodNo: number }} ref @param {RequestMeta} meta */
    unlockPeriod: (auth, ref, meta) => setPeriodStatus(auth, ref, 'open', meta),

    // ---- Journals ----
    /** @param {AuthContext} auth @param {JournalListQuery} q */
    listJournals: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listEntries(trx, q);
        return {
          data: rows.map(publicEntry),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    getJournal: (auth, id) => inTenant(auth, (trx) => loadEntry(trx, id)),

    /** @param {AuthContext} auth @param {CreateJournalInput} input @param {RequestMeta} meta @param {string} [requestKey] */
    postManualJournal: (auth, input, meta, requestKey) =>
      inTenant(auth, async (trx) => {
        const key = requestKey
          ? { tenant_id: auth.tenantId, created_by: auth.userId, request_key: requestKey }
          : null;
        const hash = key ? createHash('sha256').update(JSON.stringify(input)).digest('hex') : null;
        if (key) {
          await repo.lockSource(trx, `manual-journal:${JSON.stringify(key)}`);
          const previous = await repo.findJournalRequest(trx, key);
          if (previous) {
            if (previous.request_hash !== hash) {
              throw new AppError(
                'IDEMPOTENCY_CONFLICT',
                409,
                'This request key belongs to a different journal.',
              );
            }
            return loadEntry(trx, previous.journal_id);
          }
        }
        const { id } = await postEntry(
          trx,
          auth,
          { date: input.date, memo: input.memo, source: 'manual', lines: input.lines },
          meta,
        );
        if (key)
          await repo.storeJournalRequest(trx, { ...key, request_hash: hash, journal_id: id });
        return loadEntry(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {ReverseJournalInput} input @param {RequestMeta} meta */
    reverseJournal: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const reversal = await reverseEntry(
          trx,
          auth,
          id,
          { date: input.date, memo: input.memo },
          meta,
        );
        return loadEntry(trx, reversal.id);
      }),

    // ---- Ledger and trial balance ----
    /** @param {AuthContext} auth @param {LedgerQuery} q */
    ledger: (auth, q) =>
      inTenant(auth, async (trx) => {
        const account = await repo.getAccount(trx, q.accountId);
        if (!account) throw accountNotFound();
        const opening = await repo.netBefore(trx, q.accountId, q.from);
        const { rows, total, debit, credit } = await repo.ledgerLines(trx, q, opening);
        const closing = new BalanceDecimal(opening).plus(debit).minus(credit).toFixed(2);
        return {
          data: {
            account: publicAccount(account),
            from: q.from ?? null,
            to: q.to ?? null,
            openingBalance: natural(account.type, opening),
            totalDebit: debit,
            totalCredit: credit,
            closingBalance: natural(account.type, closing),
            lines: rows.map((r) => ({
              id: r.id,
              entryId: r.entry_id,
              number: r.number,
              date: r.entry_date,
              source: r.source,
              status: r.status,
              memo: r.memo,
              debit: r.debit,
              credit: r.credit,
              balance: natural(account.type, r.running),
            })),
          },
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {{ asOf?: string }} q */
    trialBalance: (auth, q) =>
      inTenant(auth, async (trx) => {
        const asOf = q.asOf ?? todayInKarachi();
        const rows = await repo.trialBalanceRows(trx, asOf);
        let totalDebit = new BalanceDecimal(0);
        let totalCredit = new BalanceDecimal(0);
        const accounts = rows.map((r) => {
          const net = new BalanceDecimal(r.net);
          const debit = net.gt(0) ? net : new BalanceDecimal(0);
          const credit = net.lt(0) ? net.neg() : new BalanceDecimal(0);
          totalDebit = totalDebit.plus(debit);
          totalCredit = totalCredit.plus(credit);
          return {
            accountId: r.id,
            code: r.code,
            name: r.name,
            type: r.type,
            debit: debit.toFixed(2),
            credit: credit.toFixed(2),
          };
        });
        return {
          data: {
            asOf,
            accounts,
            totalDebit: totalDebit.toFixed(2),
            totalCredit: totalCredit.toFixed(2),
            balanced: totalDebit.eq(totalCredit),
          },
        };
      }),
  };
}
