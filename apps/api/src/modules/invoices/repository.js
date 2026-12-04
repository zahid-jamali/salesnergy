// @ts-check
// SQL for invoices, credit notes and tax lines (goal 19). Always called inside withTenant, so RLS keeps
// every query inside one company. Money and quantities are read as numeric::text and dates as
// YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** @param {Trx} trx @param {string} col */
const txt = (trx, col) => trx.raw(`${col}::text as ${col.split('.').pop()}`);
/** @param {Trx} trx @param {string} col */
const day = (trx, col) => trx.raw(`to_char(${col}, 'YYYY-MM-DD') as ${col.split('.').pop()}`);

// ---- Company, accounts, numbers -----------------------------------------------------------------

/** The company base currency, share-locked so it cannot change while a document posts. @param {Trx} trx @returns {Promise<string | null>} */
export const getBaseCurrency = async (trx) =>
  (await trx('company_profiles').forShare().first('base_currency'))?.base_currency ?? null;

/** @param {Trx} trx @param {'invoice' | 'credit_note'} docType @returns {Promise<string>} */
export const nextNumber = async (trx, docType) =>
  (await trx.raw('select next_document_number(?) as n', [docType])).rows[0].n;

/** Account ids by system key (receivable, sales, ...). @param {Trx} trx @param {string[]} keys */
export async function systemAccounts(trx, keys) {
  const rows = await trx('gl_accounts').whereIn('system_key', keys).select('id', 'system_key');
  return Object.fromEntries(rows.map((r) => [r.system_key, r.id]));
}

// ---- Sales orders and delivery notes ------------------------------------------------------------

/** The sales order, locked so invoices of one order are made one after the other. @param {Trx} trx @param {string} id */
export const lockOrder = (trx, id) =>
  trx('sales_orders')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'status', 'version', 'customer_id', 'currency', 'base_currency')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} orderId */
export const getOrderLines = (trx, orderId) =>
  trx('sales_order_lines')
    .where({ order_id: orderId })
    .orderBy('position')
    .select(
      'id',
      'product_id',
      'description',
      'unit',
      'currency',
      txt(trx, 'quantity'),
      txt(trx, 'unit_price'),
      txt(trx, 'discount_percent'),
      txt(trx, 'tax_rate'),
      txt(trx, 'gross_amount'),
    );

/**
 * Quantity and gross per sales order line on invoices of the order (not cancelled; with `postedOnly`,
 * posted ones only). @param {Trx} trx @param {string} orderId @param {boolean} [postedOnly]
 * @returns {Promise<Map<string, { q: string, gross: string }>>}
 */
export async function invoicedByLine(trx, orderId, postedOnly = false) {
  const qb = trx('invoice_lines as il')
    .join('invoices as i', 'i.id', 'il.invoice_id')
    .where('i.sales_order_id', orderId)
    .groupBy('il.sales_order_line_id')
    .select(
      'il.sales_order_line_id',
      trx.raw('sum(il.quantity)::text as q'),
      trx.raw('sum(il.gross_amount)::text as gross'),
    );
  if (postedOnly) qb.whereIn('i.status', ['posted', 'partially_paid', 'paid']);
  else qb.whereNot('i.status', 'cancelled');
  const rows = await qb;
  return new Map(rows.map((r) => [r.sales_order_line_id, { q: r.q, gross: r.gross }]));
}

/** @param {Trx} trx @param {string} id @param {number} version @param {string} status */
export const setOrderStatus = (trx, id, version, status) =>
  trx('sales_orders')
    .where({ id, version })
    .update({ status, version: version + 1, updated_at: trx.fn.now() });

/** The delivery note, locked (delivery notes lock before their sales order). @param {Trx} trx @param {string} id */
export const lockDeliveryNote = (trx, id) =>
  trx('delivery_notes')
    .where({ id })
    .forUpdate()
    .first('id', 'number', 'status', 'sales_order_id')
    .then((r) => r ?? null);

/** Net delivered quantity (sent - returned) per sales order line of one note. @param {Trx} trx @param {string} noteId */
export const deliveredLines = (trx, noteId) =>
  trx('delivery_note_lines')
    .where({ delivery_note_id: noteId })
    .groupBy('sales_order_line_id')
    .select('sales_order_line_id', trx.raw('sum(quantity - returned_quantity)::text as q'));

/** @param {Trx} trx @param {string} noteId */
export const noteInvoiced = async (trx, noteId) =>
  Boolean(
    await trx('invoices')
      .where({ delivery_note_id: noteId })
      .whereNot('status', 'cancelled')
      .first('id'),
  );

// ---- Invoices -----------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertInvoice = async (trx, row) =>
  (await trx('invoices').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertInvoiceLines = (trx, rows) => trx('invoice_lines').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockInvoice = (trx, id) =>
  trx('invoices')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'sales_order_id',
      'customer_id',
      'currency',
      'base_currency',
      day(trx, 'invoice_date'),
      day(trx, 'due_date'),
      txt(trx, 'net_total'),
      txt(trx, 'tax_total'),
      txt(trx, 'grand_total'),
      txt(trx, 'base_rate'),
    )
    .then((r) => r ?? null);

