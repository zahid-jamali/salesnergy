// @ts-check
// SQL for the accounting core (goal 19). Always called inside withTenant, so RLS keeps every query inside
// one company. Money is read as numeric::text and dates as YYYY-MM-DD text, never as JavaScript numbers.
// Running balances and trial balance sums are calculated in SQL numeric.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

const ACCOUNT_COLUMNS = [
  'a.id',
  'a.code',
  'a.name',
  'a.type',
  'a.parent_id',
  'a.system_key',
  'a.is_system',
  'a.is_active',
  'a.is_money_account',
  'a.money_kind',
  'a.version',
  'a.created_at',
  'a.updated_at',
];

// ---- Company -----------------------------------------------------------------------------------

/**
 * @param {Trx} trx @param {{ share?: boolean }} [opts] share-lock the row while posting, so the base
 * currency and financial year cannot change underneath (settings refuse changes once anything is posted)
 */
export function getCompanyProfile(trx, opts = {}) {
  const qb = trx('company_profiles');
  if (opts.share) qb.forShare();
  return qb.first('base_currency', 'fiscal_year_start_month').then((r) => r ?? null);
}

// ---- Accounts ----------------------------------------------------------------------------------

/** @param {Trx} trx @param {{ search?: string, type?: string, includeInactive?: boolean }} q */
export function listAccounts(trx, q) {
  const qb = trx('gl_accounts as a')
    .leftJoin('gl_accounts as p', 'p.id', 'a.parent_id')
    .select(...ACCOUNT_COLUMNS, 'p.code as parent_code', 'p.name as parent_name')
    .orderBy('a.code');
  if (!q.includeInactive) qb.where('a.is_active', true);
  if (q.type) qb.where('a.type', q.type);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => w.whereILike('a.code', pattern).orWhereILike('a.name', pattern));
  }
  return qb;
}

/** @param {Trx} trx @param {string} id @param {{ lock?: 'update' | 'share' }} [opts] */
export function getAccount(trx, id, opts = {}) {
  const qb = trx('gl_accounts as a')
    .where('a.id', id)
    .first(...ACCOUNT_COLUMNS);
  if (opts.lock === 'update') qb.forUpdate();
  if (opts.lock === 'share') qb.forShare();
  return qb.then((r) => r ?? null);
}

/** Accounts by id, locked for share so they cannot be deactivated while a posting runs. @param {Trx} trx @param {string[]} ids */
export const getAccountsForPosting = (trx, ids) =>
  trx('gl_accounts')
    .whereIn('id', ids)
    .forShare()
    .select('id', 'code', 'name', 'is_active', 'system_key');

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertAccount = async (trx, row) => {
  const [r] = await trx('gl_accounts').insert(row).returning('id');
  return /** @type {string} */ (r.id);
};

/** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
export const updateAccount = (trx, id, version, patch) =>
  trx('gl_accounts')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** @param {Trx} trx @param {string} accountId */
export const accountHasLines = async (trx, accountId) =>
  Boolean(await trx('journal_lines').where({ account_id: accountId }).first('id'));

/** Parent id of an account (for the loop check). @param {Trx} trx @param {string} id */
export const getParentId = async (trx, id) =>
  (await trx('gl_accounts').where({ id }).first('parent_id'))?.parent_id ?? null;

// ---- Fiscal periods ----------------------------------------------------------------------------

/**
 * Creates the 12 monthly periods of a fiscal year if missing (safe to repeat and to run concurrently).
 * @param {Trx} trx @param {string} tenantId @param {number} year @param {number} startMonth
 */
export const ensureYearPeriods = (trx, tenantId, year, startMonth) =>
  trx.raw(
    `insert into fiscal_periods (tenant_id, fiscal_year, period_no, start_date, end_date)
     select ?::uuid, ?::int, g,
            (make_date(?::int, ?::int, 1) + (g - 1) * interval '1 month')::date,
            (make_date(?::int, ?::int, 1) + g * interval '1 month' - interval '1 day')::date
     from generate_series(1, 12) as g
     on conflict do nothing`,
    [tenantId, year, year, startMonth, year, startMonth],
  );

