// @ts-check
// SQL for purchase orders, goods receipts and purchase settings (goal 17). Always called inside
// withTenant, so RLS keeps every query inside one company. Money, rates and quantities are read as
// numeric::text and dates as YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

// ---- Company and lookups ------------------------------------------------------------------------

/** @param {Trx} trx @returns {Promise<string | null>} */
export const getBaseCurrency = async (trx) =>
  (await trx('company_profiles').first('base_currency'))?.base_currency ?? null;

/** @param {Trx} trx @param {'purchase_order' | 'goods_receipt'} docType @returns {Promise<string>} */
export const nextNumber = async (trx, docType) =>
  (await trx.raw('select next_document_number(?) as n', [docType])).rows[0].n;

/** Today in Pakistan, as YYYY-MM-DD. @param {Trx} trx @returns {Promise<string>} */
export const todayInKarachi = async (trx) =>
  (await trx.raw(`select to_char((now() at time zone 'Asia/Karachi')::date, 'YYYY-MM-DD') as d`))
    .rows[0].d;

/** @param {Trx} trx @param {string} id */
export const getVendor = (trx, id) =>
  trx('vendors')
    .where({ id })
    .first('id', 'name', 'status')
    .then((r) => r ?? null);

/** How many of these product ids exist in this company. @param {Trx} trx @param {string[]} ids */
export const countProducts = async (trx, ids) =>
  (await trx('products').whereIn('id', ids).select('id')).length;

/** How many of these lines belong to the sales order. @param {Trx} trx @param {string} orderId @param {string[]} ids */
export const countOrderLines = async (trx, orderId, ids) =>
  (await trx('sales_order_lines').where({ order_id: orderId }).whereIn('id', ids).select('id'))
    .length;

/** Product ids (of these) that are serial-tracked: they have at least one serial number. @param {Trx} trx @param {string[]} ids */
export const serialTrackedProductIds = async (trx, ids) =>
  ids.length === 0
    ? new Set()
    : new Set(
        (await trx('stock_serials').whereIn('product_id', ids).distinct('product_id')).map(
          (r) => r.product_id,
        ),
      );

// ---- Purchase settings --------------------------------------------------------------------------

/** @param {Trx} trx */
export const getSettings = (trx) =>
  trx('purchase_settings')
    .first(trx.raw('approval_limit::text as approval_limit'), 'version', 'updated_at')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} tenantId @param {string | null} limit @param {string} userId */
export const insertSettings = async (trx, tenantId, limit, userId) =>
  (
    await trx('purchase_settings')
      .insert({ tenant_id: tenantId, approval_limit: limit, updated_by: userId })
      .onConflict('tenant_id')
      .ignore()
      .returning('tenant_id')
  ).length;

/** @param {Trx} trx @param {number} version @param {string | null} limit @param {string} userId */
export const updateSettings = (trx, version, limit, userId) =>
  trx('purchase_settings')
    .where({ version })
    .update({
      approval_limit: limit,
      updated_by: userId,
      version: version + 1,
      updated_at: trx.fn.now(),
    });

// ---- Sales orders linked to purchase orders ------------------------------------------------------

/** @param {Trx} trx @param {string} id */
export const lockSalesOrder = (trx, id) =>
  trx('sales_orders')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'owner_id', 'status', 'version')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {number} version @param {string} status */
export const setSalesOrderStatus = (trx, id, version, status) =>
  trx('sales_orders')
    .where({ id, version })
    .update({ status, version: version + 1, updated_at: trx.fn.now() });

/** True when other non-cancelled POs or delivery notes keep the order in fulfilment. @param {Trx} trx @param {string} orderId @param {string} exceptPoId */
export async function orderHasOtherFulfilment(trx, orderId, exceptPoId) {
  const po = await trx('purchase_orders')
    .where({ sales_order_id: orderId })
    .whereNot({ id: exceptPoId })
    .whereNot({ status: 'cancelled' })
    .first('id');
  if (po) return true;
  const dn = await trx('delivery_notes')
    .where({ sales_order_id: orderId })
    .whereNot({ status: 'cancelled' })
    .first('id');
  return Boolean(dn);
}

// ---- Purchase orders ----------------------------------------------------------------------------

