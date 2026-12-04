// @ts-check
// SQL for receipts, cheques, money accounts and money transfers (goal 20 part 1). Always called inside
// withTenant, so RLS keeps every query inside one company. Money is read as numeric::text and dates as
// YYYY-MM-DD text, never as JavaScript numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** @param {Trx} trx @param {string} col */
const txt = (trx, col) => trx.raw(`${col}::text as ${col.split('.').pop()}`);
/** @param {Trx} trx @param {string} col */
const day = (trx, col) => trx.raw(`to_char(${col}, 'YYYY-MM-DD') as ${col.split('.').pop()}`);

// ---- Company, accounts, numbers -----------------------------------------------------------------

/** The company base currency, share-locked so it cannot change while a document posts. @param {Trx} trx */
export const getBaseCurrency = async (trx) =>
  /** @type {string | null} */ (
    (await trx('company_profiles').forShare().first('base_currency'))?.base_currency?.trim() ?? null
  );

/** @param {Trx} trx @returns {Promise<string>} */
export const nextReceiptNumber = async (trx) =>
  (await trx.raw("select next_document_number('receipt') as n")).rows[0].n;

/** Account ids by system key. @param {Trx} trx @param {string[]} keys @returns {Promise<Record<string, string>>} */
export async function systemAccounts(trx, keys) {
  const rows = await trx('gl_accounts').whereIn('system_key', keys).select('id', 'system_key');
  return Object.fromEntries(rows.map((r) => [r.system_key, r.id]));
}

/** Active money accounts with their ledger balance. @param {Trx} trx */
export const listMoneyAccounts = (trx) =>
  trx('gl_accounts as a')
    .where({ 'a.is_money_account': true, 'a.is_active': true })
    .select(
      'a.id',
      'a.code',
      'a.name',
      'a.money_kind',
      'a.system_key',
      trx.raw(
        `(select coalesce(sum(l.debit - l.credit), 0)::numeric(18,2)::text from journal_lines l
          where l.account_id = a.id) as balance`,
      ),
    )
    .orderBy('a.code');

// ---- Customers and invoices ---------------------------------------------------------------------

/** @param {Trx} trx @param {string} id */
export const getCustomer = (trx, id) =>
  trx('customers')
    .where({ id })
    .first('id', 'name', 'status')
    .then((r) => r ?? null);

/** Invoice-currency amounts of an invoice still open, from posted credit notes and posted receipts. */
const OPEN_FIELDS = `
  (select coalesce(sum(cn.grand_total), 0) from credit_notes cn
    where cn.invoice_id = i.id and cn.status = 'posted')::numeric(18,2)::text as credited_total,
  (select coalesce(sum(cn.base_grand_total), 0) from credit_notes cn
    where cn.invoice_id = i.id and cn.status = 'posted')::numeric(18,2)::text as base_credited_total,
  (select coalesce(sum(ra.amount), 0) from receipt_allocations ra join receipts r on r.id = ra.receipt_id
    where ra.invoice_id = i.id and r.status = 'posted')::numeric(18,2)::text as paid_total,
  (select coalesce(sum(ra.base_carrying_amount), 0) from receipt_allocations ra join receipts r on r.id = ra.receipt_id
    where ra.invoice_id = i.id and r.status = 'posted')::numeric(18,2)::text as base_paid_total`;

/** @param {Trx} trx */
const invoiceOpenFields = (trx) => [
  'i.id',
  'i.number',
  'i.status',
  'i.version',
  'i.customer_id',
  'i.currency',
  day(trx, 'i.invoice_date'),
  day(trx, 'i.due_date'),
  txt(trx, 'i.grand_total'),
  txt(trx, 'i.base_rate'),
  txt(trx, 'i.base_grand_total'),
  trx.raw(OPEN_FIELDS),
];

/**
 * Invoices locked in id order (so two receipts lock them the same way round), with their open
 * amounts. @param {Trx} trx @param {string[]} ids
 */
export async function lockInvoices(trx, ids) {
  const sorted = [...new Set(ids)].sort();
  if (!sorted.length) return [];
  await trx('invoices').whereIn('id', sorted).orderBy('id').forUpdate().select('id');
  return trx('invoices as i').whereIn('i.id', sorted).select(invoiceOpenFields(trx));
}