/** @param {Trx} trx @param {number} year */
export const listPeriods = (trx, year) =>
  trx('fiscal_periods')
    .where({ fiscal_year: year })
    .orderBy('period_no')
    .select(
      'id',
      'fiscal_year',
      'period_no',
      trx.raw("to_char(start_date, 'YYYY-MM-DD') as start_date"),
      trx.raw("to_char(end_date, 'YYYY-MM-DD') as end_date"),
      'status',
      'locked_by',
      'locked_at',
      'version',
    );

/** @param {Trx} trx @param {string} id */
export const lockPeriodRow = (trx, id) =>
  trx('fiscal_periods')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'fiscal_year',
      'period_no',
      trx.raw("to_char(start_date, 'YYYY-MM-DD') as start_date"),
      trx.raw("to_char(end_date, 'YYYY-MM-DD') as end_date"),
      'status',
      'locked_by',
      'locked_at',
      'version',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} patch */
export const updatePeriod = (trx, id, patch) =>
  trx('fiscal_periods')
    .where({ id })
    .update({ ...patch, version: trx.raw('version + 1'), updated_at: trx.fn.now() });

/** The period a date falls in, locked for share so it cannot be locked while a posting runs. @param {Trx} trx @param {string} date */
export const periodForDate = (trx, date) =>
  trx('fiscal_periods')
    .where('start_date', '<=', date)
    .andWhere('end_date', '>=', date)
    .forShare()
    .first('id', 'status', 'fiscal_year', 'period_no')
    .then((r) => r ?? null);

// ---- Journals ----------------------------------------------------------------------------------

/** @param {Trx} trx @returns {Promise<string>} */
export const nextJournalNumber = async (trx) =>
  (await trx.raw(`select next_document_number('journal') as n`)).rows[0].n;

/** Waits until no other transaction posts this source document, until this transaction ends. @param {Trx} trx @param {string} key */
export const lockSource = (trx, key) => trx.raw('select pg_advisory_xact_lock(hashtext(?))', [key]);

/** @param {Trx} trx @param {string} source @param {string} sourceId */
export const findBySource = (trx, source, sourceId) =>
  trx('journal_entries')
    .where({ source, source_id: sourceId })
    .first('id')
    .then((r) => r?.id ?? null);

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertEntry = async (trx, row) => {
  const [r] = await trx('journal_entries').insert(row).returning('id');
  return /** @type {string} */ (r.id);
};

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertLines = (trx, rows) => trx('journal_lines').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockEntry = (trx, id) =>
  trx('journal_entries')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'source',
      trx.raw("to_char(entry_date, 'YYYY-MM-DD') as entry_date"),
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {string} reversedById */
export const markReversed = (trx, id, reversedById) =>
  trx('journal_entries')
    .where({ id, status: 'posted' })
    .update({ status: 'reversed', reversed_by_id: reversedById, reversed_at: trx.fn.now() });

/** @param {Trx} trx */
const entrySelect = (trx) =>
  trx('journal_entries as e')
    .leftJoin('users as u', 'u.id', 'e.created_by')
    .select(
      'e.id',
      'e.number',
      trx.raw("to_char(e.entry_date, 'YYYY-MM-DD') as entry_date"),
      'e.period_id',
      'e.memo',
      'e.source',
      'e.source_id',
      'e.currency',
      trx.raw('e.total::text as total'),
      'e.status',
      'e.reversal_of_id',
      'e.reversed_by_id',
      'e.reversed_at',
      'e.created_by',
      'u.full_name as created_by_name',
      'e.created_at',
    );

/** @param {Trx} trx @param {string} id */
export const getEntry = (trx, id) =>
  entrySelect(trx)
    .where('e.id', id)
    .first()
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} entryId */
export const getEntryLines = (trx, entryId) =>
  trx('journal_lines as l')
    .join('gl_accounts as a', 'a.id', 'l.account_id')
    .where('l.journal_entry_id', entryId)
    .orderBy('l.position')
    .select(
      'l.id',
      'l.position',
      'l.account_id',
      'a.code as account_code',
      'a.name as account_name',
      trx.raw('l.debit::text as debit'),
      trx.raw('l.credit::text as credit'),
      'l.currency',
      'l.memo',
    );

