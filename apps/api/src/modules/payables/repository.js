// @ts-check
// SQL for vendor bills, vendor payments and expenses (goal 20 part 2). Always called inside withTenant,
// so RLS keeps every query inside one company. Money and quantities are read as numeric::text and dates
// as YYYY-MM-DD text, never as JavaScript numbers. Lines are read at their document's lines_revision.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
/** @param {Trx} trx @param {string} col @param {string} [as] */
const txt = (trx, col, as) => trx.raw(`${col}::text as ${as ?? col.split('.').pop()}`);
/** @param {Trx} trx @param {string} col */
const day = (trx, col) => trx.raw(`to_char(${col}, 'YYYY-MM-DD') as ${col.split('.').pop()}`);

/** Bills whose payments count: posted vendor payments only. */
const PAID_SQL = (/** @type {string} */ billRef) => `
  (select coalesce(sum(va.amount), 0) from vendor_payment_allocations va
    join vendor_payments vp on vp.id = va.vendor_payment_id
    where va.bill_id = ${billRef} and vp.status = 'posted')::numeric(18,2)`;

// ---- Company, accounts, numbers, files -----------------------------------------------------------

/** The company base currency, share-locked so it cannot change while a document posts. @param {Trx} trx */
export const getBaseCurrency = async (trx) =>
  /** @type {string | null} */ (
    (await trx('company_profiles').forShare().first('base_currency'))?.base_currency?.trim() ?? null
  );

/** The company approval limit (base currency) or null for none. @param {Trx} trx */
export const getApprovalLimit = async (trx) =>
  /** @type {string | null} */ (
    (await trx('purchase_settings').forShare().first(txt(trx, 'approval_limit')))?.approval_limit ??
      null
  );

/** @param {Trx} trx @param {'bill' | 'vendor_payment' | 'expense'} docType @returns {Promise<string>} */
export const nextNumber = async (trx, docType) =>
  (await trx.raw('select next_document_number(?) as n', [docType])).rows[0].n;

/** Account ids by system key. @param {Trx} trx @param {string[]} keys @returns {Promise<Record<string, string>>} */
export async function systemAccounts(trx, keys) {
  const rows = await trx('gl_accounts').whereIn('system_key', keys).select('id', 'system_key');
  return Object.fromEntries(rows.map((r) => [r.system_key, r.id]));
}

/** GL accounts by id, share-locked. @param {Trx} trx @param {string[]} ids */
export const getAccounts = (trx, ids) =>
  trx('gl_accounts')
    .whereIn('id', [...new Set(ids)])
    .forShare()
    .select('id', 'code', 'name', 'type', 'system_key', 'is_money_account', 'is_active');

/** @param {Trx} trx @param {string} id */
export const lockFile = (trx, id) =>
  trx('tenant_files')
    .where({ id })
    .forUpdate()
    .first('id', 'user_id', 'module', 'record_id', 'deleted_at')
    .then((r) => r ?? null);

/** True when another expense already uses this file. @param {Trx} trx @param {string} fileId @param {string | null} expenseId */
export const fileOfOtherExpense = async (trx, fileId, expenseId) =>
  Boolean(
    await trx('expenses')
      .where({ receipt_file_id: fileId })
      .modify((q) => {
        if (expenseId) q.whereNot({ id: expenseId });
      })
      .first('id'),
  );

/** An expense receipt is private: seen through expense access (or the uploader's file scope). @param {Trx} trx @param {string} fileId @param {string} expenseId */
export const tagFileForExpense = (trx, fileId, expenseId) =>
  trx('tenant_files')
    .where({ id: fileId })
    .update({ module: 'expense', record_id: expenseId, visibility: 'private' });

// ---- Vendors, purchase orders, goods receipts ----------------------------------------------------

/** @param {Trx} trx @param {string} id */
export const getVendor = (trx, id) =>
  trx('vendors')
    .where({ id })
    .first('id', 'name', 'status')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id */
