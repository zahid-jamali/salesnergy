// @ts-check
// SQL for stock on hand, movements, serials and adjustments (goal 17). Always called inside withTenant,
// so RLS keeps every query inside one company. Quantities are read as numeric::text, never as numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** @param {Trx} trx @param {{ search?: string, page: number, pageSize: number }} q */
export async function listOnHand(trx, q) {
  const products = trx('products as p')
    .leftJoin('brands as b', 'b.id', 'p.brand_id')
    .where('p.is_active', true);
  if (q.search) {
    const pattern = likeText(q.search);
    products.where((w) => {
      w.whereILike('p.name', pattern)
        .orWhereILike('p.sku', pattern)
        .orWhereILike('b.name', pattern);
    });
  }
  const [{ n }] = await products.clone().count('* as n');
  const rows = await products
    .leftJoin('stock_movements as sm', 'sm.product_id', 'p.id')
    .groupBy('p.id', 'b.name')
    .select(
      'p.id as productId',
      'p.sku',
      'p.name as productName',
      'p.unit',
      'b.name as brandName',
      trx.raw('coalesce(sum(sm.quantity_delta), 0)::numeric(18,3)::text as "onHand"'),
      trx.raw(
        'exists (select 1 from stock_serials ss where ss.product_id = p.id) as "serialTracked"',
      ),
    )
    .orderBy([
      { column: 'p.name', order: 'asc' },
      { column: 'p.id', order: 'asc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {{ search?: string, page: number, pageSize: number }} q */
export async function listMovements(trx, q) {
  const qb = trx('stock_movements as sm')
    .join('products as p', 'p.id', 'sm.product_id')
    .leftJoin('users as u', 'u.id', 'sm.created_by');
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('p.name', pattern)
        .orWhereILike('p.sku', pattern)
        .orWhereILike('sm.notes', pattern);
    });
  }
  const [{ n }] = await qb.clone().count('* as n');
  const rows = await qb
    .select(
      'sm.id',
      'sm.product_id as productId',
      'p.name as productName',
      'p.sku',
      'p.unit',
      'sm.movement_type as movementType',
      trx.raw('sm.quantity_delta::text as "quantityDelta"'),
      'sm.reference_type as referenceType',
      'sm.reference_id as referenceId',
      'sm.notes',
      'u.full_name as createdByName',
      'sm.created_at as createdAt',
    )
    .orderBy([
      { column: 'sm.created_at', order: 'desc' },
      { column: 'sm.id', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/**
 * @param {Trx} trx
 * @param {{ search?: string, productId?: string, status: string, page: number, pageSize: number }} q
 */
export async function listSerials(trx, q) {
  const qb = trx('stock_serials as ss')
    .join('products as p', 'p.id', 'ss.product_id')
    .leftJoin('purchase_orders as po', 'po.id', 'ss.purchase_order_id');
  if (q.status !== 'all') qb.where('ss.status', q.status);
  if (q.productId) qb.where('ss.product_id', q.productId);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('ss.serial_number', pattern)
        .orWhereILike('p.name', pattern)
        .orWhereILike('po.number', pattern);
    });
  }
  const [{ n }] = await qb.clone().count('* as n');
  const rows = await qb
    .select(
      'ss.id',
      'ss.product_id as productId',
      'p.name as productName',
      'p.sku',
      'ss.serial_number as serialNumber',
      'ss.status',
      'ss.purchase_order_id as purchaseOrderId',
      'po.number as purchaseOrderNumber',
      'ss.created_at as createdAt',
    )
    .orderBy([
      { column: 'ss.created_at', order: 'desc' },
      { column: 'ss.serial_number', order: 'asc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {string} id */
export const getProduct = (trx, id) =>
  trx('products')
    .where({ id })
    .first('id', 'name')
    .then((r) => r ?? null);

/** True when the product has any serial number (then every change lists serials). @param {Trx} trx @param {string} productId */
export const isSerialTracked = async (trx, productId) =>
  Boolean(await trx('stock_serials').where({ product_id: productId }).first('id'));

/** The in-stock serial rows among these numbers, locked. @param {Trx} trx @param {string} productId @param {string[]} serials */
export const lockInStockSerials = (trx, productId, serials) =>
  trx('stock_serials')
    .where({ product_id: productId, status: 'in_stock' })
    .whereIn('serial_number', serials)
    .forUpdate()
    .select('id', 'serial_number');

/** @param {Trx} trx @param {string[]} ids @param {string} notes */
export const writeOffSerials = (trx, ids, notes) =>
  trx('stock_serials')
    .whereIn('id', ids)
    .update({ status: 'written_off', notes, updated_at: trx.fn.now() });

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertSerials = (trx, rows) =>
  rows.length ? trx('stock_serials').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {Record<string, unknown>} row (node-pg returns numeric as text) */
export const insertMovement = async (trx, row) =>
  (await trx('stock_movements').insert(row).returning('*'))[0];