/**
 * @param {Trx} trx
 * @param {{ search?: string, source: string, from?: string, to?: string, page: number, pageSize: number }} q
 */
export async function listEntries(trx, q) {
  const qb = entrySelect(trx);
  if (q.source !== 'all') qb.where('e.source', q.source);
  if (q.from) qb.where('e.entry_date', '>=', q.from);
  if (q.to) qb.where('e.entry_date', '<=', q.to);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => w.whereILike('e.number', pattern).orWhereILike('e.memo', pattern));
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .orderBy('e.entry_date', 'desc')
    .orderBy('e.number', 'desc')
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

// ---- Ledger and trial balance ------------------------------------------------------------------

/** Sum of debit - credit for an account before a date (null = nothing before). @param {Trx} trx @param {string} accountId @param {string | undefined} before */
export async function netBefore(trx, accountId, before) {
  if (!before) return '0.00';
  const r = await trx('journal_lines as l')
    .join('journal_entries as e', 'e.id', 'l.journal_entry_id')
    .where('l.account_id', accountId)
    .andWhere('e.entry_date', '<', before)
    .first(trx.raw('coalesce(sum(l.debit - l.credit), 0)::numeric(38,2)::text as net'));
  return /** @type {string} */ (r.net);
}

/**
 * Ledger lines of one account in date order with a running (debit - credit) balance that starts from
 * `opening`, all in SQL numeric. Paged after the running sum, so later pages carry on correctly.
 * @param {Trx} trx
 * @param {{ accountId: string, from?: string, to?: string, page: number, pageSize: number }} q
 * @param {string} opening
 */
export async function ledgerLines(trx, q, opening) {
  const params = [opening, q.accountId];
  let where = '';
  if (q.from) {
    where += ' and e.entry_date >= ?';
    params.push(q.from);
  }
  if (q.to) {
    where += ' and e.entry_date <= ?';
    params.push(q.to);
  }
  const base = `
    select l.id, e.id as entry_id, e.number, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date,
           e.source, e.status, coalesce(l.memo, e.memo) as memo,
           l.debit, l.credit,
           ?::numeric + sum(l.debit - l.credit) over (
             order by e.entry_date, e.created_at, e.number, l.position
             rows between unbounded preceding and current row
           ) as running,
           row_number() over (order by e.entry_date, e.created_at, e.number, l.position) as rn
    from journal_lines l
    join journal_entries e on e.id = l.journal_entry_id
    where l.account_id = ?${where}`;
  const { rows } = await trx.raw(
    `select id, entry_id, number, entry_date, source, status, memo,
            debit::text as debit, credit::text as credit,
            running::numeric(38,2)::text as running
     from (${base}) x
     order by rn
     limit ? offset ?`,
    [...params, q.pageSize, (q.page - 1) * q.pageSize],
  );
  const { rows: tot } = await trx.raw(
    `select count(*)::int as n,
            coalesce(sum(l.debit), 0)::numeric(38,2)::text as debit,
            coalesce(sum(l.credit), 0)::numeric(38,2)::text as credit
     from journal_lines l
     join journal_entries e on e.id = l.journal_entry_id
     where l.account_id = ?${where}`,
    params.slice(1),
  );
  return { rows, total: tot[0].n, debit: tot[0].debit, credit: tot[0].credit };
}

export const findJournalRequest = (trx, key) =>
  trx('journal_request_keys').where(key).first('journal_id', 'request_hash');

export const storeJournalRequest = (trx, entry) => trx('journal_request_keys').insert(entry);

/** Per account debit and credit totals up to and including a date (accounts with activity). @param {Trx} trx @param {string} asOf */
export const trialBalanceRows = (trx, asOf) =>
  trx
    .raw(
      `select a.id, a.code, a.name, a.type,
              sum(l.debit)::numeric(38,2)::text as debit,
              sum(l.credit)::numeric(38,2)::text as credit,
              sum(l.debit - l.credit)::numeric(38,2)::text as net
       from journal_lines l
       join journal_entries e on e.id = l.journal_entry_id
       join gl_accounts a on a.id = l.account_id
       where e.entry_date <= ?
       group by a.id, a.code, a.name, a.type
       order by a.code`,
      [asOf],
    )
    .then((r) => r.rows);
