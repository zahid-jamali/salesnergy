// @ts-check
// Money accounts (goal 20, decision 1): GL asset accounts flagged as cash, bank or petty cash. One rule
// for all money going out (transfers, voided receipts, and in part 2 vendor payments and expenses):
// take the account's money lock first, then read its balance, then post, all in the same transaction.
// Cash and petty cash never go below zero (decision 7); a bank account may (overdraft).
import Decimal from 'decimal.js';
import { AppError } from '../../lib/errors.js';

const BalanceDecimal = Decimal.clone({ precision: 40 });

/** Kinds that can never go below zero. */
export const NO_OVERDRAFT_KINDS = Object.freeze(['cash', 'petty_cash']);

/**
 * @typedef {{ id: string, code: string, name: string, money_kind: 'cash' | 'bank' | 'petty_cash',
 *   is_active: boolean }} MoneyAccount
 */

/**
 * Waits until no other transaction moves money out of this account, until this transaction ends.
 * @param {import('knex').Knex.Transaction} trx @param {string} tenantId @param {string} accountId
 */
export async function lockMoneyAccount(trx, tenantId, accountId) {
  await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`money:${tenantId}:${accountId}`]);
}

/**
 * Ledger balance (debits - credits, base currency) as exact text. Call after lockMoneyAccount when the
 * answer decides a posting.
 * @param {import('knex').Knex.Transaction} trx @param {string} accountId
 */
export async function moneyAccountBalance(trx, accountId) {
  const row = await trx('journal_lines')
    .where({ account_id: accountId })
    .first(trx.raw('coalesce(sum(debit - credit), 0)::numeric(38,2)::text as balance'));
  return /** @type {string} */ (row?.balance ?? '0.00');
}

/**
 * The active money account with this id, or a 400 (it is chosen on a form).
 * @param {import('knex').Knex.Transaction} trx @param {string} accountId
 * @param {{ kinds?: readonly string[] }} [opts] the kinds allowed here (for example bank for cheques)
 * @returns {Promise<MoneyAccount>}
 */
export async function getMoneyAccount(trx, accountId, opts = {}) {
  const acc = await trx('gl_accounts')
    .where({ id: accountId, is_money_account: true })
    .forShare()
    .first('id', 'code', 'name', 'money_kind', 'is_active');
  if (!acc || !acc.is_active) {
    throw new AppError('MONEY_ACCOUNT_NOT_FOUND', 400, 'Choose an active cash or bank account.');
  }
  if (opts.kinds && !opts.kinds.includes(acc.money_kind)) {
    throw new AppError(
      'MONEY_ACCOUNT_KIND',
      400,
      `Choose a ${opts.kinds.map((k) => k.replace('_', ' ')).join(' or ')} account for this.`,
    );
  }
  return acc;
}

/**
 * The lowest balance the account has on `date` or any later day (entries after `date` included), as
 * exact text: taking money out on `date` lowers every one of them. Call after lockMoneyAccount.
 * @param {import('knex').Knex.Transaction} trx @param {string} accountId @param {string} date
 */
export async function lowestBalanceFrom(trx, accountId, date) {
  const { rows } = await trx.raw(
    `with days as (
       select e.entry_date, sum(l.debit - l.credit) as delta
       from journal_lines l join journal_entries e on e.id = l.journal_entry_id
       where l.account_id = ? group by e.entry_date
     ), running as (
       select entry_date, sum(delta) over (order by entry_date) as balance from days
     )
     select coalesce((select sum(delta) from days where entry_date <= ?), 0)::numeric(38,2)::text as up_to,
       (select min(balance) from running where entry_date > ?)::numeric(38,2)::text as min_after`,
    [accountId, date, date],
  );
  const { up_to: upTo, min_after: minAfter } = rows[0];
  return minAfter === null ? upTo : BalanceDecimal.min(upTo, minAfter).toFixed(2);
}

/**
 * Locks the account and refuses taking `amount` out of a cash or petty cash account below zero: now,
 * and (with `date`) on that day or any later day, so backdated spending cannot hide a negative balance.
 * Call before posting the credit to the account, in the same transaction.
 * @param {import('knex').Knex.Transaction} trx @param {string} tenantId
 * @param {Pick<MoneyAccount, 'id' | 'code' | 'name' | 'money_kind'>} account
 * @param {string} amount positive, base currency
 * @param {string} [date] the posting date (YYYY-MM-DD)
 * @returns {Promise<{ before: string, after: string }>}
 */
export async function checkMoneyOut(trx, tenantId, account, amount, date) {
  await lockMoneyAccount(trx, tenantId, account.id);
  const before = await moneyAccountBalance(trx, account.id);
  const after = new BalanceDecimal(before).minus(amount);
  if (!NO_OVERDRAFT_KINDS.includes(account.money_kind)) return { before, after: after.toFixed(2) };
  const available = date
    ? BalanceDecimal.min(before, await lowestBalanceFrom(trx, account.id, date))
    : new BalanceDecimal(before);
  if (available.minus(amount).isNegative()) {
    const shown = available.toFixed(2);
    throw new AppError(
      'NOT_ENOUGH_MONEY',
      409,
      `Not enough money in ${account.code} ${account.name}: ${shown} available${date ? ` on ${date}` : ''}.`,
      { accountId: account.id, balance: shown },
    );
  }
  return { before, after: after.toFixed(2) };
}

/**
 * For every cash or petty cash money account a journal takes money out of (net credit), in account-id
 * order: checkMoneyOut at the entry date. Used by the posting engine for every journal.
 * @param {import('knex').Knex.Transaction} trx @param {string} tenantId
 * @param {Array<{ accountId: string, debit?: string | null, credit?: string | null }>} lines
 * @param {string} date
 */
export async function checkJournalMoneyOut(trx, tenantId, lines, date) {
  /** @type {Map<string, Decimal>} */
  const net = new Map();
  for (const l of lines) {
    net.set(
      l.accountId,
      (net.get(l.accountId) ?? new Decimal(0)).plus(l.credit || 0).minus(l.debit || 0),
    );
  }
  const out = [...net.entries()].filter(([, v]) => v.gt(0)).map(([id]) => id);
  if (!out.length) return;
  const accounts = await trx('gl_accounts')
    .whereIn('id', out)
    .whereIn('money_kind', NO_OVERDRAFT_KINDS)
    .where({ is_money_account: true })
    .orderBy('id')
    .select('id', 'code', 'name', 'money_kind');
  for (const a of accounts) {
    await checkMoneyOut(trx, tenantId, a, /** @type {Decimal} */ (net.get(a.id)).toFixed(2), date);
  }
}