/** Posted invoices of a customer with something still open, oldest first. @param {Trx} trx @param {string} customerId */
export const openInvoices = (trx, customerId) =>
  trx
    .select('*')
    .from(
      trx('invoices as i')
        .where('i.customer_id', customerId)
        .whereIn('i.status', ['posted', 'partially_paid'])
        .select(invoiceOpenFields(trx))
        .as('x'),
    )
    .whereRaw('grand_total::numeric - credited_total::numeric - paid_total::numeric > 0')
    .orderBy([
      { column: 'invoice_date', order: 'asc' },
      { column: 'number', order: 'asc' },
    ]);

/**
 * Sets an invoice's payment status with a version bump. @param {Trx} trx @param {string} id
 * @param {number} version @param {string} status @returns {Promise<number>}
 */
export const setInvoiceStatus = (trx, id, version, status) =>
  trx('invoices')
    .where({ id, version })
    .update({ status, version: version + 1, updated_at: trx.fn.now() });

// ---- Receipts -----------------------------------------------------------------------------------

/** @param {Trx} trx */
const receiptFields = (trx) => [
  'r.id',
  'r.number',
  'r.status',
  'r.customer_id',
  'c.name as customer_name',
  day(trx, 'r.receipt_date'),
  'r.money_account_id',
  'a.code as money_account_code',
  'a.name as money_account_name',
  'a.money_kind',
  'r.method',
  'r.currency',
  txt(trx, 'r.amount'),
  txt(trx, 'r.unallocated_amount'),
  'r.reference',
  'r.notes',
  'r.cheque_number',
  'r.cheque_bank',
  day(trx, 'r.cheque_date'),
  'r.cheque_status',
  day(trx, 'r.cleared_date'),
  'r.clearing_journal_id',
  'r.journal_entry_id',
  'je.number as journal_number',
  'r.posted_at',
  'r.voided_at',
  'r.void_reason',
  'r.bounced_at',
  'r.bounce_reason',
  'r.version',
  'r.created_at',
  'r.updated_at',
  trx.raw(
    `(select coalesce(sum(ra.base_amount - ra.withholding_amount), 0)::numeric(18,2)::text
      from receipt_allocations ra where ra.receipt_id = r.id) as allocated_total`,
  ),
  trx.raw(
    `(select coalesce(sum(ra.withholding_amount), 0)::numeric(18,2)::text
      from receipt_allocations ra where ra.receipt_id = r.id) as withholding_total`,
  ),
];

/** @param {Trx} trx */
const receiptsJoined = (trx) =>
  trx('receipts as r')
    .join('customers as c', 'c.id', 'r.customer_id')
    .join('gl_accounts as a', 'a.id', 'r.money_account_id')
    .leftJoin('journal_entries as je', 'je.id', 'r.journal_entry_id');

/** @param {Trx} trx @param {string} id */
export const getReceipt = (trx, id) =>
  receiptsJoined(trx)
    .where('r.id', id)
    .first(receiptFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} receiptId */
export const getAllocations = (trx, receiptId) =>
  trx('receipt_allocations as ra')
    .join('invoices as i', 'i.id', 'ra.invoice_id')
    .where('ra.receipt_id', receiptId)
    .select(
      'ra.id',
      'ra.invoice_id',
      'i.number as invoice_number',
      'ra.currency',
      txt(trx, 'ra.amount'),
      txt(trx, 'ra.rate'),
      txt(trx, 'ra.base_amount'),
      txt(trx, 'ra.withholding_amount'),
      txt(trx, 'ra.base_carrying_amount'),
      txt(trx, 'ra.exchange_difference'),
    )
    .orderBy('i.number');

/**
 * @param {Trx} trx
 * @param {{ search?: string, status: string, chequeStatus: string, customerId?: string, page: number, pageSize: number }} q
 */
