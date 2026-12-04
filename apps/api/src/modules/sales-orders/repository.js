// @ts-check
// SQL for sales orders (goal 16). Always called inside withTenant, so RLS keeps every query inside one
// company. Scope (which owners the user may see) is applied by the caller's ownerIds. Money, rates and
// quantities are read as numeric::text and dates as YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** Longest reporting chain saved on an order (the table allows 50 ids). */
const MAX_TEAM_PATH = 50;

// ---- Company and quotation lookups --------------------------------------------------------------

/** @param {Trx} trx @returns {Promise<string | null>} */
export const getBaseCurrency = async (trx) =>
  (await trx('company_profiles').first('base_currency'))?.base_currency ?? null;

/** @param {Trx} trx @returns {Promise<string>} */
export const nextNumber = async (trx) =>
  (await trx.raw(`select next_document_number('sales_order') as n`)).rows[0].n;

/** The quotation row, locked so two orders for one quotation are made one after the other. @param {Trx} trx @param {string} id */
export const lockQuotation = (trx, id) =>
  trx('quotations')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'deal_id', 'customer_id', 'owner_id')
    .then((r) => r ?? null);

/** The version the customer accepted (accepted versions are final), or null. @param {Trx} trx @param {string} quotationId */
export const getAcceptedVersion = (trx, quotationId) =>
  trx('quotation_versions')
    .where({ quotation_id: quotationId, status: 'accepted' })
    .orderBy('version_no', 'desc')
    .first(
      'id',
      'currency',
      trx.raw('subtotal::text as subtotal'),
      trx.raw('discount_total::text as discount_total'),
      trx.raw('net_total::text as net_total'),
      trx.raw('tax_total::text as tax_total'),
      trx.raw('grand_total::text as grand_total'),
      trx.raw('cost_total::text as cost_total'),
      trx.raw('margin_percent::text as margin_percent'),
    )
    .then((r) => r ?? null);

/**
 * Lines of the included and selected sections of a version, in section then line order, with the
 * section title and brand.
 * @param {Trx} trx @param {string} versionId
 */
export const getCountedLines = (trx, versionId) =>
  trx('quotation_lines as l')
    .join('quotation_sections as s', 's.id', 'l.section_id')
    .leftJoin('brands as b', 'b.id', 's.brand_id')
    .where('s.version_id', versionId)
    .whereIn('s.mode', ['included', 'selected'])
    .orderBy([
      { column: 's.position', order: 'asc' },
      { column: 'l.position', order: 'asc' },
    ])
    .select(
      's.title as section_title',
      's.brand_id',
      'b.name as brand_name',
      'l.product_id',
      'l.description',
      trx.raw('l.quantity::text as quantity'),
      'l.unit',
      trx.raw('l.unit_price::text as unit_price'),
      'l.currency',
      trx.raw('l.discount_percent::text as discount_percent'),
      trx.raw('l.tax_rate::text as tax_rate'),
      trx.raw('l.gross_amount::text as gross_amount'),
      trx.raw('l.discount_amount::text as discount_amount'),
      trx.raw('l.net_amount::text as net_amount'),
      trx.raw('l.tax_amount::text as tax_amount'),
      trx.raw('l.total_amount::text as total_amount'),
      trx.raw('l.cost_amount::text as cost_amount'),
    );

/**
 * The owner's name and department and the team path: the owner, then each manager up the reports_to
 * chain, nearest first. Stops on a loop and after MAX_TEAM_PATH people.
 * @param {Trx} trx @param {string} ownerId
 * @returns {Promise<{ full_name: string, department_id: string | null, team_path: string[] } | null>}
 */
export async function getOwnerSnapshot(trx, ownerId) {
  const { rows } = await trx.raw(
    `with recursive chain (id, reports_to, depth, seen) as (
       select u.id, u.reports_to, 1, array[u.id]
       from users u where u.id = ?
       union all
       select m.id, m.reports_to, c.depth + 1, c.seen || m.id
       from chain c
       join users m on m.id = c.reports_to
       where c.depth < ? and not (m.id = any (c.seen))
     )
     select o.full_name, o.department_id,
            (select to_json(array_agg(id order by depth)) from chain) as team_path
     from users o where o.id = ?`,
    [ownerId, MAX_TEAM_PATH, ownerId],
  );
  return rows[0] ?? null;
}

// ---- Orders -------------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertOrder = async (trx, row) =>
  (await trx('sales_orders').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertLines = (trx, rows) =>
  rows.length ? trx('sales_order_lines').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {string} quotationId */
export const orderExistsForQuotation = async (trx, quotationId) =>
  Boolean(await trx('sales_orders').where({ quotation_id: quotationId }).first('id'));

/** @param {Trx} trx @param {string} id */
export const lockOrder = (trx, id) =>
  trx('sales_orders')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'owner_id', 'status', 'currency', 'base_currency', 'version')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id */
