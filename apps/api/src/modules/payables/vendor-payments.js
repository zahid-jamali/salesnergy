// @ts-check
// Vendor payments (goal 20 part 2, decisions 6 and 10).
// Rules:
// - A payment is made as a draft, then posted. Its allocations settle that vendor's posted bills, never
//   more than a bill's open amount (total - posted payments): checked on create and again on post under
//   the bill row locks (taken in id order), so two payments can never over-settle a bill.
// - allocation.amount settles the bill, withholding included; the vendor gets amount - withholding. The
//   payment amount must equal what the vendor gets in total (no vendor advances in this goal).
// - Post: Dr Accounts Payable = settled, Cr money account = amount, Cr Withholding Tax Payable =
//   withholding. Money out goes through checkMoneyOut (lock per account; cash and petty cash never go
//   below zero). Bills become partially_paid / paid (version bump + audit), and go back on void.
// - Void (reason required): a draft just becomes void; a posted payment has its journal reversed (the
//   money comes back into the account, so no balance check is needed).
import { METHOD_MONEY_KINDS } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { postEntry, reverseEntry, todayInKarachi } from '../accounting/posting.js';
import { checkMoneyOut, getMoneyAccount } from '../accounting/money-lock.js';
import {
  D,
  baseCurrency,
  conflict,
  invalidStatus,
  later,
  money,
  postingAccounts,
  trimText,
} from './common.js';
import { syncBillStatuses } from './bills.js';
import * as repo from './repository.js';

/** @typedef {import('./common.js').AuthContext} AuthContext */
/** @typedef {import('./common.js').RequestMeta} RequestMeta */
/** @typedef {import('./common.js').Trx} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createVendorPaymentSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').vendorPaymentListQuerySchema>} ListQuery */
/** @typedef {ReturnType<typeof import('./common.js').createContext>} Ctx */

const notFound = () => new AppError('NOT_FOUND', 404, 'This payment was not found.');

/** @param {any} p */
const publicPayment = (p) => ({
  id: p.id,
  number: p.number,
  status: p.status,
  vendorId: p.vendor_id,
  vendorName: p.vendor_name,
  paymentDate: p.payment_date,
  moneyAccountId: p.money_account_id,
  moneyAccountCode: p.money_account_code,
  moneyAccountName: p.money_account_name,
  moneyKind: p.money_kind,
  method: p.method,
  currency: trimText(p.currency),
  amount: p.amount,
  allocatedTotal: p.allocated_total,
  withholdingTotal: p.withholding_total,
  reference: p.reference ?? null,
  notes: p.notes ?? null,
  cheque:
    p.method === 'cheque'
      ? { number: p.cheque_number, bank: p.cheque_bank, date: p.cheque_date }
      : null,
  journalEntryId: p.journal_entry_id ?? null,
  journalNumber: p.journal_number ?? null,
  postedAt: p.posted_at ?? null,
  voidedAt: p.voided_at ?? null,
  voidReason: p.void_reason ?? null,
  createdBy: p.created_by ?? null,
  version: p.version,
  createdAt: p.created_at,
  updatedAt: p.updated_at,
});

