// @ts-check
// Bank reconciliation data access. Every function runs inside the caller's withTenant transaction, so
// Row Level Security limits every query to the signed-in company.
/** @typedef {import('knex').Knex.Transaction} Trx */

/**
 * Journal lines on a bank account that can still be matched: the entry is posted (not reversed), the
 * line is not matched yet, and it is not the reversal of an entry that was never matched (the two
 * cancel out). Use with the alias `l` for journal_lines and `e` for journal_entries.
 */
const MATCHABLE = `
  e.status = 'posted'
  and not exists (select 1 from bank_match_lines bm where bm.journal_line_id = l.id)
  and not (e.source = 'reversal' and not exists (
    select 1 from journal_lines ol join bank_match_lines om on om.journal_line_id = ol.id
    where ol.journal_entry_id = e.reversal_of_id and ol.account_id = l.account_id))`;

/** @param {Trx} trx @param {{ bankAccountId?: string, status: string }} q */
export const listStatements = (trx, q) =>
  trx('bank_statements as s')
    .join('gl_accounts as a', 'a.id', 's.bank_account_id')
    .modify((qb) => {
      if (q.bankAccountId) qb.where('s.bank_account_id', q.bankAccountId);
      if (q.status !== 'all') qb.where('s.status', q.status);
    })
    .select(
      's.*',
      'a.code as account_code',
      'a.name as account_name',
      trx.raw(
        '(select count(*)::int from bank_statement_lines x where x.statement_id = s.id) as line_count',
      ),
      trx.raw(
        '(select count(*)::int from bank_matches m where m.statement_id = s.id) as matched_count',
      ),
    )
    .orderBy([
      { column: 's.period_end', order: 'desc' },
      { column: 's.created_at', order: 'desc' },
    ])
    .limit(500);

/** @param {Trx} trx @param {string} id @param {{ lock?: boolean }} [opts] */
export const getStatement = (trx, id, opts = {}) =>
  trx('bank_statements as s')
    .join('gl_accounts as a', 'a.id', 's.bank_account_id')
    .where('s.id', id)
    .modify((qb) => {
      if (opts.lock) qb.forUpdate('s');
    })
    .first('s.*', 'a.code as account_code', 'a.name as account_name')
    .then((r) => r ?? null);

/** Closing balance of the latest statement before this period. @param {Trx} trx @param {string} accountId @param {string} periodStart */
export const lastClosingBalance = (trx, accountId, periodStart) =>
  trx('bank_statements')
    .where({ bank_account_id: accountId, status: 'closed' })
    .where('period_end', '<', periodStart)
    .orderBy([
      { column: 'period_end', order: 'desc' },
      { column: 'closed_at', order: 'desc' },
    ])
    .first(trx.raw('closing_balance::text as balance'))
    .then((r) => r?.balance ?? null);

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertStatement = (trx, row) =>
  trx('bank_statements')
    .insert(row)
    .returning('id')
    .then(([r]) => /** @type {string} */ (r.id));

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export async function insertLines(trx, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    await trx('bank_statement_lines').insert(rows.slice(i, i + 500));
  }
}

/** @param {Trx} trx @param {string} statementId */
export const nextLineNo = (trx, statementId) =>
  trx('bank_statement_lines')
    .where({ statement_id: statementId })
    .first(trx.raw('coalesce(max(line_no), 0) + 1 as n'))
    .then((r) => Number(r.n));

/** @param {Trx} trx @param {string} statementId */
export const getLines = (trx, statementId) =>
  trx('bank_statement_lines as x')
    .leftJoin('bank_matches as m', 'm.statement_line_id', 'x.id')
    .where('x.statement_id', statementId)
    .select(
      'x.id',
      'x.line_no',
      trx.raw("to_char(x.txn_date, 'YYYY-MM-DD') as txn_date"),
      'x.description',
      'x.reference',
      trx.raw('x.amount::text as amount'),
      'm.id as match_id',
      'm.kind as match_kind',
      'm.journal_entry_id as match_journal_entry_id',
    )
    .orderBy('x.line_no');

