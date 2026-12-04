// @ts-check
// SQL for deals (goal 14). Always called inside withTenant, so RLS keeps every query inside one company.
// Scope (which owners the user may see) is applied by the caller's ownerIds. Money stays text: value is
// read as numeric::text and board totals are summed in SQL.

/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('knex').Knex.QueryBuilder} QB */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** Won and Lost columns of the board show deals closed in this many days. */
const BOARD_CLOSED_DAYS = 30;
export const BOARD_COLUMN_LIMIT = 50;

/** @param {Trx} trx */
const dealFields = (trx) => [
  'd.id',
  'd.title',
  'd.customer_id',
  'c.name as customer_name',
  'd.contact_id',
  'ct.full_name as contact_name',
  'd.owner_id',
  'o.full_name as owner_name',
  'd.stage_id',
  's.name as stage_name',
  'd.status',
  trx.raw('d.value::text as value'),
  'd.currency',
  trx.raw(`to_char(d.expected_close_date, 'YYYY-MM-DD') as expected_close_date`),
  'd.probability',
  'd.source',
  'd.notes',
  'd.lost_reason',
  'd.closed_at',
  'd.stage_changed_at',
  'd.created_at',
  'd.updated_at',
  'd.version',
];

/** @param {Trx} trx */
const dealsJoined = (trx) =>
  trx('deals as d')
    .join('customers as c', 'c.id', 'd.customer_id')
    .join('users as o', 'o.id', 'd.owner_id')
    .join('pipeline_stages as s', 's.id', 'd.stage_id')
    .leftJoin('customer_contacts as ct', 'ct.id', 'd.contact_id');

/**
 * Scope, owner and search filters shared by the list and the board.
 * @param {QB} qb @param {{ ownerIds: string[] | null, ownerId?: string, search?: string }} q
 */
function applyCommonFilters(qb, q) {
  if (q.ownerIds) qb.whereIn('d.owner_id', q.ownerIds);
  if (q.ownerId) qb.where('d.owner_id', q.ownerId);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('d.title', pattern).orWhereILike('c.name', pattern);
    });
  }
  return qb;
}

/** @param {Trx} trx @param {string} id */
export function getDeal(trx, id) {
  return dealsJoined(trx).where('d.id', id).first(dealFields(trx));
}

export function deskDeals(trx, ownerIds, { from, to, ids }) {
  const query = trx('deals').select('id', 'title');
  if (ownerIds) query.whereIn('owner_id', ownerIds);
  if (ids) return query.whereIn('id', ids);
  return query
    .where({ status: 'open' })
    .whereBetween('expected_close_date', [from, to])
    .select(trx.raw("to_char(expected_close_date, 'YYYY-MM-DD') as day"))
    .orderBy('expected_close_date')
    .orderBy('id')
    .limit(501);
}

/**
 * @param {Trx} trx
 * @param {{ ownerIds: string[] | null, search?: string, stageId?: string, ownerId?: string,
 *   customerId?: string, status: 'open' | 'won' | 'lost' | 'all', page: number, pageSize: number }} q
 */