export const getOwnerOf = async (trx, id) =>
  (await trx('sales_orders').where({ id }).first('owner_id'))?.owner_id ?? null;

/**
 * Updates an order only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<number>} rows changed
 */
export const updateOrder = (trx, id, version, patch) =>
  trx('sales_orders')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** base_net_total = net_total x rate, rounded half-up to 2 places, in SQL numeric. @param {Trx} trx @param {string} rate */
export const baseNetTotalOf = (trx, rate) => trx.raw('round(net_total * ?::numeric, 2)', [rate]);

/** @param {Trx} trx */
const orderFields = (trx) => [
  'o.id',
  'o.number',
  'o.status',
  'o.quotation_id',
  'q.number as quotation_number',
  'o.deal_id',
  'd.title as deal_title',
  'o.customer_id',
  'c.name as customer_name',
  'o.owner_id',
  'o.owner_name',
  trx.raw('to_json(o.team_path) as team_path'),
  'o.department_id',
  'o.currency',
  trx.raw('o.subtotal::text as subtotal'),
  trx.raw('o.discount_total::text as discount_total'),
  trx.raw('o.net_total::text as net_total'),
  trx.raw('o.tax_total::text as tax_total'),
  trx.raw('o.grand_total::text as grand_total'),
  trx.raw('o.cost_total::text as cost_total'),
  trx.raw('o.margin_percent::text as margin_percent'),
  'o.base_currency',
  trx.raw('o.base_rate::text as base_rate'),
  trx.raw('o.base_net_total::text as base_net_total'),
  'o.customer_reference',
  trx.raw(`to_char(o.expected_delivery_date, 'YYYY-MM-DD') as expected_delivery_date`),
  'o.delivery_address',
  'o.notes',
  'o.confirmed_at',
  'o.cancelled_at',
  'o.cancel_reason',
  'o.version',
  'o.created_at',
  'o.updated_at',
];

/** @param {Trx} trx */
const ordersJoined = (trx) =>
  trx('sales_orders as o')
    .join('quotations as q', 'q.id', 'o.quotation_id')
    .join('deals as d', 'd.id', 'o.deal_id')
    .join('customers as c', 'c.id', 'o.customer_id');

/** @param {Trx} trx @param {string} id */
export const getOrder = (trx, id) =>
  ordersJoined(trx)
    .where('o.id', id)
    .first(orderFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} orderId */
export const getLines = (trx, orderId) =>
  trx('sales_order_lines')
    .where({ order_id: orderId })
    .orderBy('position')
    .select(
      'id',
      'position',
      'section_title',
      'brand_id',
      'brand_name',
      'product_id',
      'description',
      trx.raw('quantity::text as quantity'),
      'unit',
      trx.raw('unit_price::text as unit_price'),
      'currency',
      trx.raw('discount_percent::text as discount_percent'),
      trx.raw('tax_rate::text as tax_rate'),
      trx.raw('gross_amount::text as gross_amount'),
      trx.raw('discount_amount::text as discount_amount'),
      trx.raw('net_amount::text as net_amount'),
      trx.raw('tax_amount::text as tax_amount'),
      trx.raw('total_amount::text as total_amount'),
      trx.raw('cost_amount::text as cost_amount'),
      // Quantity on invoices that are not cancelled (goal 19), so screens know what is left to invoice.
      trx.raw(
        `(select coalesce(sum(il.quantity), 0)::numeric(18,3)::text
          from invoice_lines il join invoices i on i.id = il.invoice_id
          where il.sales_order_line_id = sales_order_lines.id and i.status <> 'cancelled')
         as invoiced_quantity`,
      ),
    );

/**
 * @param {Trx} trx
 * @param {{ ownerIds: string[] | null, search?: string, status: string, customerId?: string,
 *   dealId?: string, ownerId?: string, page: number, pageSize: number }} q
 */
export async function listOrders(trx, q) {
  const qb = ordersJoined(trx);
  if (q.ownerIds) qb.whereIn('o.owner_id', q.ownerIds);
  if (q.ownerId) qb.where('o.owner_id', q.ownerId);
  if (q.customerId) qb.where('o.customer_id', q.customerId);
  if (q.dealId) qb.where('o.deal_id', q.dealId);
  if (q.status !== 'all') qb.where('o.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('o.number', pattern)
        .orWhereILike('c.name', pattern)
        .orWhereILike('d.title', pattern)
        .orWhereILike('q.number', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(orderFields(trx))
    .orderBy([
      { column: 'o.created_at', order: 'desc' },
      { column: 'o.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}
