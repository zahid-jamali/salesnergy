// @ts-check
// Customer receipts, cheques, money accounts and money transfers (goal 20 part 1).
// Contract: docs/planning/goal-20-plan.md decisions 1-4, 8 and 10.
// Rules:
// - Finance is company-wide: finance.receipt.view / finance.receipt.manage are unscoped (checked by the
//   routes, with the finance package feature and requireWritable on writes).
// - A receipt is made as a draft, then posted. Its allocations settle that customer's posted invoices,
//   never more than an invoice's open amount (total - posted credit notes - posted receipts): checked
//   on create, and again on post under the invoice row locks (taken in id order), so two receipts can
//   never over-settle an invoice.
// - Posting writes one journal through postEntry: Dr money account (Cheques in Hand for cheques) =
//   amount, Dr Withholding Tax Receivable = withholding, Cr Accounts Receivable = carrying amount at
//   the invoice's own rate, Cr/Dr Exchange Gain/Loss = the difference to the settlement rate, Cr
//   Customer Advances = what is left over. The invoice becomes partially_paid / paid (version bump +
//   audit), and goes back on void or bounce.
// - Cheques: posted to Cheques in Hand (pending). Clear = Dr bank, Cr Cheques in Hand, never before the
//   cheque date (post-dated cheques wait). Bounce = reversal of the clearing (if any) and the receipt.
// - Void (reason required): a draft just becomes void; a posted receipt has its journals reversed.
//   Taking money back out of cash or petty cash never takes it below zero (money-lock.js).
// - Money transfers: Dr to, Cr from, under the from-account's money lock.
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  METHOD_MONEY_KINDS,
  invoiceOpenAmount,
  receiptAllocationTotals,
  toBaseAmount,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { postEntry, reverseEntry, todayInKarachi } from '../accounting/posting.js';
import { checkMoneyOut, getMoneyAccount } from '../accounting/money-lock.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createReceiptSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').receiptListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').voidReceiptSchema>} VoidInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').clearChequeSchema>} ClearInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').moneyTransferSchema>} TransferInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').moneyTransferListQuerySchema>} TransferListQuery */

const POSTING_KEYS = [
  'receivable',
  'withholding_receivable',
  'cheques_in_hand',
  'customer_advances',
  'exchange_gain_loss',
];

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const notFound = () => new AppError('NOT_FOUND', 404, 'This receipt was not found.');
const conflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this receipt. Reload it and try again.',
  );
const invalidStatus = (/** @type {string} */ message) =>
  new AppError('INVALID_STATUS', 409, message);

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003')
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  if (err?.code === '23514') {
    if (err.constraint?.startsWith('fiscal_periods_')) {
      return new AppError(
        'DATE_OUT_OF_RANGE',
        400,
        'Choose a date in a financial year from 2000 to 2100.',
      );
    }
    if (err.constraint === 'journal_period_locked') {
      return new AppError(
        'PERIOD_LOCKED',
        409,
        'This fiscal period is locked. Choose a date in an open period.',
      );
    }
  }
  if (err?.code === '23505' || err?.code === '23514') {
    return new AppError('CONFLICT', 409, 'Someone else changed this document. Reload it.');
  }
  return err;
}

/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);
/** @param {Decimal} v */
const money = (v) => v.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
/** The later of two YYYY-MM-DD dates. @param {string} a @param {string} b */
const later = (a, b) => (a > b ? a : b);