export async function listReceipts(trx, q) {
  const qb = receiptsJoined(trx);
  if (q.customerId) qb.where('r.customer_id', q.customerId);
  if (q.status !== 'all') qb.where('r.status', q.status);
  if (q.chequeStatus !== 'all') qb.where('r.cheque_status', q.chequeStatus);
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('r.number', pattern)
        .orWhereILike('c.name', pattern)
        .orWhereILike('r.reference', pattern)
        .orWhereILike('r.cheque_number', pattern);
    });
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(receiptFields(trx))
    .orderBy([
      { column: 'r.receipt_date', order: 'desc' },
      { column: 'r.number', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row @returns {Promise<string>} */
export const insertReceipt = async (trx, row) =>
  (await trx('receipts').insert(row).returning('id'))[0].id;

/** @param {Trx} trx @param {Record<string, unknown>[]} rows */
export const insertAllocations = (trx, rows) =>
  rows.length ? trx('receipt_allocations').insert(rows) : Promise.resolve();

/** @param {Trx} trx @param {string} id */
export const lockReceipt = (trx, id) =>
  trx('receipts')
    .where({ id })
    .forUpdate()
    .first(
      'id',
      'number',
      'status',
      'version',
      'customer_id',
      'money_account_id',
      'method',
      'currency',
      txt(trx, 'amount'),
      day(trx, 'receipt_date'),
      day(trx, 'cheque_date'),
      'cheque_status',
      'journal_entry_id',
      'clearing_journal_id',
    )
    .then((r) => r ?? null);

/** Allocations of a receipt (raw, for posting). @param {Trx} trx @param {string} receiptId */
export const allocationsForPosting = (trx, receiptId) =>
  trx('receipt_allocations')
    .where({ receipt_id: receiptId })
    .select(
      'id',
      'invoice_id',
      'currency',
      txt(trx, 'amount'),
      txt(trx, 'rate'),
      txt(trx, 'base_amount'),
      txt(trx, 'withholding_amount'),
    );

/** @param {Trx} trx @param {string} id @param {{ carrying: string, difference: string }} v */
export const setAllocationResult = (trx, id, v) =>
  trx('receipt_allocations')
    .where({ id })
    .update({ base_carrying_amount: v.carrying, exchange_difference: v.difference });

/**
 * Updates a receipt only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<number>}
 */
export const updateReceipt = (trx, id, version, patch) =>
  trx('receipts')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });

// ---- Money transfers ----------------------------------------------------------------------------

/** @param {Trx} trx */
const transferFields = (trx) => [
  't.id',
  day(trx, 't.transfer_date'),
  't.from_account_id',
  'fa.code as from_account_code',
  'fa.name as from_account_name',
  't.to_account_id',
  'ta.code as to_account_code',
  'ta.name as to_account_name',
  't.currency',
  txt(trx, 't.amount'),
  't.memo',
  't.journal_entry_id',
  'je.number as journal_number',
  't.created_by',
  't.created_at',
];

/** @param {Trx} trx */
const transfersJoined = (trx) =>
  trx('money_transfers as t')
    .join('gl_accounts as fa', 'fa.id', 't.from_account_id')
    .join('gl_accounts as ta', 'ta.id', 't.to_account_id')
    .join('journal_entries as je', 'je.id', 't.journal_entry_id');

/** @param {Trx} trx @param {{ id?: string, requestKey?: string }} by */
export const getTransfer = (trx, by) =>
  transfersJoined(trx)
    .where(by.id ? { 't.id': by.id } : { 't.request_key': by.requestKey })
    .first(transferFields(trx))
    .then((r) => r ?? null);

/** @param {Trx} trx @param {{ accountId?: string, page: number, pageSize: number }} q */
export async function listTransfers(trx, q) {
  const qb = transfersJoined(trx);
  if (q.accountId) {
    const accountId = q.accountId;
    qb.where((w) => w.where('t.from_account_id', accountId).orWhere('t.to_account_id', accountId));
  }
  const [{ n }] = await qb.clone().clearSelect().count('* as n');
  const rows = await qb
    .select(transferFields(trx))
    .orderBy([
      { column: 't.transfer_date', order: 'desc' },
      { column: 't.created_at', order: 'desc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertTransfer = (trx, row) => trx('money_transfers').insert(row);
