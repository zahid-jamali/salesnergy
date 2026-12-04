// @ts-check
// Vendor bills (goal 20 part 2, decisions 5, 9 and 10).
// Rules:
// - finance.payable.view / manage / approve are unscoped (checked by the routes with the finance package
//   feature, and requireWritable on writes). Bills are in the company base currency.
// - The vendor's bill number is entered once per vendor (unique index; a void bill frees it).
// - Lines may come from a purchase order line / goods receipt line of the same vendor: the quantity
//   billed (all bills that are not void) never goes above what was received on the PO line, nor above the
//   goods receipt line. Checked under the PO line row locks (taken in id order), so two bills at once can
//   never over-bill.
// - A bill above the company approval limit (purchase_settings, base currency) is submitted, then approved
//   by someone else with finance.payable.approve (never its creator, last editor or submitter), then
//   posted. Others post straight from draft.
// - Post: Dr each line's expense / inventory account, Dr Input Sales Tax, Cr Accounts Payable, through
//   postEntry (balanced, period lock, idempotent). Status partially_paid / paid follows posted vendor
//   payments (version bump + audit).
// - Void (reason required): drafts just become void; a posted bill with no posted payment gets its journal
//   reversed. A bill with posted payments cannot be voided (void the payments first).
import { AppError } from '../../lib/errors.js';
import { postEntry, reverseEntry, todayInKarachi } from '../accounting/posting.js';
import {
  D,
  baseCurrency,
  checkLineAccounts,
  conflict,
  debitsByAccount,
  invalidStatus,
  later,
  lineAmounts,
  needsApproval,
  postingAccounts,
  qty,
  selfApproval,
  sumLines,
  trimText,
} from './common.js';
import * as repo from './repository.js';

/** @typedef {import('./common.js').AuthContext} AuthContext */
/** @typedef {import('./common.js').RequestMeta} RequestMeta */
/** @typedef {import('./common.js').Trx} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createBillSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateBillSchema>} UpdateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').billListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').billLineSchema>} LineInput */
/** @typedef {ReturnType<typeof import('./common.js').createContext>} Ctx */

const POSTED = ['posted', 'partially_paid', 'paid'];
const notFound = () => new AppError('NOT_FOUND', 404, 'This bill was not found.');

