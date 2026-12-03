// @ts-check
// SQL for pipeline stages and the deal timeline (goal 14). Always called inside withTenant, so RLS keeps
// every query inside one company. Deal scope is decided by the caller (deals/access.js).

/** @typedef {import('knex').Knex.Transaction} Trx */

const STAGE_FIELDS = ['id', 'name', 'position', 'kind', 'probability', 'is_active'];

/**
 * Stages in position order with their open deal count (only deals of `ownerIds`; null = all).
 * @param {Trx} trx @param {{ includeInactive: boolean, ownerIds: string[] | null }} q
 */
export async function listStages(trx, { includeInactive, ownerIds }) {
  const counts = trx('deals').where('status', 'open').groupBy('stage_id');
  if (ownerIds) counts.whereIn('owner_id', ownerIds);
  const q = trx('pipeline_stages as s')
    .leftJoin(
      counts.select('stage_id', trx.raw('count(*)::int as n')).as('d'),
      'd.stage_id',
      's.id',
    )
    .select(...STAGE_FIELDS.map((f) => `s.${f}`), trx.raw('coalesce(d.n, 0)::int as deal_count'))
    .orderBy([
      { column: 's.is_active', order: 'desc' },
      { column: 's.position' },
      { column: 's.created_at' },
    ]);
  if (!includeInactive) q.where('s.is_active', true);
  return q;
}

/** Every stage of the company, locked until the transaction ends (blocks deals moving into them). @param {Trx} trx */
export function lockStages(trx) {
  return trx('pipeline_stages').select(STAGE_FIELDS).orderBy('position').forUpdate();
}

/**
 * Deal counts per stage for the given stage ids: open ones and all of them.
 * @param {Trx} trx @param {string[]} stageIds
 * @returns {Promise<Map<string, { open: number, total: number }>>}
 */
export async function dealCountsByStage(trx, stageIds) {
  if (!stageIds.length) return new Map();
  const rows = await trx('deals')
    .whereIn('stage_id', stageIds)
    .groupBy('stage_id')
    .select(
      'stage_id',
      trx.raw(`count(*) filter (where status = 'open')::int as open`),
      trx.raw('count(*)::int as total'),
    );
  return new Map(rows.map((r) => [r.stage_id, { open: r.open, total: r.total }]));
}

/** @param {Trx} trx @param {string[]} ids */
export async function deactivateStages(trx, ids) {
  if (!ids.length) return;
  await trx('pipeline_stages')
    .whereIn('id', ids)
    .update({ is_active: false, updated_at: trx.fn.now() });
}

/**
 * @param {Trx} trx @param {string} id
 * @param {{ name: string, kind: string, probability: number, position: number }} v
 */
export async function updateStage(trx, id, v) {
  await trx('pipeline_stages')
    .where({ id })
    .update({ ...v, is_active: true, updated_at: trx.fn.now() });
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export async function insertStage(trx, row) {
  await trx('pipeline_stages').insert(row);
}

// ---- Timeline ------------------------------------------------------------------------------------

const activitiesWithDetails = (/** @type {Trx} */ trx) =>
  trx('deal_activities as a')
    .leftJoin('users as u', 'u.id', 'a.created_by')
    .leftJoin('tenant_files as f', function () {
      this.on('f.id', 'a.file_id').andOnNull('f.deleted_at');
    })
    .select(
      'a.id',
      'a.type',
      'a.body',
      'a.due_at',
      'a.done_at',
      'a.meta',
      'a.created_by',
      'a.created_at',
      'u.full_name as created_by_name',
      'f.id as file_id',
      'f.original_name as file_original_name',
      'f.size_bytes as file_size_bytes',
      'f.mime_type as file_mime_type',
    );

/** Newest first. @param {Trx} trx @param {string} dealId */
export function listActivities(trx, dealId) {
  return (
    activitiesWithDetails(trx)
      .where('a.deal_id', dealId)
      .orderBy([
        { column: 'a.created_at', order: 'desc' },
        { column: 'a.id', order: 'desc' },
      ])
      // The newest 200 entries are plenty for one deal's page.
      .limit(200)
  );
}

/** @param {Trx} trx @param {string} id */
export function getActivityDetails(trx, id) {
  return activitiesWithDetails(trx).where('a.id', id).first();
}

/** An activity of this deal, locked. @param {Trx} trx @param {string} dealId @param {string} id */
export function lockActivity(trx, dealId, id) {
  return trx('deal_activities').where({ id, deal_id: dealId }).forUpdate().first();
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export async function insertActivity(trx, row) {
  const [r] = await trx('deal_activities').insert(row).returning('id');
  return r.id;
}

/** @param {Trx} trx @param {string} id @param {boolean} done */
export async function setActivityDone(trx, id, done) {
  await trx('deal_activities')
    .where({ id })
    .update({ done_at: done ? trx.raw('coalesce(done_at, now())') : null });
}

/** @param {Trx} trx @param {string} id */
export async function deleteActivity(trx, id) {
  await trx('deal_activities').where({ id }).del();
}

// ---- Files ---------------------------------------------------------------------------------------

/** @param {Trx} trx @param {string} id */
export function lockFile(trx, id) {
  return trx('tenant_files')
    .where({ id })
    .forUpdate()
    .first('id', 'user_id', 'module', 'record_id', 'deleted_at');
}

/** @param {Trx} trx @param {string} fileId */
export async function fileIsLinked(trx, fileId) {
  return Boolean(await trx('deal_activities').where({ file_id: fileId }).first('id'));
}

/** Records which deal the file belongs to (only for files not yet tied to a record). @param {Trx} trx @param {string} fileId @param {string} dealId */
export async function tagFileForDeal(trx, fileId, dealId) {
  // A deal file is private: it is seen through the deal's scope (or the uploader's file scope).
  await trx('tenant_files')
    .where({ id: fileId })
    .update({ module: 'deal', record_id: dealId, visibility: 'private' });
}