/** @param {Trx} trx */
const poFields = (trx) => [
  'po.id',
  'po.number',
  'po.vendor_id',
  'v.name as vendor_name',
  'v.status as vendor_status',
  'po.sales_order_id',
  'so.number as sales_order_number',
  'po.status',
  'po.currency',
  trx.raw('po.subtotal::text as subtotal'),
  trx.raw('po.tax_total::text as tax_total'),
  trx.raw('po.grand_total::text as grand_total'),
  'po.base_currency',
  trx.raw('po.base_rate::text as base_rate'),
  trx.raw('po.base_total::text as base_total'),
  trx.raw(`to_char(po.expected_date, 'YYYY-MM-DD') as expected_date`),
  'po.delivery_address',
  'po.notes',
  'po.submitted_by',
  'po.submitted_at',
  'po.approved_by',
  'po.approved_at',
  'po.rejected_reason',
  'po.sent_at',
  'po.cancelled_at',
  'po.cancel_reason',
  'po.created_by',
  'po.updated_by',
  'po.version',
  'po.created_at',
  'po.updated_at',
];

/** @param {Trx} trx */
const posJoined = (trx) =>
  trx('purchase_orders as po')
    .join('vendors as v', 'v.id', 'po.vendor_id')
    .leftJoin('sales_orders as so', 'so.id', 'po.sales_order_id');

/** @param {Trx} trx @param {string} id */
export const getPo = (trx, id) =>
  posJoined(trx)
    .where('po.id', id)
    .first(poFields(trx))
    .then((r) => r ?? null);

/**
 * The PO row, locked for this transaction, with the dates needed for receipts.
 * @param {Trx} trx @param {string} id
 */
export const lockPo = (trx, id) =>
  trx('purchase_orders')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'vendor_id',
      'sales_order_id',
      'status',
      'currency',
      trx.raw('subtotal::text as subtotal'),
      trx.raw('tax_total::text as tax_total'),
      trx.raw('grand_total::text as grand_total'),
      trx.raw('base_total::text as base_total'),
      trx.raw(`to_char((created_at at time zone 'Asia/Karachi')::date, 'YYYY-MM-DD') as po_date`),
      'created_by',
      'updated_by',
      'submitted_by',
      'version',
    )
    .then((r) => r ?? null);

/**
 * @param {Trx} trx
 * @param {{ search?: string, status: string, vendorId?: string, salesOrderId?: string, page: number, pageSize: number }} q
 */
