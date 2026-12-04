// @ts-check
// SQL for sales targets and their achievement (goal 16). Always called inside withTenant, so RLS keeps every
// query inside one company. Which people the user may see is applied by the caller's userIds.

/** @typedef {import('knex').Knex.Transaction} Trx */

// Dates are read as text so no time zone ever shifts a period by a day.
/** @param {Trx} trx */
const targetFields = (trx) => [
  't.id',
  't.user_id',
  't.period_kind',
  trx.raw('t.period_start::text as period_start'),
  trx.raw('t.period_end::text as period_end'),
  trx.raw('t.amount::text as amount'),
  't.currency',
  't.notes',
  't.set_by',
  's.full_name as set_by_name',
  't.version',
];

/** The company's base currency. @param {Trx} trx */
export const getBaseCurrency = async (trx) =>
  (await trx('company_profiles').first('base_currency'))?.base_currency ?? null;

/** Today in Pakistan (YYYY-MM-DD). @param {Trx} trx */
export const todayInKarachi = async (trx) =>
  (await trx.raw(`select (now() at time zone 'Asia/Karachi')::date::text as today`)).rows[0].today;

/**
 * Active people, limited to `userIds` (null = the whole company).
 * @param {Trx} trx @param {string[] | null} userIds
 */
export function listActivePeople(trx, userIds) {
  const q = trx('users as u')
    .leftJoin('hierarchy_levels as l', 'l.id', 'u.level_id')
    .where('u.status', 'active')
    .whereNull('u.deleted_at')
    .select('u.id', 'u.full_name', 'u.reports_to', 'l.name as level_name', 'l.rank as level_rank')
    .orderBy([{ column: 'l.rank', nulls: 'last' }, 'u.full_name', 'u.id']);
  if (userIds) q.whereIn('u.id', userIds);
  return q;
}

/** A person (any status) of this company. @param {Trx} trx @param {string} id */
export const getUser = (trx, id) =>
  trx('users').where({ id }).whereNull('deleted_at').first('id', 'full_name', 'status');

/**
 * Targets of these people for exactly this period.
 * @param {Trx} trx @param {string[]} userIds @param {string} start @param {string} end
 */
export const listTargets = (trx, userIds, start, end) =>
  trx('sales_targets as t')
    .leftJoin('users as s', 's.id', 't.set_by')
    .whereIn('t.user_id', userIds)
    .where({ 't.period_start': start, 't.period_end': end })
    .select(targetFields(trx));

/** Dashboard targets active on its reporting date, ordered by the next due date. */
export function activeDashboardTargets(trx, visible, asOf, statuses) {
  const active = trx('sales_targets as t')
    .join('users as u', 'u.id', 't.user_id')
    .where('t.period_start', '<=', asOf)
    .where('t.period_end', '>=', asOf)
    .where('u.status', 'active')
    .whereNull('u.deleted_at')
    .select(
      't.id',
      't.user_id',
      't.currency',
      't.amount',
      't.period_start',
      't.period_end',
      'u.full_name',
    )
    .orderBy('t.period_end')
    .orderBy('u.full_name')
    .orderBy('t.id')
    .limit(10);
  if (visible !== null) active.whereIn('t.user_id', visible);
  return trx
    .with('active', active)
    .from('active as t')
    .joinRaw(
      `left join lateral (
      select coalesce(sum(o.base_net_total), 0.00)::text as amount from sales_orders o
      where o.team_path @> array[t.user_id] and o.status = any(?::text[]) and o.base_currency = t.currency
        and o.confirmed_at >= (t.period_start::timestamp at time zone 'Asia/Karachi')
        and o.confirmed_at < ((?::date + 1)::timestamp at time zone 'Asia/Karachi')
    ) achieved on true`,
      [[...statuses], asOf],
    )
    .select('t.full_name as name', 't.currency', 'achieved.amount as achieved')
    .select(
      trx.raw(
        't.amount::text as amount, t.period_start::text as "periodStart", t.period_end::text as "periodEnd"',
      ),
    )
    .orderBy('t.period_end')
    .orderBy('t.full_name')
    .orderBy('t.id');
}

/** @param {Trx} trx @param {string} id */
export const getTarget = (trx, id) =>
  trx('sales_targets as t')
    .leftJoin('users as s', 's.id', 't.set_by')
    .where('t.id', id)
    .first(targetFields(trx));

/** Locks a target row. @param {Trx} trx @param {string} id */
export const lockTarget = (trx, id) =>
  trx('sales_targets')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'user_id',
      'version',
      trx.raw('amount::text as amount'),
      trx.raw('period_start::text as period_start'),
      trx.raw('period_end::text as period_end'),
    );

/** Locks the target of a person for exactly this period. @param {Trx} trx @param {string} userId @param {string} start @param {string} end */
export const lockTargetForPeriod = (trx, userId, start, end) =>
  trx('sales_targets')
    .where({ user_id: userId, period_start: start, period_end: end })
    .forUpdate()
    .first('id', 'version', trx.raw('amount::text as amount'));

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertTarget = async (trx, row) =>
  (await trx('sales_targets').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
export const updateTarget = (trx, id, version, patch) =>
  trx('sales_targets')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** @param {Trx} trx @param {string} id */
export const deleteTarget = (trx, id) => trx('sales_targets').where({ id }).del();

/**
 * Achievement per person: the base-currency net value of counted orders confirmed (Pakistan date) inside the
 * period, credited to everyone on the order's team path snapshot. Summed in SQL, returned as text.
 * @param {Trx} trx @param {string[]} userIds @param {readonly string[]} statuses
 * @param {string} start @param {string} end
 * @returns {Promise<Map<string, string>>}
 */
/** baseCurrency: only orders valued in this currency count. */
export async function achievedByPerson(trx, userIds, statuses, start, end, baseCurrency) {
  if (userIds.length === 0) return new Map();
  const { rows } = await trx.raw(
    `select p.user_id, coalesce(sum(o.base_net_total), 0.00)::text as achieved
       from unnest(?::uuid[]) as p(user_id)
       left join sales_orders o
         on o.team_path @> array[p.user_id]
        and o.status = any(?::text[])
        and o.confirmed_at is not null
        -- Only orders valued in the company's current base currency (never mix currencies).
        and o.base_currency = ?
        and (o.confirmed_at at time zone 'Asia/Karachi')::date between ?::date and ?::date
      group by p.user_id`,
    [userIds, [...statuses], baseCurrency, start, end],
  );
  return new Map(rows.map((/** @type {any} */ r) => [r.user_id, r.achieved]));
}
