// @ts-check
// SQL for delivery notes, proof of delivery and returns (goal 18). Always called inside withTenant, so
// RLS keeps every query inside one company. Quantities are read as numeric::text and dates as
// YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

const NOTE_COLUMNS = [
  'dn.id',
  'dn.number',
  'dn.sales_order_id',
  'dn.status',
  'dn.delivery_address',
  'dn.driver_name',
  'dn.vehicle_no',
  'dn.notes',
  'dn.delivered_at',
  'dn.cancelled_at',
  'dn.cancel_reason',
  'dn.version',
  'dn.created_at',
  'dn.updated_at',
  'so.number as sales_order_number',
  'c.name as customer_name',
];

/** Today's date in Pakistan as YYYY-MM-DD. @param {Trx} trx @returns {Promise<string>} */
export const today = async (trx) =>
  (await trx.raw(`select (now() at time zone 'Asia/Karachi')::date::text as today`)).rows[0].today;

/** @param {Trx} trx @returns {Promise<string>} */
export const nextNumber = async (trx) =>
  (await trx.raw(`select next_document_number('delivery_note') as n`)).rows[0].n;

// ---- Delivery notes ---------------------------------------------------------------------------------

/**
 * One page of delivery notes (without receiver details, which only the detail shows).
 * @param {Trx} trx
 * @param {{ search?: string, status: string, salesOrderId?: string, page: number, pageSize: number }} q
 */