/** @param {any} r @param {string | null} limit */
export function publicBill(r, limit) {
  const posted = POSTED.includes(r.status);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    vendorId: r.vendor_id,
    vendorName: r.vendor_name,
    vendorBillNumber: r.vendor_bill_number,
    purchaseOrderId: r.purchase_order_id ?? null,
    purchaseOrderNumber: r.purchase_order_number ?? null,
    goodsReceiptId: r.goods_receipt_id ?? null,
    goodsReceiptNumber: r.goods_receipt_number ?? null,
    billDate: r.bill_date,
    dueDate: r.due_date ?? null,
    currency: trimText(r.currency),
    subtotal: r.subtotal,
    taxTotal: r.tax_total,
    grandTotal: r.grand_total,
    paidTotal: r.paid_total,
    openAmount: posted ? new D(r.grand_total).minus(r.paid_total).toFixed(2) : null,
    needsApproval: needsApproval(limit, r.grand_total),
    notes: r.notes ?? null,
    submittedBy: r.submitted_by ?? null,
    submittedAt: r.submitted_at ?? null,
    approvedBy: r.approved_by ?? null,
    approvedAt: r.approved_at ?? null,
    journalEntryId: r.journal_entry_id ?? null,
    journalNumber: r.journal_number ?? null,
    postedAt: r.posted_at ?? null,
    voidedAt: r.voided_at ?? null,
    voidReason: r.void_reason ?? null,
    createdBy: r.created_by ?? null,
    updatedBy: r.updated_by ?? null,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Moves each bill to posted / partially_paid / paid from its posted payments (version bump and audit
 * when it changes). @param {Trx} trx @param {Ctx} ctx @param {AuthContext} auth @param {string[]} billIds
 * @param {{ paymentId: string, paymentNumber: string }} cause @param {RequestMeta} meta
 */
export async function syncBillStatuses(trx, ctx, auth, billIds, cause, meta) {
  for (const b of await repo.lockBills(trx, billIds)) {
    if (!POSTED.includes(b.status)) continue;
    const open = new D(b.grand_total).minus(b.paid_total);
    let status = 'posted';
    if (new D(b.paid_total).gt(0)) status = open.lte(0) ? 'paid' : 'partially_paid';
    if (status === b.status) continue;
    if ((await repo.updateBill(trx, b.id, b.version, { status })) !== 1) {
      throw new AppError('CONFLICT', 409, 'Someone else changed this bill. Reload it.');
    }
    await ctx.audit(
      trx,
      auth,
      'bill.status_changed',
      'bill',
      b.id,
      { number: b.number, status, version: b.version + 1, cause: 'vendor_payment', ...cause },
      meta,
      { status: b.status, version: b.version },
    );
  }
}

/** @param {Ctx} ctx */
export function createBillService(ctx) {
  const { inTenant, audit } = ctx;

  /** @param {Trx} trx @param {string} id */
  async function loadBill(trx, id) {
    const r = await repo.getBill(trx, id);
    if (!r) throw notFound();
    const limit = await repo.getApprovalLimit(trx);
    const lines = await repo.getBillLines(trx, id, r.lines_revision);
    const payments = await repo.paymentsOfBill(trx, id);
    return {
      ...publicBill(r, limit),
      lines: lines.map((l) => ({
        id: l.id,
        position: l.position,
        description: l.description,
        accountId: l.account_id,
        accountCode: l.account_code,
        accountName: l.account_name,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        taxRate: l.tax_rate,
        netAmount: l.net_amount,
        taxAmount: l.tax_amount,
        totalAmount: l.total_amount,
        purchaseOrderLineId: l.purchase_order_line_id ?? null,
        goodsReceiptLineId: l.goods_receipt_line_id ?? null,
      })),
      allocations: payments.map((p) => ({
        vendorPaymentId: p.id,
        paymentNumber: p.number,
        status: p.status,
        paymentDate: p.payment_date,
        amount: p.amount,
        withholdingAmount: p.withholding_amount,
      })),
    };
  }

  /**
   * Checks the lines' accounts and their purchase order / goods receipt links, under the PO line locks.
   * @param {Trx} trx @param {string} vendorId
   * @param {{ purchaseOrderId: string | null, goodsReceiptId: string | null }} header
   * @param {LineInput[]} lines @param {string | null} exceptBillId
   */
  async function checkLines(trx, vendorId, header, lines, exceptBillId) {
    await checkLineAccounts(
      trx,
      lines.map((l) => l.accountId),
      { inventory: true },
    );
    let { purchaseOrderId, goodsReceiptId } = header;
    if (goodsReceiptId) {
      const gr = await repo.getGoodsReceipt(trx, goodsReceiptId);
      if (!gr) throw new AppError('NOT_FOUND', 404, 'This goods receipt was not found.');
      if (purchaseOrderId && purchaseOrderId !== gr.purchase_order_id) {
        throw new AppError(
          'WRONG_PURCHASE_ORDER',
          400,
          'This goods receipt is for another purchase order.',
        );
      }
      purchaseOrderId = gr.purchase_order_id;
    }
    const grIds = lines.map((l) => l.goodsReceiptLineId).filter((v) => v !== null);
    const grLines = new Map((await repo.getGoodsReceiptLines(trx, grIds)).map((g) => [g.id, g]));
    const linked = lines.map((l) => {
      let poLineId = l.purchaseOrderLineId;
      const grLineId = l.goodsReceiptLineId;
      if (grLineId) {
        const g = grLines.get(grLineId);
        if (!g) throw new AppError('LINE_NOT_FOUND', 400, 'A goods receipt line was not found.');
        if (goodsReceiptId && g.goods_receipt_id !== goodsReceiptId) {
          throw new AppError('LINE_NOT_FOUND', 400, 'A line is not on this goods receipt.');
        }
        if (poLineId && poLineId !== g.purchase_order_line_id) {
          throw new AppError(
            'LINE_MISMATCH',
            400,
            'A goods receipt line is for another purchase order line.',
          );
        }
        poLineId = g.purchase_order_line_id;
      }
      return { ...l, poLineId, grLineId };
    });
    const poLineIds = [...new Set(linked.map((l) => l.poLineId).filter((v) => v !== null))];
    const poLines = new Map((await repo.lockPoLines(trx, poLineIds)).map((p) => [p.id, p]));
    for (const id of poLineIds) {
      const p = poLines.get(id);
      if (!p) throw new AppError('LINE_NOT_FOUND', 400, 'A purchase order line was not found.');
      purchaseOrderId ??= p.purchase_order_id;
      if (p.purchase_order_id !== purchaseOrderId) {
        throw new AppError(
          'WRONG_PURCHASE_ORDER',
          400,
          'All linked lines must be from the same purchase order.',
        );
      }
    }
    if (purchaseOrderId) {
      const po = await repo.getPurchaseOrder(trx, purchaseOrderId);
      if (!po) throw new AppError('NOT_FOUND', 404, 'This purchase order was not found.');
      if (po.vendor_id !== vendorId) {
        throw new AppError(
          'OTHER_VENDOR',
          400,
          `Purchase order ${po.number} is for another vendor.`,
        );
      }
    }
    const { byPoLine, byGrLine } = await repo.billedQuantities(trx, poLineIds, exceptBillId);
    const sum = (/** @type {string[]} */ xs) => xs.reduce((a, x) => a.plus(x), new D(0));
    for (const id of poLineIds) {
      const p = /** @type {any} */ (poLines.get(id));
      const now = sum(linked.filter((l) => l.poLineId === id).map((l) => l.quantity));
      const left = new D(p.received_quantity).minus(sum(byPoLine.get(id) ?? []));
      if (now.gt(left)) {
        throw new AppError(
          'OVER_BILLED',
          409,
          `Only ${qty(left.isNegative() ? 0 : left)} of "${p.description}" is received and not billed yet.`,
          { purchaseOrderLineId: id, left: qty(left.isNegative() ? 0 : left) },
        );
      }
    }
    for (const id of new Set(grIds)) {
      const g = /** @type {any} */ (grLines.get(id));
      const now = sum(linked.filter((l) => l.grLineId === id).map((l) => l.quantity));
      const left = new D(g.quantity).minus(sum(byGrLine.get(id) ?? []));
      if (now.gt(left)) {
        throw new AppError(
          'OVER_BILLED',
          409,
          `Only ${qty(left.isNegative() ? 0 : left)} of this goods receipt line is not billed yet.`,
          { goodsReceiptLineId: id, left: qty(left.isNegative() ? 0 : left) },
        );
      }
    }
    return { purchaseOrderId, goodsReceiptId, lines: linked };
  }

  /**
   * Line rows with exact amounts, and the totals. @param {Array<LineInput & { poLineId: string | null, grLineId: string | null }>} lines
   */
  function priced(lines) {
    const rows = lines.map((l) => ({ ...l, ...lineAmounts(l.quantity, l.unitPrice, l.taxRate) }));
    return { rows, totals: sumLines(rows) };
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {string} billId @param {number} revision @param {ReturnType<typeof priced>['rows']} rows */
  const insertLines = (trx, auth, billId, revision, rows) =>
    repo.insertBillLines(
      trx,
      rows.map((l, i) => ({
        tenant_id: auth.tenantId,
        bill_id: billId,
        revision,
        position: i + 1,
        description: l.description,
        account_id: l.accountId,
        quantity: l.quantity,
        unit_price: l.unitPrice,
        tax_rate: l.taxRate,
        net_amount: l.net,
        tax_amount: l.tax,
        total_amount: l.total,
        purchase_order_line_id: l.poLineId,
        goods_receipt_line_id: l.grLineId,
      })),
    );

  /** @param {Trx} trx @param {string} id @param {number} version */
  async function lockedBill(trx, id, version) {
    const b = await repo.lockBill(trx, id);
    if (!b) throw notFound();
    if (b.version !== version) throw conflict('bill');
    return b;
  }

  return {
    /** @param {AuthContext} auth @param {ListQuery} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const limit = await repo.getApprovalLimit(trx);
        const { rows, total } = await repo.listBills(trx, q);
        return {
          data: rows.map((r) => publicBill(r, limit)),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadBill(trx, id)),

    /** @param {AuthContext} auth @param {string} vendorId */
    openBills: (auth, vendorId) =>
      inTenant(auth, async (trx) => {
        if (!(await repo.getVendor(trx, vendorId))) {
          throw new AppError('NOT_FOUND', 404, 'This vendor was not found.');
        }
        return {
          data: (await repo.openBills(trx, vendorId)).map((b) => ({
            id: b.id,
            number: b.number,
            vendorBillNumber: b.vendor_bill_number,
            status: b.status,
            billDate: b.bill_date,
            dueDate: b.due_date ?? null,
            currency: trimText(b.currency),
            grandTotal: b.grand_total,
            paidTotal: b.paid_total,
            openAmount: new D(b.grand_total).minus(b.paid_total).toFixed(2),
            version: b.version,
          })),
        };
      }),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const vendor = await repo.getVendor(trx, input.vendorId);
        if (!vendor) throw new AppError('NOT_FOUND', 404, 'This vendor was not found.');
        const base = await baseCurrency(trx);
        const checked = await checkLines(
          trx,
          vendor.id,
          { purchaseOrderId: input.purchaseOrderId, goodsReceiptId: input.goodsReceiptId },
          input.lines,
          null,
        );
        const { rows, totals } = priced(checked.lines);
        const number = await repo.nextNumber(trx, 'bill');
        const id = await repo.insertBill(trx, {
          tenant_id: auth.tenantId,
          number,
          vendor_id: vendor.id,
          vendor_bill_number: input.vendorBillNumber,
          purchase_order_id: checked.purchaseOrderId,
          goods_receipt_id: checked.goodsReceiptId,
          bill_date: input.billDate,
          due_date: input.dueDate,
          currency: base,
          subtotal: totals.subtotal,
          tax_total: totals.tax,
          grand_total: totals.grandTotal,
          notes: input.notes,
          created_by: auth.userId,
          updated_by: auth.userId,
        });
        await insertLines(trx, auth, id, 1, rows);
        await audit(
          trx,
          auth,
          'bill.created',
          'bill',
          id,
          {
            number,
            vendorId: vendor.id,
            vendorBillNumber: input.vendorBillNumber,
            purchaseOrderId: checked.purchaseOrderId,
            goodsReceiptId: checked.goodsReceiptId,
            grandTotal: totals.grandTotal,
            lines: rows.length,
          },
          meta,
        );
        return loadBill(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {UpdateInput} input @param {RequestMeta} meta */
    update: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const b = await lockedBill(trx, id, input.version);
        if (b.status !== 'draft') throw invalidStatus('Only a draft bill can be changed.');
        const current = /** @type {any} */ (await repo.getBill(trx, id));
        const billDate = input.billDate ?? current.bill_date;
        const dueDate = input.dueDate === undefined ? current.due_date : input.dueDate;
        if (dueDate && dueDate < billDate) {
          throw new AppError('INVALID_DATE', 400, 'The due date cannot be before the bill date.');
        }
        /** @type {Record<string, unknown>} */
        const patch = { updated_by: auth.userId };
        if (input.vendorBillNumber !== undefined) patch.vendor_bill_number = input.vendorBillNumber;
        if (input.billDate !== undefined) patch.bill_date = input.billDate;
        if (input.dueDate !== undefined) patch.due_date = input.dueDate;
        if (input.notes !== undefined) patch.notes = input.notes;
        /** @type {ReturnType<typeof priced> | null} */
        let next = null;
        if (input.lines) {
          const checked = await checkLines(
            trx,
            b.vendor_id,
            { purchaseOrderId: b.purchase_order_id, goodsReceiptId: b.goods_receipt_id },
            input.lines,
            id,
          );
          if (checked.purchaseOrderId !== b.purchase_order_id) {
            throw new AppError(
              'WRONG_PURCHASE_ORDER',
              400,
              'Linked lines must be from the purchase order of this bill.',
            );
          }
          next = priced(checked.lines);
          Object.assign(patch, {
            lines_revision: b.lines_revision + 1,
            subtotal: next.totals.subtotal,
            tax_total: next.totals.tax,
            grand_total: next.totals.grandTotal,
          });
        }
        if ((await repo.updateBill(trx, id, b.version, patch)) !== 1) throw conflict('bill');
        if (next) await insertLines(trx, auth, id, b.lines_revision + 1, next.rows);
        await audit(
          trx,
          auth,
          'bill.updated',
          'bill',
          id,
          {
            number: b.number,
            fields: Object.keys(input).filter((k) => k !== 'version'),
            ...(next ? { grandTotal: next.totals.grandTotal } : {}),
            version: b.version + 1,
          },
          meta,
          { version: b.version, grandTotal: b.grand_total },
        );
        return loadBill(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    submit: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const b = await lockedBill(trx, id, input.version);
        if (b.status !== 'draft') throw invalidStatus('Only a draft bill can be submitted.');
        const n = await repo.updateBill(trx, id, b.version, {
          status: 'submitted',
          submitted_by: auth.userId,
          submitted_at: trx.fn.now(),
        });
        if (n !== 1) throw conflict('bill');
        await audit(
          trx,
          auth,
          'bill.submitted',
          'bill',
          id,
          { number: b.number, status: 'submitted', version: b.version + 1 },
          meta,
          { status: 'draft', version: b.version },
        );
        return loadBill(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    approve: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const b = await lockedBill(trx, id, input.version);
        if (b.status !== 'submitted') throw invalidStatus('This bill is not waiting for approval.');
        if ([b.created_by, b.updated_by, b.submitted_by].includes(auth.userId))
          throw selfApproval();
        const n = await repo.updateBill(trx, id, b.version, {
          status: 'approved',
          approved_by: auth.userId,
          approved_at: trx.fn.now(),
        });
        if (n !== 1) throw conflict('bill');
        await audit(
          trx,
          auth,
          'bill.approved',
          'bill',
          id,
          {
            number: b.number,
            status: 'approved',
            grandTotal: b.grand_total,
            version: b.version + 1,
          },
          meta,
          { status: 'submitted', version: b.version },
        );
        return loadBill(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    post: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const b = await lockedBill(trx, id, input.version);
        if (!['draft', 'submitted', 'approved'].includes(b.status)) {
          throw invalidStatus('This bill is already posted or void.');
        }
        const limit = await repo.getApprovalLimit(trx);
        if (needsApproval(limit, b.grand_total) && b.status !== 'approved') {
          throw new AppError(
            'APPROVAL_REQUIRED',
            409,
            `This bill is above the approval limit of ${limit}. Submit it and ask someone else to approve it first.`,
          );
        }
        if (new D(b.grand_total).lte(0)) {
          throw new AppError('ZERO_TOTAL', 409, 'A bill with a zero total cannot be posted.');
        }
        const base = await baseCurrency(trx);
        if (trimText(b.currency) !== base) {
          throw new AppError(
            'BASE_CURRENCY_CHANGED',
            409,
            `This bill is in ${trimText(b.currency)}, but the company now uses ${base}. Void it and make it again.`,
          );
        }
        const lines = await repo.getBillLines(trx, id, b.lines_revision);
        // Accounts, links and billed vs received again, under the PO line locks.
        await checkLines(
          trx,
          b.vendor_id,
          { purchaseOrderId: b.purchase_order_id, goodsReceiptId: b.goods_receipt_id },
          lines.map((l) => ({
            description: l.description,
            accountId: l.account_id,
            quantity: l.quantity,
            unitPrice: l.unit_price,
            taxRate: l.tax_rate,
            purchaseOrderLineId: l.purchase_order_line_id,
            goodsReceiptLineId: l.goods_receipt_line_id,
          })),
          id,
        );
        const acc = await postingAccounts(trx, ['payable', 'input_sales_tax']);
        const tax = lines.reduce((a, l) => a.plus(l.tax_amount), new D(0));
        const vendor = await repo.getVendor(trx, b.vendor_id);
        const entry = await postEntry(
          trx,
          auth,
          {
            date: b.bill_date,
            memo: `Bill ${b.number} (${b.vendor_bill_number}) from ${vendor?.name ?? 'vendor'}`,
            source: 'bill',
            sourceId: id,
            lines: [
              ...debitsByAccount(
                lines.map((l) => ({ accountId: l.account_id, net: l.net_amount })),
              ),
              ...(tax.gt(0) ? [{ accountId: acc.input_sales_tax, debit: tax.toFixed(2) }] : []),
              { accountId: acc.payable, credit: b.grand_total },
            ],
          },
          meta,
        );
        const n = await repo.updateBill(trx, id, b.version, {
          status: 'posted',
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (n !== 1) throw conflict('bill');
        await audit(
          trx,
          auth,
          'bill.posted',
          'bill',
          id,
          {
            number: b.number,
            grandTotal: b.grand_total,
            inputTax: tax.toFixed(2),
            journalNumber: entry.number,
            version: b.version + 1,
          },
          meta,
          { status: b.status, version: b.version },
        );
        return loadBill(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number, reason: string }} input @param {RequestMeta} meta */
    void: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const b = await lockedBill(trx, id, input.version);
        if (b.status === 'void') throw invalidStatus('This bill is already void.');
        if (POSTED.includes(b.status)) {
          if (await repo.billHasPostedPayments(trx, id)) {
            throw new AppError(
              'BILL_HAS_PAYMENTS',
              409,
              'This bill has posted payments. Void the payments first.',
            );
          }
          await reverseEntry(
            trx,
            auth,
            b.journal_entry_id,
            { date: later(todayInKarachi(), b.bill_date), memo: `Void of bill ${b.number}` },
            meta,
            { fromDocument: true },
          );
        }
        const n = await repo.updateBill(trx, id, b.version, {
          status: 'void',
          voided_at: trx.fn.now(),
          voided_by: auth.userId,
          void_reason: input.reason,
        });
        if (n !== 1) throw conflict('bill');
        await audit(
          trx,
          auth,
          'bill.voided',
          'bill',
          id,
          { number: b.number, status: 'void', reason: input.reason, version: b.version + 1 },
          meta,
          { status: b.status, version: b.version },
        );
        return loadBill(trx, id);
      }),
  };
}