/**
 * Updates an invoice only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<number>}
 */
export const updateInvoice = (trx, id, version, patch) =>
  trx('invoices')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** @param {Trx} trx */
const invoiceFields = (trx) => [
  'i.id',
  'i.number',
  'i.status',
  'i.sales_order_id',
  'so.number as sales_order_number',
  'i.delivery_note_id',
  'dn.number as delivery_note_number',
  'i.customer_id',
  'c.name as customer_name',
  day(trx, 'i.invoice_date'),
  day(trx, 'i.due_date'),
  'i.notes',
  'i.currency',
  txt(trx, 'i.subtotal'),
  txt(trx, 'i.discount_total'),
  txt(trx, 'i.net_total'),
  txt(trx, 'i.tax_total'),
  txt(trx, 'i.grand_total'),
  'i.base_currency',
  txt(trx, 'i.base_rate'),
  txt(trx, 'i.base_net_total'),
  txt(trx, 'i.base_tax_total'),
  txt(trx, 'i.base_grand_total'),
  'i.journal_entry_id',
  'je.number as journal_number',
  'i.posted_at',
  'i.cancelled_at',
  'i.cancel_reason',
  'i.version',
  'i.created_at',
  'i.updated_at',
  trx.raw(
    `(select coalesce(sum(cn.grand_total), 0)::numeric(18,2)::text from credit_notes cn
      where cn.invoice_id = i.id and cn.status = 'posted') as credited_total`,
  ),
  // Goal 20: settled by posted receipts (in the invoice currency).
  trx.raw(
    `(select coalesce(sum(ra.amount), 0)::numeric(18,2)::text from receipt_allocations ra
      join receipts r on r.id = ra.receipt_id
      where ra.invoice_id = i.id and r.status = 'posted') as paid_total`,
  ),
];