/** @param {Ctx} ctx */
export function createVendorPaymentService(ctx) {
  const { inTenant, audit } = ctx;

  /** @param {Trx} trx @param {string} id */
  async function loadPayment(trx, id) {
    const p = await repo.getPayment(trx, id);
    if (!p) throw notFound();
    const allocations = await repo.getPaymentAllocations(trx, id);
    return {
      ...publicPayment(p),
      allocations: allocations.map((a) => ({
        id: a.id,
        billId: a.bill_id,
        billNumber: a.bill_number,
        vendorBillNumber: a.vendor_bill_number,
        amount: a.amount,
        withholdingAmount: a.withholding_amount,
      })),
    };
  }

  /**
   * Locks the bills and checks each allocation: this vendor's posted bill, at most its open amount,
   * withholding at most the amount; and the payment amount = settled - withholding.
   * @param {Trx} trx @param {string} vendorId @param {string} amount
   * @param {Array<{ billId: string, amount: string, withholdingAmount: string }>} allocations
   */
  async function checkAllocations(trx, vendorId, amount, allocations) {
    const bills = new Map(
      (
        await repo.lockBills(
          trx,
          allocations.map((a) => a.billId),
        )
      ).map((b) => [b.id, b]),
    );
    let settled = new D(0);
    let wht = new D(0);
    for (const a of allocations) {
      const b = bills.get(a.billId);
      if (!b) throw new AppError('BILL_NOT_FOUND', 404, 'A bill was not found.');
      if (b.vendor_id !== vendorId) {
        throw new AppError('OTHER_VENDOR', 400, `Bill ${b.number} belongs to another vendor.`);
      }
      if (!['posted', 'partially_paid', 'paid'].includes(b.status)) {
        throw new AppError('BILL_NOT_POSTED', 409, `Bill ${b.number} is not posted.`);
      }
      const open = new D(b.grand_total).minus(b.paid_total);
      if (new D(a.amount).gt(open)) {
        throw new AppError(
          'OVER_ALLOCATED',
          409,
          `Bill ${b.number} has only ${money(open.isNegative() ? 0 : open)} open.`,
          { billId: b.id, openAmount: money(open.isNegative() ? 0 : open) },
        );
      }
      if (new D(a.withholdingAmount).gt(a.amount)) {
        throw new AppError(
          'WITHHOLDING_TOO_HIGH',
          400,
          'Withholding tax cannot be more than the amount settled.',
        );
      }
      settled = settled.plus(a.amount);
      wht = wht.plus(a.withholdingAmount);
    }
    const cash = settled.minus(wht);
    if (!cash.eq(amount)) {
      throw new AppError(
        'AMOUNT_MISMATCH',
        400,
        `The bills settle ${money(settled)} less ${money(wht)} withholding = ${money(cash)}, but the payment is ${money(amount)}.`,
      );
    }
    return { settled: money(settled), withholding: money(wht) };
  }

  return {
    /** @param {AuthContext} auth @param {ListQuery} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listPayments(trx, q);
        return {
          data: rows.map(publicPayment),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadPayment(trx, id)),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const vendor = await repo.getVendor(trx, input.vendorId);
        if (!vendor) throw new AppError('NOT_FOUND', 404, 'This vendor was not found.');
        await getMoneyAccount(trx, input.moneyAccountId, {
          kinds: METHOD_MONEY_KINDS[input.method],
        });
        const base = await baseCurrency(trx);
        const totals = await checkAllocations(trx, vendor.id, input.amount, input.allocations);
        const number = await repo.nextNumber(trx, 'vendor_payment');
        const id = await repo.insertPayment(trx, {
          tenant_id: auth.tenantId,
          number,
          vendor_id: vendor.id,
          payment_date: input.paymentDate,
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
        await repo.insertPaymentAllocations(
          trx,
          input.allocations.map((a) => ({
            tenant_id: auth.tenantId,
            vendor_payment_id: id,
            bill_id: a.billId,
            amount: a.amount,
            withholding_amount: a.withholdingAmount,
          })),
        );
        await audit(
          trx,
          auth,
          'vendor_payment.created',
          'vendor_payment',
          id,
          {
            number,
            vendorId: vendor.id,
            date: input.paymentDate,
            method: input.method,
            amount: input.amount,
            withholding: totals.withholding,
            bills: input.allocations.map((a) => a.billId),
          },
          meta,
        );
        return loadPayment(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    post: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const p = await repo.lockPayment(trx, id);
        if (!p) throw notFound();
        if (p.version !== input.version) throw conflict('payment');
        if (p.status !== 'draft') throw invalidStatus('Only a draft payment can be posted.');
        const base = await baseCurrency(trx);
        if (trimText(p.currency) !== base) {
          throw new AppError(
            'BASE_CURRENCY_CHANGED',
            409,
            `This payment is in ${trimText(p.currency)}, but the company now uses ${base}. Void it and make it again.`,
          );
        }
        const account = await getMoneyAccount(trx, p.money_account_id, {
          kinds: METHOD_MONEY_KINDS[/** @type {keyof typeof METHOD_MONEY_KINDS} */ (p.method)],
        });
        const allocations = await repo.allocationsForPosting(trx, id);
        const totals = await checkAllocations(
          trx,
          p.vendor_id,
          p.amount,
          allocations.map((a) => ({
            billId: a.bill_id,
            amount: a.amount,
            withholdingAmount: a.withholding_amount,
          })),
        );
        await checkMoneyOut(trx, auth.tenantId, account, p.amount);
        const acc = await postingAccounts(trx, ['payable', 'withholding_payable']);
        const vendor = await repo.getVendor(trx, p.vendor_id);
        const wht = new D(totals.withholding);
        const entry = await postEntry(
          trx,
          auth,
          {
            date: p.payment_date,
            memo: `Payment ${p.number} to ${vendor?.name ?? 'vendor'}`,
            source: 'vendor_payment',
            sourceId: id,
            lines: [
              { accountId: acc.payable, debit: totals.settled },
              { accountId: account.id, credit: p.amount },
              ...(wht.gt(0)
                ? [
                    {
                      accountId: acc.withholding_payable,
                      credit: totals.withholding,
                      memo: 'Withholding tax',
                    },
                  ]
                : []),
            ],
          },
          meta,
        );
        const n = await repo.updatePayment(trx, id, p.version, {
          status: 'posted',
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (n !== 1) throw conflict('payment');
        await syncBillStatuses(
          trx,
          ctx,
          auth,
          allocations.map((a) => a.bill_id),
          { paymentId: id, paymentNumber: p.number },
          meta,
        );
        await audit(
          trx,
          auth,
          'vendor_payment.posted',
          'vendor_payment',
          id,
          {
            number: p.number,
            amount: p.amount,
            settled: totals.settled,
            withholding: totals.withholding,
            journalNumber: entry.number,
            version: p.version + 1,
          },
          meta,
          { status: 'draft', version: p.version },
        );
        return loadPayment(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number, reason: string }} input @param {RequestMeta} meta */
    void: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const p = await repo.lockPayment(trx, id);
        if (!p) throw notFound();
        if (p.version !== input.version) throw conflict('payment');
        if (p.status === 'void') throw invalidStatus('This payment is already void.');
        /** @type {string[]} */
        let billIds = [];
        if (p.status === 'posted') {
          billIds = (await repo.allocationsForPosting(trx, id)).map((a) => a.bill_id);
          await repo.lockBills(trx, billIds);
          await reverseEntry(
            trx,
            auth,
            p.journal_entry_id,
            { date: later(todayInKarachi(), p.payment_date), memo: `Void of payment ${p.number}` },
            meta,
            { fromDocument: true },
          );
        }
        const n = await repo.updatePayment(trx, id, p.version, {
          status: 'void',
          voided_at: trx.fn.now(),
          voided_by: auth.userId,
          void_reason: input.reason,
        });
        if (n !== 1) throw conflict('payment');
        await syncBillStatuses(
          trx,
          ctx,
          auth,
          billIds,
          { paymentId: id, paymentNumber: p.number },
          meta,
        );
        await audit(
          trx,
          auth,
          'vendor_payment.voided',
          'vendor_payment',
          id,
          { number: p.number, status: 'void', reason: input.reason, version: p.version + 1 },
          meta,
          { status: p.status, version: p.version },
        );
        return loadPayment(trx, id);
      }),
  };
}