export async function listNotes(trx, q) {
  const base = trx('delivery_notes as dn')
    .join('sales_orders as so', 'so.id', 'dn.sales_order_id')
    .join('customers as c', 'c.id', 'so.customer_id');
  if (q.status !== 'all') base.where('dn.status', q.status);
  if (q.salesOrderId) base.where('dn.sales_order_id', q.salesOrderId);
  if (q.search) {
    const term = likeText(q.search);
    base.where((w) =>
      w.whereILike('dn.number', term).orWhereILike('so.number', term).orWhereILike('c.name', term),
    );
  }
  const [{ count }] = await base.clone().count('* as count');
  const rows = await base
    .clone()
    .select(...NOTE_COLUMNS, trx.raw('dn.delivery_date::text as delivery_date'))
    .orderBy([
      { column: 'dn.created_at', order: 'desc' },
      { column: 'dn.id', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(count) };
}

/** The full note with order number, customer and proof file name, or null. @param {Trx} trx @param {string} id */
export const getNote = (trx, id) =>
  trx('delivery_notes as dn')
    .join('sales_orders as so', 'so.id', 'dn.sales_order_id')
    .join('customers as c', 'c.id', 'so.customer_id')
    .leftJoin('tenant_files as f', 'f.id', 'dn.proof_file_id')
    .where('dn.id', id)
    .first(
      ...NOTE_COLUMNS,
      trx.raw('dn.delivery_date::text as delivery_date'),
      'dn.receiver_name',
      'dn.receiver_phone',
      'dn.proof_notes',
      'dn.proof_file_id',
      'f.original_name as proof_file_name',
    )
    .then((r) => r ?? null);

/** The note row, locked for this transaction, or null. @param {Trx} trx @param {string} id */
export const lockNote = (trx, id) =>
  trx('delivery_notes')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'sales_order_id',
      'status',
      'version',
      trx.raw('delivery_date::text as delivery_date'),
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertNote = async (trx, row) =>
  (await trx('delivery_notes').insert(row).returning('id'))[0].id;

/**
 * Changes a note at the expected version; returns how many rows changed (0 = someone else changed it).
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 */
export const updateNote = (trx, id, version, patch) =>
  trx('delivery_notes')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** Lines of a note with product name and SKU. @param {Trx} trx @param {string} noteId */
export const getNoteLines = (trx, noteId) =>
  trx('delivery_note_lines as l')
    .leftJoin('products as p', 'p.id', 'l.product_id')
    .where('l.delivery_note_id', noteId)
    .orderBy('l.id')
    .select(
      'l.id',
      'l.sales_order_line_id',
      'l.product_id',
      'l.description',
      'l.unit',
      trx.raw('l.quantity::text as quantity'),
      trx.raw('l.returned_quantity::text as returned_quantity'),
      'p.name as product_name',
      'p.sku',
    );

/** Lines of a note, locked. @param {Trx} trx @param {string} noteId */
export const lockNoteLines = (trx, noteId) =>
  trx('delivery_note_lines')
    .where({ delivery_note_id: noteId })
    .forUpdate()
    .select(
      'id',
      'product_id',
      'description',
      trx.raw('quantity::text as quantity'),
      trx.raw('returned_quantity::text as returned_quantity'),
    );

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertNoteLine = async (trx, row) =>
  (await trx('delivery_note_lines').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {string} lineId @param {string} returnedQuantity */
export const setReturnedQuantity = (trx, lineId, returnedQuantity) =>
  trx('delivery_note_lines').where({ id: lineId }).update({ returned_quantity: returnedQuantity });

/** Serial numbers on the given note lines. @param {Trx} trx @param {string[]} lineIds */
export const getLineSerials = (trx, lineIds) =>
  lineIds.length
    ? trx('delivery_note_serials')
        .whereIn('delivery_note_line_id', lineIds)
        .orderBy('serial_number')
        .select('id', 'delivery_note_line_id', 'stock_serial_id', 'serial_number', 'returned')
    : Promise.resolve([]);

/** Serials on a note line not yet returned, locked. @param {Trx} trx @param {string} lineId */
export const lockOpenLineSerials = (trx, lineId) =>
  trx('delivery_note_serials')
    .where({ delivery_note_line_id: lineId, returned: false })
    .forUpdate()
    .select('id', 'stock_serial_id', 'serial_number');

/** @param {Trx} trx @param {Array<Record<string, unknown>>} rows */
export const insertNoteSerials = (trx, rows) =>
  rows.length ? trx('delivery_note_serials').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {string[]} ids */
export const markNoteSerialsReturned = (trx, ids) =>
  ids.length
    ? trx('delivery_note_serials').whereIn('id', ids).update({ returned: true })
    : Promise.resolve();

/** Returns recorded on a note, newest first, with the person who recorded them. @param {Trx} trx @param {string} noteId */
export const getReturns = (trx, noteId) =>
  trx('delivery_returns as dr')
    .leftJoin('users as u', 'u.id', 'dr.created_by')
    .where('dr.delivery_note_id', noteId)
    .orderBy('dr.created_at', 'desc')
    .select(
      'dr.id',
      trx.raw('dr.return_date::text as return_date'),
      'dr.reason',
      'dr.created_at',
      'u.full_name as created_by_name',
    );

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertReturn = async (trx, row) =>
  (await trx('delivery_returns').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertReturnLine = (trx, row) => trx('delivery_return_lines').insert(row);

// ---- Sales orders -----------------------------------------------------------------------------------

/** The sales order, locked so deliveries of one order happen one after the other. @param {Trx} trx @param {string} id */
export const lockOrder = (trx, id) =>
  trx('sales_orders')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'status', 'version', 'delivery_address')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} orderId */
export const getOrderLines = (trx, orderId) =>
  trx('sales_order_lines')
    .where({ order_id: orderId })
    .select('id', 'product_id', 'description', 'unit', trx.raw('quantity::text as quantity'));

/**
 * Quantity sent and not returned per sales order line, over notes that are not cancelled.
 * @param {Trx} trx @param {string} orderId @returns {Promise<Map<string, string>>}
 */
export async function netDeliveredByLine(trx, orderId) {
  const rows = await trx('delivery_note_lines as dnl')
    .join('delivery_notes as dn', 'dn.id', 'dnl.delivery_note_id')
    .where('dn.sales_order_id', orderId)
    .whereNot('dn.status', 'cancelled')
    .groupBy('dnl.sales_order_line_id')
    .select(
      'dnl.sales_order_line_id',
      trx.raw('sum(dnl.quantity - dnl.returned_quantity)::text as net'),
    );
  return new Map(rows.map((r) => [r.sales_order_line_id, r.net]));
}

/** True when a purchase order that is not cancelled is linked to the sales order. @param {Trx} trx @param {string} orderId */
export const hasOpenPurchaseOrder = async (trx, orderId) =>
  Boolean(
    await trx('purchase_orders')
      .where({ sales_order_id: orderId })
      .whereNot('status', 'cancelled')
      .first('id'),
  );

/** @param {Trx} trx @param {string} id @param {number} version @param {string} status */
export const setOrderStatus = (trx, id, version, status) =>
  trx('sales_orders')
    .where({ id, version })
    .update({ status, version: version + 1, updated_at: trx.fn.now() });

// ---- Stock ------------------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertMovement = (trx, row) => trx('stock_movements').insert(row);

/** Products (of the given ids) that have serial numbers, so every unit needs one. @param {Trx} trx @param {string[]} productIds */
export async function serialTrackedProducts(trx, productIds) {
  if (!productIds.length) return new Set();
  const rows = await trx('stock_serials').whereIn('product_id', productIds).distinct('product_id');
  return new Set(rows.map((r) => r.product_id));
}

/**
 * In-stock serials of a product matching the given (capitalised) numbers, locked.
 * @param {Trx} trx @param {string} productId @param {string[]} serials
 */
export const lockInStockSerials = (trx, productId, serials) =>
  trx('stock_serials')
    .where({ product_id: productId, status: 'in_stock' })
    .whereIn(trx.raw('upper(btrim(serial_number))'), serials)
    .forUpdate()
    .select('id', 'serial_number');

/** @param {Trx} trx @param {string[]} ids @param {string} status */
export const setSerialStatus = (trx, ids, status) =>
  ids.length
    ? trx('stock_serials').whereIn('id', ids).update({ status, updated_at: trx.fn.now() })
    : Promise.resolve();

// ---- Files ------------------------------------------------------------------------------------------

/** @param {Trx} trx @param {string} id */
export const lockFile = (trx, id) =>
  trx('tenant_files')
    .where({ id })
    .forUpdate()
    .first('id', 'user_id', 'module', 'record_id', 'deleted_at')
    .then((r) => r ?? null);

/** True when another delivery note already uses this file as proof. @param {Trx} trx @param {string} fileId @param {string} noteId */
export const fileProvesOtherNote = async (trx, fileId, noteId) =>
  Boolean(
    await trx('delivery_notes')
      .where({ proof_file_id: fileId })
      .whereNot({ id: noteId })
      .first('id'),
  );

/** A proof file is private: it is seen through delivery note access (or the uploader's file scope). @param {Trx} trx @param {string} fileId @param {string} noteId */
export const tagFileForNote = (trx, fileId, noteId) =>
  trx('tenant_files')
    .where({ id: fileId })
    .update({ module: 'delivery_note', record_id: noteId, visibility: 'private' });