/** @param {any} r */
function publicReceipt(r) {
  const unallocated = r.unallocated_amount ?? new D(r.amount).minus(r.allocated_total).toFixed(2);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    customerId: r.customer_id,
    customerName: r.customer_name,
    receiptDate: r.receipt_date,
    moneyAccountId: r.money_account_id,
    moneyAccountCode: r.money_account_code,
    moneyAccountName: r.money_account_name,
    moneyKind: r.money_kind,
    method: r.method,
    currency: trimText(r.currency),
    amount: r.amount,
    allocatedTotal: r.allocated_total,
    withholdingTotal: r.withholding_total,
    unallocatedAmount: unallocated,
    reference: r.reference ?? null,
    notes: r.notes ?? null,
    cheque:
      r.method === 'cheque'
        ? {
            number: r.cheque_number,
            bank: r.cheque_bank,
            date: r.cheque_date,
            status: r.cheque_status ?? null,
            clearedDate: r.cleared_date ?? null,
            clearingJournalId: r.clearing_journal_id ?? null,
          }
        : null,
    journalEntryId: r.journal_entry_id ?? null,
    journalNumber: r.journal_number ?? null,
    postedAt: r.posted_at ?? null,
    voidedAt: r.voided_at ?? null,
    voidReason: r.void_reason ?? null,
    bouncedAt: r.bounced_at ?? null,
    bounceReason: r.bounce_reason ?? null,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** @param {any} i */
const publicOpenInvoice = (i) => ({
  id: i.id,
  number: i.number,
  status: i.status,
  invoiceDate: i.invoice_date,
  dueDate: i.due_date ?? null,
  currency: trimText(i.currency),
  grandTotal: i.grand_total,
  creditedTotal: i.credited_total,
  paidTotal: i.paid_total,
  openAmount: invoiceOpenAmount(i.grand_total, i.credited_total, i.paid_total),
  baseRate: i.base_rate,
  baseOpenAmount: new D(i.base_grand_total)
    .minus(i.base_credited_total)
    .minus(i.base_paid_total)
    .toFixed(2),
  version: i.version,
});

/** @param {any} t */
const publicTransfer = (t) => ({
  id: t.id,
  date: t.transfer_date,
  fromAccountId: t.from_account_id,
  fromAccountCode: t.from_account_code,
  fromAccountName: t.from_account_name,
  toAccountId: t.to_account_id,
  toAccountCode: t.to_account_code,
  toAccountName: t.to_account_name,
  currency: trimText(t.currency),
  amount: t.amount,
  memo: t.memo ?? null,
  journalEntryId: t.journal_entry_id,
  journalNumber: t.journal_number,
  createdBy: t.created_by ?? null,
  createdAt: t.created_at,
});

/** @param {{ db: import('knex').Knex }} deps */
export function createReceiptService({ db }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapDbError(err);
    }
  };

  /** @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} entityType @param {string} entityId @param {Record<string, unknown>} newValues @param {RequestMeta} meta @param {Record<string, unknown>} [oldValues] */
  const audit = (trx, auth, action, entityType, entityId, newValues, meta, oldValues) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType,
      entityId,
      oldValues,
      newValues,
      meta,
    });

  /** @param {Trx} trx @param {string} id */
  async function loadReceipt(trx, id) {
    const r = await repo.getReceipt(trx, id);
    if (!r) throw notFound();
    const allocations = await repo.getAllocations(trx, id);
    return {
      ...publicReceipt(r),
      allocations: allocations.map((a) => ({
        id: a.id,
        invoiceId: a.invoice_id,
        invoiceNumber: a.invoice_number,
        currency: trimText(a.currency),
        amount: a.amount,
        rate: a.rate,
        baseAmount: a.base_amount,
        withholdingAmount: a.withholding_amount,
        baseCarryingAmount: a.base_carrying_amount ?? null,
        exchangeDifference: a.exchange_difference ?? null,
      })),
    };
  }

  /** @param {Trx} trx */
  async function postingAccounts(trx) {
    const acc = await repo.systemAccounts(trx, POSTING_KEYS);
    const missing = POSTING_KEYS.find((k) => !acc[k]);
    if (missing) {
      throw new AppError('ACCOUNT_NOT_FOUND', 400, `The ${missing} system account is missing.`);
    }
    return acc;
  }

  /** @param {Trx} trx */
  async function baseCurrency(trx) {
    const base = await repo.getBaseCurrency(trx);
    if (!base) throw new AppError('NO_COMPANY_PROFILE', 400, 'Finish the company setup first.');
    return base;
  }

  /**
   * Locks the invoices and checks each allocation: this customer's posted invoice, at most its open
   * amount, the rate (1 for base-currency invoices, required otherwise). Returns them with the
   * invoice rows. @param {Trx} trx @param {string} customerId @param {string} base
   * @param {Array<{ invoiceId: string, amount: string, rate: string | null, withholdingAmount: string }>} allocations
   */
  async function checkAllocations(trx, customerId, base, allocations) {
    const invoices = await repo.lockInvoices(
      trx,
      allocations.map((a) => a.invoiceId),
    );
    const byId = new Map(invoices.map((i) => [i.id, i]));
    return allocations.map((a) => {
      const inv = byId.get(a.invoiceId);
      if (!inv) throw new AppError('INVOICE_NOT_FOUND', 404, 'An invoice was not found.');
      if (inv.customer_id !== customerId) {
        throw new AppError(
          'OTHER_CUSTOMER',
          400,
          `Invoice ${inv.number} belongs to another customer.`,
        );
      }
      if (!['posted', 'partially_paid', 'paid'].includes(inv.status)) {
        throw new AppError('INVOICE_NOT_POSTED', 409, `Invoice ${inv.number} is not posted.`);
      }
      const open = invoiceOpenAmount(inv.grand_total, inv.credited_total, inv.paid_total);
      if (new D(a.amount).gt(open)) {
        throw new AppError(
          'OVER_ALLOCATED',
          409,
          `Invoice ${inv.number} has only ${open} ${trimText(inv.currency)} open.`,
          { invoiceId: inv.id, openAmount: open },
        );
      }
      const currency = /** @type {string} */ (trimText(inv.currency));
      let rate = a.rate;
      if (currency === base) {
        if (rate !== null && !new D(rate).eq(1)) {
          throw new AppError(
            'RATE_NOT_NEEDED',
            400,
            `Invoice ${inv.number} is in ${base}; it needs no exchange rate.`,
          );
        }
        rate = '1';
      } else if (rate === null) {
        throw new AppError(
          'RATE_REQUIRED',
          400,
          `Enter the exchange rate for invoice ${inv.number} (${currency}).`,
        );
      }
      return { ...a, rate, currency, invoice: inv, open };
    });
  }

  /**
   * Moves each invoice to posted / partially_paid / paid from its posted receipts (version bump and
   * audit when it changes). Invoices must already be locked by this transaction.
   * @param {Trx} trx @param {AuthContext} auth @param {string[]} invoiceIds
   * @param {{ receiptId: string, receiptNumber: string }} cause @param {RequestMeta} meta
   */
  async function syncInvoiceStatuses(trx, auth, invoiceIds, cause, meta) {
    for (const inv of await repo.lockInvoices(trx, invoiceIds)) {
      const open = new D(invoiceOpenAmount(inv.grand_total, inv.credited_total, inv.paid_total));
      let status = 'posted';
      if (new D(inv.paid_total).gt(0)) status = open.lte(0) ? 'paid' : 'partially_paid';
      if (status === inv.status) continue;
      if ((await repo.setInvoiceStatus(trx, inv.id, inv.version, status)) !== 1) {
        throw new AppError('CONFLICT', 409, 'Someone else changed this invoice. Reload it.');
      }
      await audit(
        trx,
        auth,
        'invoice.status_changed',
        'invoice',
        inv.id,
        { number: inv.number, status, version: inv.version + 1, cause: 'receipt', ...cause },
        meta,
        { status: inv.status, version: inv.version },
      );
    }
  }

  /**
   * A posted receipt locked at the expected version. @param {Trx} trx @param {string} id
   * @param {number} version
   */
  async function lockedReceipt(trx, id, version) {
    const rc = await repo.lockReceipt(trx, id);
    if (!rc) throw notFound();
    if (rc.version !== version) throw conflict();
    return rc;
  }

  /**
   * Reverses a posted receipt's journals (the clearing first) and gives the money back out of cash or
   * petty cash only when it is there. @param {Trx} trx @param {AuthContext} auth @param {any} rc
   * @param {string} why @param {RequestMeta} meta
   */
  async function reverseReceipt(trx, auth, rc, why, meta) {
    const allocations = await repo.allocationsForPosting(trx, rc.id);
    await repo.lockInvoices(
      trx,
      allocations.map((a) => a.invoice_id),
    );
    if (rc.method !== 'cheque') {
      const acc = await trx('gl_accounts')
        .where({ id: rc.money_account_id })
        .first('id', 'code', 'name', 'money_kind');
      await checkMoneyOut(trx, auth.tenantId, acc, rc.amount);
    }
    const today = todayInKarachi();
    if (rc.clearing_journal_id) {
      const clearing = await trx('journal_entries')
        .where({ id: rc.clearing_journal_id })
        .first(trx.raw(`to_char(entry_date, 'YYYY-MM-DD') as d`));
      await reverseEntry(
        trx,
        auth,
        rc.clearing_journal_id,
        { date: later(today, clearing.d), memo: `${why} ${rc.number}: cheque clearing reversed` },
        meta,
        { fromDocument: true },
      );
    }
    await reverseEntry(
      trx,
      auth,
      rc.journal_entry_id,
      { date: later(today, rc.receipt_date), memo: `${why} ${rc.number}` },
      meta,
      { fromDocument: true },
    );
    return allocations.map((a) => a.invoice_id);
  }

  return {
    // ---- Money accounts ----
    /** @param {AuthContext} auth */
    listMoneyAccounts: (auth) =>
      inTenant(auth, async (trx) => ({
        data: (await repo.listMoneyAccounts(trx)).map((a) => ({
          id: a.id,
          code: a.code,
          name: a.name,
          kind: a.money_kind,
          systemKey: a.system_key ?? null,
          balance: a.balance,
        })),
      })),

    /** @param {AuthContext} auth @param {TransferListQuery} q */
    listTransfers: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listTransfers(trx, q);
        return {
          data: rows.map(publicTransfer),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /**
     * @param {AuthContext} auth @param {TransferInput} input @param {RequestMeta} meta
     * @returns {Promise<{ created: boolean, data: ReturnType<typeof publicTransfer> }>}
     */
    createTransfer: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        if (input.requestKey) {
          await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [
            `transfer:${auth.tenantId}:${input.requestKey}`,
          ]);
          const existing = await repo.getTransfer(trx, { requestKey: input.requestKey });
          if (existing) {
            if (
              existing.created_by !== auth.userId ||
              existing.transfer_date !== input.date ||
              existing.from_account_id !== input.fromAccountId ||
              existing.to_account_id !== input.toAccountId ||
              !new Decimal(existing.amount).eq(input.amount) ||
              (existing.memo ?? null) !== (input.memo ?? null)
            ) {
              throw new AppError(
                'IDEMPOTENCY_CONFLICT',
                409,
                'This request key belongs to a different transfer.',
              );
            }
            return { created: false, data: publicTransfer(existing) };
          }
        }
        const from = await getMoneyAccount(trx, input.fromAccountId);
        const to = await getMoneyAccount(trx, input.toAccountId);
        const base = await baseCurrency(trx);
        await checkMoneyOut(trx, auth.tenantId, from, input.amount);
        const id = randomUUID();
        const entry = await postEntry(
          trx,
          auth,
          {
            date: input.date,
            memo: input.memo || `Transfer from ${from.code} ${from.name} to ${to.code} ${to.name}`,
            source: 'money_transfer',
            sourceId: id,
            lines: [
              { accountId: to.id, debit: input.amount },
              { accountId: from.id, credit: input.amount },
            ],
          },
          meta,
        );
        await repo.insertTransfer(trx, {
          id,
          tenant_id: auth.tenantId,
          transfer_date: input.date,
          from_account_id: from.id,
          to_account_id: to.id,
          currency: base,
          amount: input.amount,
          memo: input.memo,
          request_key: input.requestKey,
          journal_entry_id: entry.id,
          created_by: auth.userId,
        });
        await audit(
          trx,
          auth,
          'money_transfer.created',
          'money_transfer',
          id,
          {
            date: input.date,
            from: from.code,
            to: to.code,
            amount: input.amount,
            journalNumber: entry.number,
          },
          meta,
        );
        return {
          created: true,
          data: publicTransfer(await repo.getTransfer(trx, { id })),
        };
      }),

    // ---- Customer open invoices ----
    /** @param {AuthContext} auth @param {string} customerId */
    openInvoices: (auth, customerId) =>
      inTenant(auth, async (trx) => {
        if (!(await repo.getCustomer(trx, customerId))) {
          throw new AppError('NOT_FOUND', 404, 'This customer was not found.');
        }
        return { data: (await repo.openInvoices(trx, customerId)).map(publicOpenInvoice) };
      }),

    // ---- Receipts ----
    /** @param {AuthContext} auth @param {ListQuery} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listReceipts(trx, q);
        return {
          data: rows.map(publicReceipt),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadReceipt(trx, id)),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const customer = await repo.getCustomer(trx, input.customerId);
        if (!customer) throw new AppError('NOT_FOUND', 404, 'This customer was not found.');
        await getMoneyAccount(trx, input.moneyAccountId, {
          kinds: METHOD_MONEY_KINDS[input.method],
        });
        const base = await baseCurrency(trx);
        const checked = await checkAllocations(trx, customer.id, base, input.allocations);
        const totals = receiptAllocationTotals(
          input.amount,
          checked.map((a) => ({
            amount: a.amount,
            rate: a.rate,
            withholdingAmount: a.withholdingAmount,
          })),
        );
        if (!totals.ok)
          throw new AppError('OVER_RECEIPT', 400, /** @type {string} */ (totals.error));
        const number = await repo.nextReceiptNumber(trx);
        const id = await repo.insertReceipt(trx, {
          tenant_id: auth.tenantId,
          number,
          customer_id: customer.id,
          receipt_date: input.receiptDate,
          money_account_id: input.moneyAccountId,
          method: input.method,
          currency: base,
          amount: input.amount,
          reference: input.reference,
          notes: input.notes,
          cheque_number: input.chequeNumber,
          cheque_bank: input.chequeBank,
          cheque_date: input.chequeDate,
          created_by: auth.userId,
        });
        await repo.insertAllocations(
          trx,
          checked.map((a, i) => ({
            tenant_id: auth.tenantId,
            receipt_id: id,
            invoice_id: a.invoiceId,
            currency: a.currency,
            amount: a.amount,
            rate: a.rate,
            base_amount: totals.lines[i].baseAmount,
            withholding_amount: a.withholdingAmount,
          })),
        );
        await audit(
          trx,
          auth,
          'receipt.created',
          'receipt',
          id,
          {
            number,
            customerId: customer.id,
            date: input.receiptDate,
            method: input.method,
            amount: input.amount,
            invoices: checked.map((a) => a.invoice.number),
          },
          meta,
        );
        return loadReceipt(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    post: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const rc = await lockedReceipt(trx, id, input.version);
        if (rc.status !== 'draft') throw invalidStatus('Only a draft receipt can be posted.');
        const base = await baseCurrency(trx);
        if (trimText(rc.currency) !== base) {
          throw new AppError(
            'BASE_CURRENCY_CHANGED',
            409,
            `This receipt is in ${trimText(rc.currency)}, but the company now uses ${base}. Void it and make it again.`,
          );
        }
        const moneyAccount = await getMoneyAccount(trx, rc.money_account_id, {
          kinds: METHOD_MONEY_KINDS[/** @type {keyof typeof METHOD_MONEY_KINDS} */ (rc.method)],
        });
        const acc = await postingAccounts(trx);
        const allocations = await repo.allocationsForPosting(trx, id);
        const checked = await checkAllocations(
          trx,
          rc.customer_id,
          base,
          allocations.map((a) => ({
            invoiceId: a.invoice_id,
            amount: a.amount,
            rate: trimText(a.currency) === base ? null : a.rate,
            withholdingAmount: a.withholding_amount,
          })),
        );
        const totals = receiptAllocationTotals(
          rc.amount,
          checked.map((a) => ({
            amount: a.amount,
            rate: a.rate,
            withholdingAmount: a.withholdingAmount,
          })),
        );
        if (!totals.ok)
          throw new AppError('OVER_RECEIPT', 400, /** @type {string} */ (totals.error));

        // Carrying amount: the invoice's own rate; the last part takes exactly what is left in the base
        // currency, so a fully settled invoice leaves nothing behind in Accounts Receivable.
        let carryingTotal = new D(0);
        let difference = new D(0);
        for (const [i, a] of checked.entries()) {
          const inv = a.invoice;
          const baseOpen = new D(inv.base_grand_total)
            .minus(inv.base_credited_total)
            .minus(inv.base_paid_total);
          let carrying = new D(a.amount).eq(a.open)
            ? baseOpen
            : new D(toBaseAmount(a.amount, inv.base_rate));
          if (carrying.gt(baseOpen)) carrying = baseOpen;
          if (carrying.isNegative()) carrying = new D(0);
          const diff = new D(totals.lines[i].baseAmount).minus(carrying);
          carryingTotal = carryingTotal.plus(carrying);
          difference = difference.plus(diff);
          await repo.setAllocationResult(trx, allocations[i].id, {
            carrying: money(carrying),
            difference: money(diff),
          });
        }
        const wht = new D(totals.withholding);
        const unallocated = new D(totals.unallocated);
        /** @type {Array<{ accountId: string, debit?: string, credit?: string, memo?: string }>} */
        const lines = [
          {
            accountId: rc.method === 'cheque' ? acc.cheques_in_hand : moneyAccount.id,
            debit: rc.amount,
          },
        ];
        if (wht.gt(0)) lines.push({ accountId: acc.withholding_receivable, debit: money(wht) });
        if (carryingTotal.gt(0))
          lines.push({ accountId: acc.receivable, credit: money(carryingTotal) });
        if (difference.gt(0)) {
          lines.push({
            accountId: acc.exchange_gain_loss,
            credit: money(difference),
            memo: 'Exchange gain',
          });
        } else if (difference.lt(0)) {
          lines.push({
            accountId: acc.exchange_gain_loss,
            debit: money(difference.neg()),
            memo: 'Exchange loss',
          });
        }
        if (unallocated.gt(0)) {
          lines.push({
            accountId: acc.customer_advances,
            credit: money(unallocated),
            memo: 'Customer advance',
          });
        }
        const customer = await repo.getCustomer(trx, rc.customer_id);
        const entry = await postEntry(
          trx,
          auth,
          {
            date: rc.receipt_date,
            memo: `Receipt ${rc.number} from ${customer?.name ?? 'customer'}`,
            source: 'receipt',
            sourceId: id,
            lines,
          },
          meta,
        );
        const n = await repo.updateReceipt(trx, id, rc.version, {
          status: 'posted',
          unallocated_amount: money(unallocated),
          cheque_status: rc.method === 'cheque' ? 'pending' : null,
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (n !== 1) throw conflict();
        await syncInvoiceStatuses(
          trx,
          auth,
          checked.map((a) => a.invoiceId),
          { receiptId: id, receiptNumber: rc.number },
          meta,
        );
        await audit(
          trx,
          auth,
          'receipt.posted',
          'receipt',
          id,
          {
            number: rc.number,
            amount: rc.amount,
            withholding: money(wht),
            exchangeDifference: money(difference),
            advance: money(unallocated),
            journalNumber: entry.number,
            version: rc.version + 1,
          },
          meta,
          { status: 'draft', version: rc.version },
        );
        return loadReceipt(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {VoidInput} input @param {RequestMeta} meta */
    void: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const rc = await lockedReceipt(trx, id, input.version);
        if (rc.status !== 'draft' && rc.status !== 'posted') {
          throw invalidStatus('This receipt is already void or bounced.');
        }
        const invoiceIds =
          rc.status === 'posted' ? await reverseReceipt(trx, auth, rc, 'Void of', meta) : [];
        const n = await repo.updateReceipt(trx, id, rc.version, {
          status: 'void',
          voided_at: trx.fn.now(),
          voided_by: auth.userId,
          void_reason: input.reason,
        });
        if (n !== 1) throw conflict();
        await syncInvoiceStatuses(
          trx,
          auth,
          invoiceIds,
          { receiptId: id, receiptNumber: rc.number },
          meta,
        );
        await audit(
          trx,
          auth,
          'receipt.voided',
          'receipt',
          id,
          { number: rc.number, status: 'void', reason: input.reason, version: rc.version + 1 },
          meta,
          { status: rc.status, version: rc.version },
        );
        return loadReceipt(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {ClearInput} input @param {RequestMeta} meta */
    clear: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const rc = await lockedReceipt(trx, id, input.version);
        if (rc.method !== 'cheque' || rc.status !== 'posted' || rc.cheque_status !== 'pending') {
          throw invalidStatus('Only a posted cheque that is not cleared yet can be cleared.');
        }
        const today = todayInKarachi();
        const date = input.date ?? today;
        if (today < rc.cheque_date || date < rc.cheque_date) {
          throw new AppError(
            'CHEQUE_NOT_DUE',
            409,
            `This cheque is dated ${rc.cheque_date}. It can be cleared from that date.`,
          );
        }
        if (date > today) {
          throw new AppError('FUTURE_DATE', 400, 'The clearing date cannot be in the future.');
        }
        if (date < rc.receipt_date) {
          throw new AppError(
            'CLEARING_DATE',
            400,
            'The clearing date cannot be before the receipt date.',
          );
        }
        const bank = await getMoneyAccount(trx, rc.money_account_id, { kinds: ['bank'] });
        const acc = await postingAccounts(trx);
        const entry = await postEntry(
          trx,
          auth,
          {
            date,
            memo: `Cheque ${rc.number} cleared into ${bank.code} ${bank.name}`,
            source: 'cheque_clearing',
            sourceId: id,
            lines: [
              { accountId: bank.id, debit: rc.amount },
              { accountId: acc.cheques_in_hand, credit: rc.amount },
            ],
          },
          meta,
        );
        const n = await repo.updateReceipt(trx, id, rc.version, {
          cheque_status: 'cleared',
          cleared_date: date,
          clearing_journal_id: entry.id,
        });
        if (n !== 1) throw conflict();
        await audit(
          trx,
          auth,
          'receipt.cheque_cleared',
          'receipt',
          id,
          { number: rc.number, date, journalNumber: entry.number, version: rc.version + 1 },
          meta,
          { chequeStatus: 'pending', version: rc.version },
        );
        return loadReceipt(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {VoidInput} input @param {RequestMeta} meta */
    bounce: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const rc = await lockedReceipt(trx, id, input.version);
        if (
          rc.method !== 'cheque' ||
          rc.status !== 'posted' ||
          !['pending', 'cleared'].includes(rc.cheque_status)
        ) {
          throw invalidStatus('Only a posted cheque can bounce.');
        }
        const invoiceIds = await reverseReceipt(trx, auth, rc, 'Bounced cheque', meta);
        const n = await repo.updateReceipt(trx, id, rc.version, {
          status: 'bounced',
          cheque_status: 'bounced',
          bounced_at: trx.fn.now(),
          bounce_reason: input.reason,
        });
        if (n !== 1) throw conflict();
        await syncInvoiceStatuses(
          trx,
          auth,
          invoiceIds,
          { receiptId: id, receiptNumber: rc.number },
          meta,
        );
        await audit(
          trx,
          auth,
          'receipt.cheque_bounced',
          'receipt',
          id,
          {
            number: rc.number,
            reason: input.reason,
            wasCleared: rc.cheque_status === 'cleared',
            version: rc.version + 1,
          },
          meta,
          { status: 'posted', chequeStatus: rc.cheque_status, version: rc.version },
        );
        return loadReceipt(trx, id);
      }),
  };
}