export const getPurchaseOrder = (trx, id) =>
  trx('purchase_orders')
    .where({ id })
    .first('id', 'number', 'vendor_id', 'status')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id */
export const getGoodsReceipt = (trx, id) =>
  trx('goods_receipts')
    .where({ id })
    .first('id', 'number', 'purchase_order_id')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string[]} ids */
export const getGoodsReceiptLines = (trx, ids) =>
  trx('goods_receipt_lines')
    .whereIn('id', [...new Set(ids)])
    .select('id', 'goods_receipt_id', 'purchase_order_line_id', txt(trx, 'quantity'));

/**
 * PO lines locked in id order (so two bills lock them the same way round) with what is received.
 * @param {Trx} trx @param {string[]} ids
 */
export async function lockPoLines(trx, ids) {
  const sorted = [...new Set(ids)].sort();
  if (!sorted.length) return [];
  return trx('purchase_order_lines')
    .whereIn('id', sorted)
    .orderBy('id')
    .forUpdate()
    .select('id', 'purchase_order_id', 'description', txt(trx, 'received_quantity'));
}

/**
 * Quantity already billed per PO line and per GRN line by bills that are not void, at their current
 * lines revision, leaving out one bill (the one being edited).
 * @param {Trx} trx @param {string[]} poLineIds @param {string | null} exceptBillId
 */
export async function billedQuantities(trx, poLineIds, exceptBillId) {
  if (!poLineIds.length) return { byPoLine: new Map(), byGrLine: new Map() };
  const rows = await trx('bill_lines as l')
    .join('bills as b', function joinCurrent() {
      this.on('b.id', 'l.bill_id').andOn('b.lines_revision', 'l.revision');
    })
    .whereIn('l.purchase_order_line_id', poLineIds)
    .whereNot('b.status', 'void')
    .modify((q) => {
      if (exceptBillId) q.whereNot('b.id', exceptBillId);
    })
    .select('l.purchase_order_line_id', 'l.goods_receipt_line_id', txt(trx, 'l.quantity'));
  /** @type {Map<string, string[]>} */
  const byPoLine = new Map();
  /** @type {Map<string, string[]>} */
  const byGrLine = new Map();
  for (const r of rows) {
    byPoLine.set(r.purchase_order_line_id, [
      ...(byPoLine.get(r.purchase_order_line_id) ?? []),
      r.quantity,
    ]);
    if (r.goods_receipt_line_id) {
      byGrLine.set(r.goods_receipt_line_id, [
        ...(byGrLine.get(r.goods_receipt_line_id) ?? []),
        r.quantity,
      ]);
    }
  }
  return { byPoLine, byGrLine };
}

// ---- Bills ----------------------------------------------------------------------------------------

/** @param {Trx} trx */
const billFields = (trx) => [
  'b.id',
  'b.number',
  'b.status',
  'b.vendor_id',
  'v.name as vendor_name',
  'b.vendor_bill_number',
  'b.purchase_order_id',
  'po.number as purchase_order_number',
  'b.goods_receipt_id',
  'gr.number as goods_receipt_number',
  day(trx, 'b.bill_date'),
  day(trx, 'b.due_date'),
  'b.currency',
  txt(trx, 'b.subtotal'),
  txt(trx, 'b.tax_total'),
  txt(trx, 'b.grand_total'),
  trx.raw(`${PAID_SQL('b.id')}::text as paid_total`),
  'b.notes',
  'b.lines_revision',
  'b.submitted_by',
  'b.submitted_at',
  'b.approved_by',
  'b.approved_at',
  'b.journal_entry_id',
  'je.number as journal_number',
  'b.posted_at',
  'b.voided_at',
  'b.void_reason',
  'b.version',
  'b.created_by',
  'b.updated_by',
  'b.created_at',
  'b.updated_at',
];