/** @param {Trx} trx */
const invoicesJoined = (trx) =>
  trx('invoices as i')
    .join('sales_orders as so', 'so.id', 'i.sales_order_id')
    .join('customers as c', 'c.id', 'i.customer_id')
    .leftJoin('delivery_notes as dn', 'dn.id', 'i.delivery_note_id')
    .leftJoin('journal_entries as je', 'je.id', 'i.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getInvoice = (trx, id) =>
  invoicesJoined(trx)
    .where('i.id', id)
    .first(invoiceFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} invoiceId @param {{ lock?: boolean }} [opts] */
export function getInvoiceLines(trx, invoiceId, opts = {}) {
  const qb = trx('invoice_lines')
    .where({ invoice_id: invoiceId })
    .orderBy('position')
    .select(
      'id',
      'position',
      'sales_order_line_id',
      'product_id',
      'description',
      txt(trx, 'quantity'),
      txt(trx, 'credited_quantity'),
      'unit',
      txt(trx, 'unit_price'),
      'currency',
      txt(trx, 'discount_percent'),
      txt(trx, 'tax_rate'),
      txt(trx, 'gross_amount'),
      txt(trx, 'discount_amount'),
      txt(trx, 'net_amount'),
      txt(trx, 'tax_amount'),
      txt(trx, 'total_amount'),
    );
  if (opts.lock) qb.forUpdate();
  return qb;
}

/**
 * @param {Trx} trx
 * @param {{ search?: string, status: string, customerId?: string, salesOrderId?: string,
 *   page: number, pageSize: number }} q
 */
export async function listInvoices(trx, q) {
  const qb = invoicesJoined(trx);
  if (q.customerId) qb.where('i.customer_id', q.customerId);
  if (q.salesOrderId) qb.where('i.sales_order_id', q.salesOrderId);
  if (q.status !== 'all') qb.where('i.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('i.number', pattern)
        .orWhereILike('c.name', pattern)
        .orWhereILike('so.number', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(invoiceFields(trx))
    .orderBy([
      { column: 'i.created_at', order: 'desc' },
      { column: 'i.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/**
 * Gross already credited per invoice line by posted credit notes. @param {Trx} trx @param {string} invoiceId
 * @returns {Promise<Map<string, string>>}
 */
export async function creditedGrossByLine(trx, invoiceId) {
  const rows = await trx('credit_note_lines as l')
    .join('credit_notes as cn', 'cn.id', 'l.credit_note_id')
    .where({ 'cn.invoice_id': invoiceId, 'cn.status': 'posted' })
    .groupBy('l.invoice_line_id')
    .select('l.invoice_line_id', trx.raw('sum(l.gross_amount)::text as gross'));
  return new Map(rows.map((r) => [r.invoice_line_id, r.gross]));
}

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} amounts */
export const updateCreditNoteLine = (trx, id, amounts) =>
  trx('credit_note_lines').where({ id }).update(amounts);

/** @param {Trx} trx @param {string} id @param {string} credited */
export const setCreditedQuantity = (trx, id, credited) =>
  trx('invoice_lines').where({ id }).update({ credited_quantity: credited });

// ---- Credit notes -------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertCreditNote = async (trx, row) =>
  (await trx('credit_notes').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertCreditNoteLines = (trx, rows) => trx('credit_note_lines').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockCreditNote = (trx, id) =>
  trx('credit_notes')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'invoice_id',
      day(trx, 'credit_date'),
      txt(trx, 'net_total'),
      txt(trx, 'tax_total'),
      txt(trx, 'grand_total'),
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
export const updateCreditNote = (trx, id, version, patch) =>
  trx('credit_notes')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** @param {Trx} trx */
const creditNoteFields = (trx) => [
  'cn.id',
  'cn.number',
  'cn.status',
  'cn.invoice_id',
  'i.number as invoice_number',
  'cn.customer_id',
  'c.name as customer_name',
  day(trx, 'cn.credit_date'),
  'cn.reason',
  'cn.currency',
  txt(trx, 'cn.subtotal'),
  txt(trx, 'cn.discount_total'),
  txt(trx, 'cn.net_total'),
  txt(trx, 'cn.tax_total'),
  txt(trx, 'cn.grand_total'),
  'cn.base_currency',
  txt(trx, 'cn.base_rate'),
  txt(trx, 'cn.base_net_total'),
  txt(trx, 'cn.base_tax_total'),
  txt(trx, 'cn.base_grand_total'),
  'cn.journal_entry_id',
  'je.number as journal_number',
  'cn.posted_at',
  'cn.version',
  'cn.created_at',
  'cn.updated_at',
];

/** @param {Trx} trx */
const creditNotesJoined = (trx) =>
  trx('credit_notes as cn')
    .join('invoices as i', 'i.id', 'cn.invoice_id')
    .join('customers as c', 'c.id', 'cn.customer_id')
    .leftJoin('journal_entries as je', 'je.id', 'cn.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getCreditNote = (trx, id) =>
  creditNotesJoined(trx)
    .where('cn.id', id)
    .first(creditNoteFields(trx))
    .then((r) => r ?? null);

/** Credit notes of one invoice, oldest first. @param {Trx} trx @param {string} invoiceId */
export const creditNotesOfInvoice = (trx, invoiceId) =>
  creditNotesJoined(trx)
    .where('cn.invoice_id', invoiceId)
    .orderBy('cn.created_at')
    .select(creditNoteFields(trx));

/** @param {Trx} trx @param {string} creditNoteId */
export const getCreditNoteLines = (trx, creditNoteId) =>
  trx('credit_note_lines')
    .where({ credit_note_id: creditNoteId })
    .orderBy('position')
    .select(
      'id',
      'position',
      'invoice_line_id',
      'description',
      txt(trx, 'quantity'),
      'unit',
      txt(trx, 'unit_price'),
      txt(trx, 'discount_percent'),
      txt(trx, 'tax_rate'),
      txt(trx, 'gross_amount'),
      txt(trx, 'discount_amount'),
      txt(trx, 'net_amount'),
      txt(trx, 'tax_amount'),
      txt(trx, 'total_amount'),
    );

/**
 * @param {Trx} trx
 * @param {{ search?: string, status: string, invoiceId?: string, page: number, pageSize: number }} q
 */
export async function listCreditNotes(trx, q) {
  const qb = creditNotesJoined(trx);
  if (q.invoiceId) qb.where('cn.invoice_id', q.invoiceId);
  if (q.status !== 'all') qb.where('cn.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('cn.number', pattern)
        .orWhereILike('c.name', pattern)
        .orWhereILike('i.number', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(creditNoteFields(trx))
    .orderBy([
      { column: 'cn.created_at', order: 'desc' },
      { column: 'cn.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

// ---- Tax lines ----------------------------------------------------------------------------------

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertTaxLines = (trx, rows) =>
  rows.length ? trx('document_tax_lines').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {'invoice_id' | 'credit_note_id'} column @param {string} id */
export const getTaxLines = (trx, column, id) =>
  trx('document_tax_lines')
    .where({ [column]: id })
    .orderBy('tax_rate')
    .select(
      'kind',
      txt(trx, 'tax_rate'),
      txt(trx, 'taxable_amount'),
      txt(trx, 'tax_amount'),
      txt(trx, 'base_taxable_amount'),
      txt(trx, 'base_tax_amount'),
    );

/**
 * What is still open on an invoice (invoice currency): total, posted credit notes and posted receipt
 * allocations. Call with the invoice row locked. @param {Trx} trx @param {string} invoiceId
 * @returns {Promise<{ grand_total: string, credited_total: string, paid_total: string }>}
 */
export const invoiceSettled = (trx, invoiceId) =>
  trx('invoices as i')
    .where('i.id', invoiceId)
    .first(
      txt(trx, 'i.grand_total'),
      trx.raw(
        `(select coalesce(sum(cn.grand_total), 0)::numeric(18,2)::text from credit_notes cn
          where cn.invoice_id = i.id and cn.status = 'posted') as credited_total`,
      ),
      trx.raw(
        `(select coalesce(sum(ra.amount), 0)::numeric(18,2)::text from receipt_allocations ra
          join receipts r on r.id = ra.receipt_id
          where ra.invoice_id = i.id and r.status = 'posted') as paid_total`,
      ),
    );