/** @param {Trx} trx @param {string} statementId @param {string} lineId */
export const getLine = (trx, statementId, lineId) =>
  trx('bank_statement_lines as x')
    .leftJoin('bank_matches as m', 'm.statement_line_id', 'x.id')
    .where({ 'x.statement_id': statementId, 'x.id': lineId })
    .first(
      'x.id',
      'x.line_no',
      trx.raw("to_char(x.txn_date, 'YYYY-MM-DD') as txn_date"),
      'x.description',
      trx.raw('x.amount::text as amount'),
      'm.id as match_id',
    )
    .then((r) => r ?? null);

/** Journal lines of the statement's matches. @param {Trx} trx @param {string} statementId */
export const getMatchedJournalLines = (trx, statementId) =>
  trx('bank_match_lines as ml')
    .join('bank_matches as m', 'm.id', 'ml.match_id')
    .join('journal_lines as l', 'l.id', 'ml.journal_line_id')
    .join('journal_entries as e', 'e.id', 'l.journal_entry_id')
    .where('m.statement_id', statementId)
    .select(
      'ml.match_id',
      'l.id',
      'l.journal_entry_id',
      'e.number',
      'e.source',
      trx.raw("to_char(e.entry_date, 'YYYY-MM-DD') as entry_date"),
      trx.raw('coalesce(l.memo, e.memo) as memo'),
      trx.raw('(l.debit - l.credit)::text as amount'),
    )
    .orderBy(['e.entry_date', 'e.number']);

/**
 * Up to 3 matchable book lines per unmatched statement line with the same amount within ±3 days,
 * closest date first.
 * @param {Trx} trx @param {string} statementId @param {string} accountId
 */
export const getSuggestions = (trx, statementId, accountId) =>
  trx
    .raw(
      `select x.id as statement_line_id, c.*
       from bank_statement_lines x join bank_statements s on s.id = x.statement_id
       cross join lateral (
         select l.id, l.journal_entry_id, e.number, e.source,
                to_char(e.entry_date, 'YYYY-MM-DD') as entry_date,
                coalesce(l.memo, e.memo) as memo, (l.debit - l.credit)::text as amount
         from journal_lines l join journal_entries e on e.id = l.journal_entry_id
         where l.account_id = ? and (l.debit - l.credit) = x.amount
           and e.entry_date between x.txn_date - 3 and least(x.txn_date + 3, s.period_end)
           and ${MATCHABLE}
         order by abs(e.entry_date - x.txn_date), e.number
         limit 3
       ) c
       where x.statement_id = ?
         and not exists (select 1 from bank_matches m where m.statement_line_id = x.id)`,
      [accountId, statementId],
    )
    .then((r) => r.rows);

/**
 * Totals of a statement: lines, matched lines, unmatched count, and the book balance at period end.
 * @param {Trx} trx @param {string} statementId @param {string} accountId @param {string} periodEnd
 */
export const getTotals = (trx, statementId, accountId, periodEnd) =>
  trx
    .raw(
      `select
         (select coalesce(sum(x.amount), 0)::numeric(38,2)::text from bank_statement_lines x
           where x.statement_id = ?) as lines_total,
         (select coalesce(sum(x.amount), 0)::numeric(38,2)::text from bank_statement_lines x
           where x.statement_id = ? and exists (select 1 from bank_matches m where m.statement_line_id = x.id))
           as matched_total,
         (select count(*)::int from bank_statement_lines x
           where x.statement_id = ? and not exists (select 1 from bank_matches m where m.statement_line_id = x.id))
           as unmatched_count,
         (select coalesce(sum(l.debit - l.credit), 0)::numeric(38,2)::text
           from journal_lines l join journal_entries e on e.id = l.journal_entry_id
           where l.account_id = ? and e.entry_date <= ?) as book_balance`,
      [statementId, statementId, statementId, accountId, periodEnd],
    )
    .then((r) => r.rows[0]);