export async function listPos(trx, q) {
  const qb = posJoined(trx);
  if (q.status !== 'all') qb.where('po.status', q.status);
  if (q.vendorId) qb.where('po.vendor_id', q.vendorId);
  if (q.salesOrderId) qb.where('po.sales_order_id', q.salesOrderId);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('po.number', pattern)
        .orWhereILike('v.name', pattern)
        .orWhereILike('so.number', pattern);
    });
  }
  const [{ n }] = await qb.clone().count('* as n');
  const rows = await qb
    .select(poFields(trx))
    .orderBy([
      { column: 'po.created_at', order: 'desc' },
      { column: 'po.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertPo = async (trx, row) =>
  (await trx('purchase_orders').insert(row).returning('id'))[0].id;

/**
 * Updates a PO only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<number>} rows changed
 */
export const updatePo = (trx, id, version, patch) =>
  trx('purchase_orders')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** base_total = grand_total x rate, rounded half-up to 2 places, in SQL numeric. @param {Trx} trx @param {string} rate */
export const baseTotalOf = (trx, rate) => trx.raw('round(grand_total * ?::numeric, 2)', [rate]);

/** @param {Trx} trx @param {string} poId */
export const getLines = (trx, poId) =>
  trx('purchase_order_lines as l')
    .leftJoin('products as p', 'p.id', 'l.product_id')
    .where('l.purchase_order_id', poId)
    .orderBy('l.position', 'asc')
    .select(
      'l.id',
      'l.position',
      'l.sales_order_line_id',
      'l.product_id',
      'p.name as product_name',
      'p.sku',
      'l.description',
      trx.raw('l.quantity::text as quantity'),
      trx.raw('l.received_quantity::text as received_quantity'),
      trx.raw('(l.quantity - l.received_quantity)::text as remaining_quantity'),
      'l.unit',
      trx.raw('l.unit_cost::text as unit_cost'),
      'l.currency',
      trx.raw('l.tax_rate::text as tax_rate'),
      trx.raw('l.net_amount::text as net_amount'),
      trx.raw('l.tax_amount::text as tax_amount'),
      trx.raw('l.total_amount::text as total_amount'),
    );

/** The PO's lines, locked. @param {Trx} trx @param {string} poId */
export const lockLines = (trx, poId) =>
  trx('purchase_order_lines')
    .where({ purchase_order_id: poId })
    .forUpdate()
    .select(
      'id',
      'product_id',
      'description',
      trx.raw('quantity::text as quantity'),
      trx.raw('received_quantity::text as received_quantity'),
    );

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertLines = (trx, rows) => trx('purchase_order_lines').insert(rows);

/** @param {Trx} trx @param {string} poId */
export const deleteLines = (trx, poId) =>
  trx('purchase_order_lines').where({ purchase_order_id: poId }).del();

/** @param {Trx} trx @param {string} lineId @param {string} receivedQuantity */
export const setReceivedQuantity = (trx, lineId, receivedQuantity) =>
  trx('purchase_order_lines').where({ id: lineId }).update({ received_quantity: receivedQuantity });

// ---- Goods receipts -----------------------------------------------------------------------------

/** @param {Trx} trx @param {string} poId */
export const getReceiptsOfPo = (trx, poId) =>
  trx('goods_receipts as gr')
    .leftJoin('users as u', 'u.id', 'gr.received_by')
    .where('gr.purchase_order_id', poId)
    .orderBy('gr.created_at', 'desc')
    .select(
      'gr.id',
      'gr.number',
      trx.raw(`to_char(gr.received_date, 'YYYY-MM-DD') as received_date`),
      'gr.notes',
      'u.full_name as received_by_name',
      'gr.created_at',
    );

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertReceipt = async (trx, row) =>
  (await trx('goods_receipts').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertReceiptLine = async (trx, row) =>
  (await trx('goods_receipt_lines').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertMovement = (trx, row) => trx('stock_movements').insert(row);

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertSerials = (trx, rows) =>
  rows.length ? trx('stock_serials').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {{ page: number, pageSize: number }} q */
export async function listReceipts(trx, q) {
  const [{ n }] = await trx('goods_receipts').count('* as n');
  const rows = await trx('goods_receipts as gr')
    .join('purchase_orders as po', 'po.id', 'gr.purchase_order_id')
    .join('vendors as v', 'v.id', 'po.vendor_id')
    .leftJoin('users as u', 'u.id', 'gr.received_by')
    .select(
      'gr.id',
      'gr.number',
      'gr.purchase_order_id as purchaseOrderId',
      'po.number as purchaseOrderNumber',
      'v.name as vendorName',
      trx.raw(`to_char(gr.received_date, 'YYYY-MM-DD') as "receivedDate"`),
      'gr.notes',
      'u.full_name as receivedByName',
      'gr.created_at as createdAt',
    )
    .orderBy([
      { column: 'gr.created_at', order: 'desc' },
      { column: 'gr.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {string} id */
export const getReceipt = (trx, id) =>
  trx('goods_receipts as gr')
    .join('purchase_orders as po', 'po.id', 'gr.purchase_order_id')
    .join('vendors as v', 'v.id', 'po.vendor_id')
    .leftJoin('users as u', 'u.id', 'gr.received_by')
    .where('gr.id', id)
    .first(
      'gr.id',
      'gr.number',
      'gr.purchase_order_id',
      'po.number as purchase_order_number',
      'v.name as vendor_name',
      trx.raw(`to_char(gr.received_date, 'YYYY-MM-DD') as received_date`),
      'gr.notes',
      'u.full_name as received_by_name',
      'gr.created_at',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} receiptId */
export const getReceiptLines = (trx, receiptId) =>
  trx('goods_receipt_lines as gl')
    .leftJoin('products as p', 'p.id', 'gl.product_id')
    .where('gl.goods_receipt_id', receiptId)
    .select(
      'gl.id',
      'gl.purchase_order_line_id',
      'gl.product_id',
      'p.name as product_name',
      'p.sku',
      'gl.description',
      trx.raw('gl.quantity::text as quantity'),
    );

/** @param {Trx} trx @param {string[]} receiptLineIds */
export const getSerialsOfReceiptLines = (trx, receiptLineIds) =>
  receiptLineIds.length === 0
    ? Promise.resolve([])
    : trx('stock_serials')
        .whereIn('goods_receipt_line_id', receiptLineIds)
        .orderBy('serial_number')
        .select('goods_receipt_line_id', 'serial_number');