export async function listDeals(trx, q) {
  const base = applyCommonFilters(
    trx('deals as d').join('customers as c', 'c.id', 'd.customer_id'),
    q,
  );
  if (q.status !== 'all') base.where('d.status', q.status);
  if (q.stageId) base.where('d.stage_id', q.stageId);
  if (q.customerId) base.where('d.customer_id', q.customerId);
  const total = Number((await base.clone().count({ n: '*' }).first())?.n ?? 0);
  const ids = base
    .clone()
    .select('d.id')
    .orderBy([
      { column: 'd.created_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const rows = await dealsJoined(trx)
    .whereIn('d.id', ids)
    .select(dealFields(trx))
    .orderBy([
      { column: 'd.created_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ]);
  return { rows, total };
}

/** Active stages in board order. @param {Trx} trx */
export function listActiveStages(trx) {
  return trx('pipeline_stages')
    .where({ is_active: true })
    .select('id', 'name', 'position', 'kind', 'probability', 'is_active')
    .orderBy([
      { column: 'position', order: 'asc' },
      { column: 'id', order: 'asc' },
    ]);
}

/**
 * Deals that belong on the board: open deals in open stages, deals closed recently in Won/Lost stages.
 * @param {Trx} trx @param {{ ownerIds: string[] | null, ownerId?: string, search?: string }} q
 */
function boardBase(trx, q) {
  const qb = trx('deals as d')
    .join('customers as c', 'c.id', 'd.customer_id')
    .join('pipeline_stages as s', 's.id', 'd.stage_id')
    .where('s.is_active', true)
    .where((w) => {
      w.where((o) => o.where('s.kind', 'open').where('d.status', 'open')).orWhere((o) =>
        o
          .whereNot('s.kind', 'open')
          .whereRaw(`d.closed_at >= now() - make_interval(days => ?)`, [BOARD_CLOSED_DAYS]),
      );
    });
  return applyCommonFilters(qb, q);
}

/**
 * Up to BOARD_COLUMN_LIMIT deals per stage (most recently changed first), counts and per-currency totals.
 * @param {Trx} trx @param {{ ownerIds: string[] | null, ownerId?: string, search?: string }} q
 */
export async function boardData(trx, q) {
  const ranked = boardBase(trx, q).select(
    'd.id',
    trx.raw(
      'row_number() over (partition by d.stage_id order by d.updated_at desc, d.id desc) as rn',
    ),
  );
  const top = trx.from(ranked.as('x')).where('x.rn', '<=', BOARD_COLUMN_LIMIT).select('x.id');
  // One after another: queries of one transaction share a connection.
  const deals = await dealsJoined(trx)
    .whereIn('d.id', top)
    .select(dealFields(trx))
    .orderBy([
      { column: 'd.updated_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ]);
  const counts = await boardBase(trx, q)
    .groupBy('d.stage_id')
    .select('d.stage_id')
    .count({ n: '*' });
  const totals = await boardBase(trx, q)
    .whereNotNull('d.value')
    .groupBy('d.stage_id', 'd.currency')
    .select('d.stage_id', 'd.currency', trx.raw('sum(d.value)::text as amount'))
    .orderBy('d.currency');
  return { deals, counts, totals };
}

/** An active stage of the company. @param {Trx} trx @param {string} id */
export function getActiveStage(trx, id) {
  return (
    trx('pipeline_stages')
      .where({ id, is_active: true })
      // Share lock: a stage edit (FOR UPDATE) waits for this deal change, or this re-checks after it.
      .forShare()
      .first('id', 'name', 'kind', 'probability')
  );
}

/** Locks the deal row so changes of one deal run one after another. @param {Trx} trx @param {string} id */
export function lockDeal(trx, id) {
  return trx('deals').where({ id }).forUpdate().first('id', 'owner_id', 'version');
}

/** The first active open stage by position (where new deals start). @param {Trx} trx */
export function firstOpenStage(trx) {
  return trx('pipeline_stages')
    .where({ is_active: true, kind: 'open' })
    .orderBy([
      { column: 'position', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])
    .forShare()
    .first('id', 'name', 'kind', 'probability');
}

/** An active person of the company (who can own deals). @param {Trx} trx @param {string} id */
export function getActiveUser(trx, id) {
  return trx('users')
    .where({ id, status: 'active' })
    .whereNull('deleted_at')
    .first('id', 'full_name');
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export async function insertDeal(trx, row) {
  const [created] = await trx('deals').insert(row).returning('id');
  return /** @type {string} */ (created.id);
}

/**
 * Updates only when the version still matches; returns false if someone else changed it first.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 */
export async function updateDeal(trx, id, version, patch) {
  const n = await trx('deals')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });
  return n === 1;
}

/**
 * A system entry on the deal's timeline.
 * @param {Trx} trx
 * @param {{ tenantId: string, dealId: string, type: 'created' | 'stage_changed' | 'owner_changed',
 *   meta: Record<string, unknown>, createdBy: string }} a
 */
export function insertActivity(trx, a) {
  return trx('deal_activities').insert({
    tenant_id: a.tenantId,
    deal_id: a.dealId,
    type: a.type,
    meta: a.meta,
    created_by: a.createdBy,
  });
}