/**
 * The chosen journal lines with their entries share-locked (a reversal waits until this transaction
 * ends), and whether each is already matched.
 * @param {Trx} trx @param {string[]} ids
 */
export const lockJournalLines = (trx, ids) =>
  trx
    .raw(
      `select l.id, l.account_id, (l.debit - l.credit)::text as amount, e.status,
              to_char(e.entry_date, 'YYYY-MM-DD') as entry_date,
              (${MATCHABLE}) as matchable,
              exists (select 1 from bank_match_lines bm where bm.journal_line_id = l.id) as matched
       from journal_lines l join journal_entries e on e.id = l.journal_entry_id
       where l.id = any(?::uuid[])
       order by e.id
       for share of e`,
      [ids],
    )
    .then((r) => r.rows);

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertMatch = (trx, row) =>
  trx('bank_matches')
    .insert(row)
    .returning('id')
    .then(([r]) => /** @type {string} */ (r.id));

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertMatchLines = (trx, rows) => trx('bank_match_lines').insert(rows);

/** @param {Trx} trx @param {string} statementId @param {string} matchId */
export const getMatch = (trx, statementId, matchId) =>
  trx('bank_matches')
    .where({ statement_id: statementId, id: matchId })
    .first('id', 'kind', 'statement_line_id', 'journal_entry_id')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} matchId */
export const getMatchLineIds = (trx, matchId) =>
  trx('bank_match_lines').where({ match_id: matchId }).pluck('journal_line_id');

/** @param {Trx} trx @param {string} matchId */
export async function deleteMatch(trx, matchId) {
  await trx('bank_match_lines').where({ match_id: matchId }).del();
  await trx('bank_matches').where({ id: matchId }).del();
}

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} patch */
export const updateStatement = (trx, id, patch) =>
  trx('bank_statements')
    .where({ id })
    .update({ ...patch, version: trx.raw('version + 1'), updated_at: trx.fn.now() });

/** @param {Trx} trx @param {string} id */
export const getAccount = (trx, id) =>
  trx('gl_accounts')
    .where({ id })
    .first(
      'id',
      'code',
      'name',
      'type',
      'system_key',
      'is_active',
      'is_money_account',
      'money_kind',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx */
export const listActiveAccounts = (trx) =>
  trx('gl_accounts')
    .where({ is_active: true })
    .select('id', 'code', 'name', 'type', 'system_key', 'is_money_account', 'money_kind')
    .orderBy('code');

/** The journal line of an entry on the bank account. @param {Trx} trx @param {string} entryId @param {string} accountId */
export const getEntryLineOn = (trx, entryId, accountId) =>
  trx('journal_lines')
    .where({ journal_entry_id: entryId, account_id: accountId })
    .first('id')
    .then((r) => r?.id ?? null);

/**
 * Matchable book lines of a bank account between dates.
 * @param {Trx} trx @param {string} accountId @param {{ from?: string, to?: string }} q
 */
export const getUnreconciled = (trx, accountId, q) =>
  trx
    .raw(
      `select l.id, l.journal_entry_id, e.number, e.source,
              to_char(e.entry_date, 'YYYY-MM-DD') as entry_date,
              coalesce(l.memo, e.memo) as memo, (l.debit - l.credit)::text as amount
       from journal_lines l join journal_entries e on e.id = l.journal_entry_id
       where l.account_id = ?
         and (cast(? as date) is null or e.entry_date >= cast(? as date))
         and (cast(? as date) is null or e.entry_date <= cast(? as date))
         and ${MATCHABLE}
       order by e.entry_date, e.number, l.position
       limit 2000`,
      [accountId, q.from ?? null, q.from ?? null, q.to ?? null, q.to ?? null],
    )
    .then((r) => r.rows);
