// @ts-check
// SQL for quotations (goal 15). Always called inside withTenant, so RLS keeps every query inside one
// company. Scope (which owners the user may see) is applied by the caller's ownerIds. Money, rates and
// quantities are read as numeric::text and dates as YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

// ---- Settings and company details ---------------------------------------------------------------

/** @param {Trx} trx */
export const getSettings = (trx) =>
  trx('quotation_settings')
    .first(
      'validity_days',
      trx.raw('discount_approval_percent::text as discount_approval_percent'),
      trx.raw('min_margin_percent::text as min_margin_percent'),
      'low_margin_action',
      'version',
      'updated_at',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} tenantId */
export const insertDefaultSettings = (trx, tenantId) =>
  trx('quotation_settings').insert({ tenant_id: tenantId }).onConflict('tenant_id').ignore();

/** @param {Trx} trx @param {number} version @param {Record<string, unknown>} patch */
export const updateSettings = (trx, version, patch) =>
  trx('quotation_settings')
    .where({ version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** @param {Trx} trx */
export const getProfile = (trx) =>
  trx('company_profiles')
    .first('base_currency', 'settings')
    .then((r) => r ?? null);

/** @param {Trx} trx */
export const getQuotationTemplate = (trx) =>
  trx('document_templates')
    .where({ doc_type: 'quotation' })
    .first('template')
    .then((r) => r ?? null);

/** @param {Trx} trx @returns {Promise<string>} */
export const nextNumber = async (trx) =>
  (await trx.raw(`select next_document_number('quotation') as n`)).rows[0].n;

// ---- Lookups for validation ---------------------------------------------------------------------

/** @param {Trx} trx @param {string[]} ids */
export const countBrands = async (trx, ids) =>
  ids.length ? Number((await trx('brands').whereIn('id', ids).count('* as n'))[0].n) : 0;

/** @param {Trx} trx @param {string[]} ids */
export const getProducts = (trx, ids) =>
  ids.length
    ? trx('products')
        .whereIn('id', ids)
        .select('id', 'currency', trx.raw('cost_price::text as cost_price'))
    : Promise.resolve([]);

// ---- Quotations ---------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertQuotation = async (trx, row) =>
  (await trx('quotations').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {string} id */
export const lockQuotation = (trx, id) =>
  trx('quotations')
    .where({ id })
    .forUpdate()
    .first()
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {number} latestVersion */
export const setLatestVersion = (trx, id, latestVersion) =>
  trx('quotations')
    .where({ id })
    .update({ latest_version: latestVersion, updated_at: trx.fn.now() });

/** @param {Trx} trx @param {string} id */
export const touchQuotation = (trx, id) =>
  trx('quotations').where({ id }).update({ updated_at: trx.fn.now() });

/** @param {Trx} trx */
const quotationFields = (trx) => [
  'q.id',
  'q.number',
  'q.deal_id',
  'd.title as deal_title',
  'q.customer_id',
  'c.name as customer_name',
  'q.owner_id',
  'o.full_name as owner_name',
  'q.latest_version',
  'q.created_by',
  'q.created_at',
  'q.updated_at',
  'v.status',
  'v.currency',
  trx.raw('v.grand_total::text as grand_total'),
  trx.raw(`to_char(v.valid_until, 'YYYY-MM-DD') as valid_until`),
];

/** @param {Trx} trx */
const quotationsJoined = (trx) =>
  trx('quotations as q')
    .join('quotation_versions as v', (j) => {
      j.on('v.quotation_id', 'q.id').andOn('v.version_no', 'q.latest_version');
    })
    .join('deals as d', 'd.id', 'q.deal_id')
    .join('customers as c', 'c.id', 'q.customer_id')
    .join('users as o', 'o.id', 'q.owner_id');

/** @param {Trx} trx @param {string} id */
export const getQuotation = (trx, id) =>
  quotationsJoined(trx)
    .where('q.id', id)
    .first(quotationFields(trx))
    .then((r) => r ?? null);

/**
 * @param {Trx} trx
 * @param {{ ownerIds: string[] | null, search?: string, status: string, dealId?: string,
 *   customerId?: string, ownerId?: string, page: number, pageSize: number, today: string }} q
 */
export async function listQuotations(trx, q) {
  const qb = quotationsJoined(trx);
  if (q.ownerIds) qb.whereIn('q.owner_id', q.ownerIds);
  if (q.ownerId) qb.where('q.owner_id', q.ownerId);
  if (q.dealId) qb.where('q.deal_id', q.dealId);
  if (q.customerId) qb.where('q.customer_id', q.customerId);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('q.number', pattern)
        .orWhereILike('d.title', pattern)
        .orWhereILike('c.name', pattern);
    });
  }
  // The shown status: approved or sent past the valid-until date is 'expired'.
  if (q.status === 'expired') {
    qb.whereIn('v.status', ['approved', 'sent']).where('v.valid_until', '<', q.today);
  } else if (q.status === 'approved' || q.status === 'sent') {
    qb.where('v.status', q.status).where((w) => {
      w.whereNull('v.valid_until').orWhere('v.valid_until', '>=', q.today);
    });
  } else if (q.status !== 'all') {
    qb.where('v.status', q.status);
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(quotationFields(trx))
    .orderBy([
      { column: 'q.created_at', order: 'desc' },
      { column: 'q.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {string} dealId @returns {Promise<string | null>} */
export const getDealStatus = async (trx, dealId) =>
  (await trx('deals').where({ id: dealId }).first('status'))?.status ?? null;

/** True when the deal has a quotation version the customer accepted. @param {Trx} trx @param {string} dealId */
export const dealHasAcceptedVersion = async (trx, dealId) =>
  Boolean(
    await trx('quotation_versions as v')
      .join('quotations as q', 'q.id', 'v.quotation_id')
      .where({ 'q.deal_id': dealId, 'v.status': 'accepted' })
      .first('v.id'),
  );

// ---- Versions -----------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertVersion = async (trx, row) =>
  (await trx('quotation_versions').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {string} quotationId @param {number} versionNo */
export const getVersion = (trx, quotationId, versionNo) =>
  trx('quotation_versions as v')
    .leftJoin('users as a', 'a.id', 'v.approval_by')
    .where({ 'v.quotation_id': quotationId, 'v.version_no': versionNo })
    .first(
      'v.id',
      'v.quotation_id',
      'v.version_no',
      'v.status',
      'v.currency',
      'v.exchange_rates',
      trx.raw(`to_char(v.valid_until, 'YYYY-MM-DD') as valid_until`),
      'v.notes',
      'v.terms',
      trx.raw('v.subtotal::text as subtotal'),
      trx.raw('v.discount_total::text as discount_total'),
      trx.raw('v.net_total::text as net_total'),
      trx.raw('v.tax_total::text as tax_total'),
      trx.raw('v.grand_total::text as grand_total'),
      trx.raw('v.cost_total::text as cost_total'),
      trx.raw('v.margin_percent::text as margin_percent'),
      trx.raw('v.lowest_margin_percent::text as lowest_margin_percent'),
      'v.approval_needed',
      'v.approval_reasons',
      'v.approval_by',
      'a.full_name as approval_by_name',
      'v.approval_at',
      'v.approval_note',
      'v.submitted_at',
      'v.sent_at',
      'v.decided_at',
      'v.decision_reason',
      'v.lock_version',
      'v.created_by',
      'v.submitted_by',
      'v.last_saved_by',
      'v.created_at',
      'v.updated_at',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} quotationId */
export const listVersions = (trx, quotationId) =>
  trx('quotation_versions')
    .where({ quotation_id: quotationId })
    .orderBy('version_no')
    .select('version_no', 'status', trx.raw('grand_total::text as grand_total'), 'created_at');

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} patch */
export const updateVersion = (trx, id, patch) =>
  trx('quotation_versions')
    .where({ id })
    .update({ ...patch, updated_at: trx.fn.now() });

// ---- Sections and lines -------------------------------------------------------------------------

/** @param {Trx} trx @param {string} versionId */
export const getSections = (trx, versionId) =>
  trx('quotation_sections as s')
    .leftJoin('brands as b', 'b.id', 's.brand_id')
    .where('s.version_id', versionId)
    .orderBy('s.position')
    .select(
      's.id',
      's.position',
      's.title',
      's.brand_id',
      'b.name as brand_name',
      's.mode',
      trx.raw('s.subtotal::text as subtotal'),
      trx.raw('s.discount_total::text as discount_total'),
      trx.raw('s.net_total::text as net_total'),
      trx.raw('s.tax_total::text as tax_total'),
      trx.raw('s.total::text as total'),
      trx.raw('s.cost_total::text as cost_total'),
    );

/** @param {Trx} trx @param {string[]} sectionIds */
export const getLines = (trx, sectionIds) =>
  sectionIds.length
    ? trx('quotation_lines')
        .whereIn('section_id', sectionIds)
        .orderBy(['section_id', 'position'])
        .select(
          'id',
          'section_id',
          'position',
          'product_id',
          'description',
          trx.raw('quantity::text as quantity'),
          'unit',
          trx.raw('unit_price::text as unit_price'),
          'currency',
          trx.raw('discount_percent::text as discount_percent'),
          trx.raw('tax_rate::text as tax_rate'),
          trx.raw('cost_price::text as cost_price'),
          trx.raw('gross_amount::text as gross_amount'),
          trx.raw('discount_amount::text as discount_amount'),
          trx.raw('net_amount::text as net_amount'),
          trx.raw('tax_amount::text as tax_amount'),
          trx.raw('total_amount::text as total_amount'),
          trx.raw('cost_amount::text as cost_amount'),
        )
    : Promise.resolve([]);

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertSection = async (trx, row) =>
  (await trx('quotation_sections').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertLines = (trx, rows) =>
  rows.length ? trx('quotation_lines').insert(rows) : Promise.resolve();

/** Removes every section and line of a draft version (the caller checks the status). @param {Trx} trx @param {string} versionId */
export async function deleteSections(trx, versionId) {
  const ids = trx('quotation_sections').where({ version_id: versionId }).select('id');
  await trx('quotation_lines').whereIn('section_id', ids).del();
  await trx('quotation_sections').where({ version_id: versionId }).del();
}

/** @param {Trx} trx @param {string} id @param {string} mode */
export const setSectionMode = (trx, id, mode) =>
  trx('quotation_sections').where({ id }).update({ mode });