/** @param {Trx} trx */
const billsJoined = (trx) =>
  trx('bills as b')
    .join('vendors as v', 'v.id', 'b.vendor_id')
    .leftJoin('purchase_orders as po', 'po.id', 'b.purchase_order_id')
    .leftJoin('goods_receipts as gr', 'gr.id', 'b.goods_receipt_id')
    .leftJoin('journal_entries as je', 'je.id', 'b.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getBill = (trx, id) =>
  billsJoined(trx)
    .where('b.id', id)
    .first(billFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} billId @param {number} revision */
export const getBillLines = (trx, billId, revision) =>
  trx('bill_lines as l')
    .join('gl_accounts as a', 'a.id', 'l.account_id')
    .where({ 'l.bill_id': billId, 'l.revision': revision })
    .select(
      'l.id',
      'l.position',
      'l.description',
      'l.account_id',
      'a.code as account_code',
      'a.name as account_name',
      txt(trx, 'l.quantity'),
      txt(trx, 'l.unit_price'),
      txt(trx, 'l.tax_rate'),
      txt(trx, 'l.net_amount'),
      txt(trx, 'l.tax_amount'),
      txt(trx, 'l.total_amount'),
      'l.purchase_order_line_id',
      'l.goods_receipt_line_id',
    )
    .orderBy('l.position');

/** Payments (any status) that settle a bill. @param {Trx} trx @param {string} billId */
export const paymentsOfBill = (trx, billId) =>
  trx('vendor_payment_allocations as va')
    .join('vendor_payments as vp', 'vp.id', 'va.vendor_payment_id')
    .where('va.bill_id', billId)
    .select(
      'vp.id',
      'vp.number',
      'vp.status',
      day(trx, 'vp.payment_date'),
      txt(trx, 'va.amount'),
      txt(trx, 'va.withholding_amount'),
    )
    .orderBy('vp.number');

/** @param {Trx} trx @param {{ search?: string, status: string, vendorId?: string, page: number, pageSize: number }} q */
export async function listBills(trx, q) {
  const qb = billsJoined(trx);
  if (q.vendorId) qb.where('b.vendor_id', q.vendorId);
  if (q.status !== 'all') qb.where('b.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('b.number', pattern)
        .orWhereILike('b.vendor_bill_number', pattern)
        .orWhereILike('v.name', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(billFields(trx))
    .orderBy([
      { column: 'b.bill_date', order: 'desc' },
      { column: 'b.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertBill = async (trx, row) =>
  (await trx('bills').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertBillLines = (trx, rows) => trx('bill_lines').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockBill = (trx, id) =>
  trx('bills')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'vendor_id',
      'vendor_bill_number',
      'purchase_order_id',
      'goods_receipt_id',
      'currency',
      day(trx, 'bill_date'),
      txt(trx, 'grand_total'),
      'lines_revision',
      'journal_entry_id',
      'created_by',
      'updated_by',
      'submitted_by',
    )
    .then((r) => r ?? null);

/**
 * Bills locked in id order with what is paid on them by posted payments.
 * @param {Trx} trx @param {string[]} ids
 */
export async function lockBills(trx, ids) {
  const sorted = [...new Set(ids)].sort();
  if (!sorted.length) return [];
  await trx('bills').whereIn('id', sorted).orderBy('id').forUpdate().select('id');
  return trx('bills as b')
    .whereIn('b.id', sorted)
    .select(
      'b.id',
      'b.number',
      'b.status',
      'b.version',
      'b.vendor_id',
      'b.currency',
      txt(trx, 'b.grand_total'),
      trx.raw(`${PAID_SQL('b.id')}::text as paid_total`),
    );
}

/** Posted bills of a vendor with something still open, oldest first. @param {Trx} trx @param {string} vendorId */
export const openBills = (trx, vendorId) =>
  trx('bills as b')
    .where('b.vendor_id', vendorId)
    .whereIn('b.status', ['posted', 'partially_paid'])
    .whereRaw(`b.grand_total - ${PAID_SQL('b.id')} > 0`)
    .select(
      'b.id',
      'b.number',
      'b.vendor_bill_number',
      'b.status',
      day(trx, 'b.bill_date'),
      day(trx, 'b.due_date'),
      'b.currency',
      txt(trx, 'b.grand_total'),
      trx.raw(`${PAID_SQL('b.id')}::text as paid_total`),
      'b.version',
    )
    .orderBy([
      { column: 'b.bill_date', order: 'asc' },
      { column: 'b.number', order: 'asc' },
    ]);

/**
 * Updates a bill only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<number>}
 */
export const updateBill = (trx, id, version, patch) =>
  trx('bills')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

/** True when a posted payment settles part of this bill. @param {Trx} trx @param {string} billId */
export const billHasPostedPayments = async (trx, billId) =>
  Boolean(
    await trx('vendor_payment_allocations as va')
      .join('vendor_payments as vp', 'vp.id', 'va.vendor_payment_id')
      .where({ 'va.bill_id': billId, 'vp.status': 'posted' })
      .first('va.id'),
  );

// ---- Vendor payments ------------------------------------------------------------------------------

/** @param {Trx} trx */
const paymentFields = (trx) => [
  'p.id',
  'p.number',
  'p.status',
  'p.vendor_id',
  'v.name as vendor_name',
  day(trx, 'p.payment_date'),
  'p.money_account_id',
  'a.code as money_account_code',
  'a.name as money_account_name',
  'a.money_kind',
  'p.method',
  'p.currency',
  txt(trx, 'p.amount'),
  'p.reference',
  'p.notes',
  'p.cheque_number',
  'p.cheque_bank',
  day(trx, 'p.cheque_date'),
  'p.journal_entry_id',
  'je.number as journal_number',
  'p.posted_at',
  'p.voided_at',
  'p.void_reason',
  'p.version',
  'p.created_by',
  'p.created_at',
  'p.updated_at',
  trx.raw(
    `(select coalesce(sum(va.amount), 0)::numeric(18,2)::text from vendor_payment_allocations va
      where va.vendor_payment_id = p.id) as allocated_total`,
  ),
  trx.raw(
    `(select coalesce(sum(va.withholding_amount), 0)::numeric(18,2)::text from vendor_payment_allocations va
      where va.vendor_payment_id = p.id) as withholding_total`,
  ),
];

/** @param {Trx} trx */
const paymentsJoined = (trx) =>
  trx('vendor_payments as p')
    .join('vendors as v', 'v.id', 'p.vendor_id')
    .join('gl_accounts as a', 'a.id', 'p.money_account_id')
    .leftJoin('journal_entries as je', 'je.id', 'p.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getPayment = (trx, id) =>
  paymentsJoined(trx)
    .where('p.id', id)
    .first(paymentFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} paymentId */
export const getPaymentAllocations = (trx, paymentId) =>
  trx('vendor_payment_allocations as va')
    .join('bills as b', 'b.id', 'va.bill_id')
    .where('va.vendor_payment_id', paymentId)
    .select(
      'va.id',
      'va.bill_id',
      'b.number as bill_number',
      'b.vendor_bill_number',
      txt(trx, 'va.amount'),
      txt(trx, 'va.withholding_amount'),
    )
    .orderBy('b.number');

/** @param {Trx} trx @param {{ search?: string, status: string, vendorId?: string, page: number, pageSize: number }} q */
export async function listPayments(trx, q) {
  const qb = paymentsJoined(trx);
  if (q.vendorId) qb.where('p.vendor_id', q.vendorId);
  if (q.status !== 'all') qb.where('p.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('p.number', pattern)
        .orWhereILike('v.name', pattern)
        .orWhereILike('p.reference', pattern)
        .orWhereILike('p.cheque_number', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(paymentFields(trx))
    .orderBy([
      { column: 'p.payment_date', order: 'desc' },
      { column: 'p.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertPayment = async (trx, row) =>
  (await trx('vendor_payments').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertPaymentAllocations = (trx, rows) =>
  trx('vendor_payment_allocations').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockPayment = (trx, id) =>
  trx('vendor_payments')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'vendor_id',
      'money_account_id',
      'method',
      'currency',
      txt(trx, 'amount'),
      day(trx, 'payment_date'),
      'journal_entry_id',
    )
    .then((r) => r ?? null);

/** Allocations of a payment (raw, for posting). @param {Trx} trx @param {string} paymentId */
export const allocationsForPosting = (trx, paymentId) =>
  trx('vendor_payment_allocations')
    .where({ vendor_payment_id: paymentId })
    .select('id', 'bill_id', txt(trx, 'amount'), txt(trx, 'withholding_amount'));

/** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
export const updatePayment = (trx, id, version, patch) =>
  trx('vendor_payments')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

// ---- Expenses -------------------------------------------------------------------------------------

/** @param {Trx} trx */
const expenseFields = (trx) => [
  'e.id',
  'e.number',
  'e.status',
  day(trx, 'e.expense_date'),
  'e.money_account_id',
  'a.code as money_account_code',
  'a.name as money_account_name',
  'a.money_kind',
  'e.payee',
  'e.reference',
  'e.notes',
  'e.receipt_file_id',
  'f.original_name as receipt_file_name',
  'e.currency',
  txt(trx, 'e.subtotal'),
  txt(trx, 'e.tax_total'),
  txt(trx, 'e.grand_total'),
  'e.lines_revision',
  'e.submitted_by',
  'e.submitted_at',
  'e.approved_by',
  'e.approved_at',
  'e.journal_entry_id',
  'je.number as journal_number',
  'e.posted_at',
  'e.voided_at',
  'e.void_reason',
  'e.version',
  'e.created_by',
  'e.updated_by',
  'e.created_at',
  'e.updated_at',
];

/** @param {Trx} trx */
const expensesJoined = (trx) =>
  trx('expenses as e')
    .join('gl_accounts as a', 'a.id', 'e.money_account_id')
    .leftJoin('tenant_files as f', 'f.id', 'e.receipt_file_id')
    .leftJoin('journal_entries as je', 'je.id', 'e.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getExpense = (trx, id) =>
  expensesJoined(trx)
    .where('e.id', id)
    .first(expenseFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} expenseId @param {number} revision */
export const getExpenseLines = (trx, expenseId, revision) =>
  trx('expense_lines as l')
    .join('gl_accounts as a', 'a.id', 'l.account_id')
    .where({ 'l.expense_id': expenseId, 'l.revision': revision })
    .select(
      'l.id',
      'l.position',
      'l.account_id',
      'a.code as account_code',
      'a.name as account_name',
      'l.description',
      txt(trx, 'l.amount'),
      txt(trx, 'l.tax_rate'),
      txt(trx, 'l.tax_amount'),
      txt(trx, 'l.total_amount'),
    )
    .orderBy('l.position');

/** @param {Trx} trx @param {{ search?: string, status: string, moneyAccountId?: string, page: number, pageSize: number }} q */
export async function listExpenses(trx, q) {
  const qb = expensesJoined(trx);
  if (q.moneyAccountId) qb.where('e.money_account_id', q.moneyAccountId);
  if (q.status !== 'all') qb.where('e.status', q.status);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('e.number', pattern)
        .orWhereILike('e.payee', pattern)
        .orWhereILike('e.reference', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(expenseFields(trx))
    .orderBy([
      { column: 'e.expense_date', order: 'desc' },
      { column: 'e.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertExpense = async (trx, row) =>
  (await trx('expenses').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertExpenseLines = (trx, rows) => trx('expense_lines').insert(rows);

/** @param {Trx} trx @param {string} id */
export const lockExpense = (trx, id) =>
  trx('expenses')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'money_account_id',
      'currency',
      'payee',
      day(trx, 'expense_date'),
      txt(trx, 'grand_total'),
      'lines_revision',
      'receipt_file_id',
      'journal_entry_id',
      'created_by',
      'updated_by',
      'submitted_by',
    )
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
export const updateExpense = (trx, id, version, patch) =>
  trx('expenses')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });
