// @ts-check
// Purchase orders, goods receipts and purchase settings (goal 17). Contract: docs/planning/goal-17-plan.md.
// Rules:
// - Purchase orders are a shared operations queue (ops.purchase_order.* is unscoped). Cost is visible to
//   everyone with ops.purchase_order.view (owner's decision).
// - Linking a sales order needs sales.order.view covering the order owner (404 otherwise). The order
//   moves to in_fulfilment when a linked PO is approved, and back to confirmed when that PO is cancelled
//   and no other PO or delivery note keeps it in fulfilment.
// - Submitting fixes the PO value in the base currency (rate required for another currency). Above the
//   company approval limit only someone with company-wide access may approve. Nobody approves a PO they
//   created, last edited or submitted (also a database check).
// - Every stock change goes through stock-lock.js inside the transaction.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  computePurchaseOrderTotals,
  decAdd,
  decCmp,
  decIsInteger,
  decSub,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createDealAccess } from '../deals/access.js';
import { lockProductStock } from '../stock/stock-lock.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, string[] | null>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */

const ORDER_VIEW = 'sales.order.view';
/** Sales order statuses a PO may be linked to. */
const LINKABLE_ORDER = ['confirmed', 'in_fulfilment', 'partially_delivered'];

const notFound = () => new AppError('NOT_FOUND', 404, 'This purchase order was not found.');
const grNotFound = () => new AppError('NOT_FOUND', 404, 'This goods receipt was not found.');
const orderNotFound = () => new AppError('NOT_FOUND', 404, 'This sales order was not found.');
const conflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this purchase order. Reload and try again.',
  );
const settingsConflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed the purchase settings. Reload and try again.',
  );
const invalidState = (/** @type {string} */ msg) => new AppError('INVALID_STATE', 409, msg);
const vendorInactive = () =>
  new AppError('VENDOR_ARCHIVED', 409, 'This vendor is archived. Restore the vendor first.');

/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);

/**
 * Company-wide access (as in the access module): every scoped permission covers the whole company.
 * The owner's permissions are all 'all', so this covers the owner too.
 * @param {Permissions} perms
 */
const companyWide = (perms) =>
  Object.values(perms).every((v) => v === null || v === undefined || v.includes('all'));

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003') {
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount or quantity is too large.');
  }
  if (err?.code === '23505') {
    if (err.constraint === 'stock_serials_unique_key') {
      return new AppError(
        'DUPLICATE_SERIAL',
        409,
        'One of these serial numbers already exists for this product.',
      );
    }
    return conflict();
  }
  if (err?.code === '23514' && err.constraint === 'purchase_orders_no_self_approval') {
    return new AppError(
      'SELF_APPROVAL_FORBIDDEN',
      403,
      'You cannot approve a purchase order you created, edited, or submitted.',
    );
  }
  return err;
}

/** @param {any} l */
function publicLine(l) {
  return {
    id: l.id,
    position: l.position,
    salesOrderLineId: l.sales_order_line_id,
    productId: l.product_id,
    productName: l.product_name ?? null,
    sku: l.sku ?? null,
    description: l.description,
    quantity: l.quantity,
    receivedQuantity: l.received_quantity,
    remainingQuantity: l.remaining_quantity,
    unit: l.unit,
    unitCost: l.unit_cost,
    currency: trimText(l.currency),
    taxRate: l.tax_rate,
    netAmount: l.net_amount,
    taxAmount: l.tax_amount,
    totalAmount: l.total_amount,
  };
}

/** @param {any} po */
function publicPo(po) {
  return {
    id: po.id,
    number: po.number,
    vendorId: po.vendor_id,
    vendorName: po.vendor_name ?? null,
    vendorStatus: po.vendor_status ?? null,
    salesOrderId: po.sales_order_id,
    salesOrderNumber: po.sales_order_number ?? null,
    status: po.status,
    currency: trimText(po.currency),
    totals: {
      subtotal: po.subtotal,
      tax: po.tax_total,
      grandTotal: po.grand_total,
    },
    baseCurrency: trimText(po.base_currency) ?? null,
    baseRate: po.base_rate ?? null,
    baseTotal: po.base_total ?? null,
    expectedDate: po.expected_date ?? null,
    deliveryAddress: po.delivery_address,
    notes: po.notes,
    submittedBy: po.submitted_by,
    submittedAt: po.submitted_at,
    approvedBy: po.approved_by,
    approvedAt: po.approved_at,
    rejectedReason: po.rejected_reason,
    sentAt: po.sent_at,
    cancelledAt: po.cancelled_at,
    cancelReason: po.cancel_reason,
    createdBy: po.created_by,
    updatedBy: po.updated_by,
    version: po.version,
    createdAt: po.created_at,
    updatedAt: po.updated_at,
  };
}

/** @param {any} s */
const publicSettings = (s) => ({
  approvalLimit: s?.approval_limit ?? null,
  version: s?.version ?? 0,
  updatedAt: s?.updated_at ?? null,
});

/**
 * @param {{ db: import('knex').Knex, accessService: import('../access/service.js').AccessService }} deps
 */
export function createPurchaseOrderService({ db, accessService }) {
  const access = createDealAccess({ accessService });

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

  /** The detail PO object (with lines and receipts). @param {Trx} trx @param {string} id */
  async function loadDetail(trx, id) {
    const po = await repo.getPo(trx, id);
    if (!po) throw notFound();
    const lines = await repo.getLines(trx, id);
    const receipts = await repo.getReceiptsOfPo(trx, id);
    return {
      ...publicPo(po),
      companyBaseCurrency: trimText(await repo.getBaseCurrency(trx)) || 'PKR',
      lines: lines.map(publicLine),
      receipts: receipts.map((r) => ({
        id: r.id,
        number: r.number,
        receivedDate: r.received_date,
        notes: r.notes,
        receivedByName: r.received_by_name,
        createdAt: r.created_at,
      })),
    };
  }

  /**
   * A PO locked for this transaction, in one of `statuses` and at the expected version.
   * @param {Trx} trx @param {string} id @param {number} version @param {string[]} statuses @param {string} wrongStatus
   */
  async function lockedPo(trx, id, version, statuses, wrongStatus) {
    const po = await repo.lockPo(trx, id);
    if (!po) throw notFound();
    if (!statuses.includes(po.status)) throw invalidState(wrongStatus);
    if (po.version !== version) throw conflict();
    return po;
  }

  /** @param {Trx} trx @param {string} vendorId */
  async function activeVendor(trx, vendorId) {
    const vendor = await repo.getVendor(trx, vendorId);
    if (!vendor) throw new AppError('INVALID_VENDOR', 400, 'Vendor not found.');
    if (vendor.status !== 'active') throw vendorInactive();
    return vendor;
  }

  /** @param {Trx} trx @param {any[]} lines @param {string | null} salesOrderId */
  async function validateLines(trx, lines, salesOrderId) {
    const productIds = [...new Set(lines.map((l) => l.productId).filter(Boolean))];
    if (productIds.length && (await repo.countProducts(trx, productIds)) !== productIds.length) {
      throw new AppError('INVALID_PRODUCT', 400, 'One or more selected products were not found.');
    }
    const soLineIds = [...new Set(lines.map((l) => l.salesOrderLineId).filter(Boolean))];
    if (soLineIds.length === 0) return;
    if (!salesOrderId) {
      throw new AppError('INVALID_LINE', 400, 'Sales order lines need a linked sales order.');
    }
    if ((await repo.countOrderLines(trx, salesOrderId, soLineIds)) !== soLineIds.length) {
      throw new AppError(
        'INVALID_LINE',
        400,
        'One or more sales order lines do not belong to this order.',
      );
    }
  }

  /**
   * @param {Trx} trx @param {string} tenantId @param {string} poId @param {string} currency @param {any[]} lines
   * @param {ReturnType<typeof computePurchaseOrderTotals>} computed
   */
  async function writeLines(trx, tenantId, poId, currency, lines, computed) {
    await repo.insertLines(
      trx,
      lines.map((l, idx) => ({
        tenant_id: tenantId,
        purchase_order_id: poId,
        position: idx + 1,
        sales_order_line_id: l.salesOrderLineId ?? null,
        product_id: l.productId ?? null,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit ?? 'pcs',
        unit_cost: l.unitCost,
        currency,
        tax_rate: l.taxRate ?? '0',
        net_amount: computed.lines[idx].netAmount,
        tax_amount: computed.lines[idx].taxAmount,
        total_amount: computed.lines[idx].totalAmount,
      })),
    );
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} id @param {RequestMeta} meta @param {{ oldValues?: object, newValues?: object }} [values] */
  const audit = (trx, auth, action, id, meta, values = {}) =>
    recordAudit(trx, auth.tenantId, {
      actorUserId: auth.userId,
      action,
      entityType: 'purchase_order',
      entityId: id,
      meta,
      ...values,
    });

  /**
   * Moves a linked sales order between statuses (bumping its version) and records it.
   * @param {Trx} trx @param {AuthContext} auth @param {any} order @param {string} to
   * @param {{ purchaseOrderId: string, purchaseOrderNumber: string }} cause @param {RequestMeta} meta
   */
  async function moveOrder(trx, auth, order, to, cause, meta) {
    if ((await repo.setSalesOrderStatus(trx, order.id, order.version, to)) !== 1) {
      throw new AppError('CONFLICT', 409, 'Someone else changed the sales order. Reload it.');
    }
    await recordAudit(trx, auth.tenantId, {
      actorUserId: auth.userId,
      action: 'sales_order.status_changed',
      entityType: 'sales_order',
      entityId: order.id,
      oldValues: { status: order.status },
      newValues: { number: order.number, status: to, ...cause },
      meta,
    });
  }

  return {
    /** @param {AuthContext} auth @param {any} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listPos(trx, q);
        return {
          data: rows.map(publicPo),
          meta: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadDetail(trx, id)),

    /** @param {AuthContext} auth @param {Permissions} perms @param {any} input @param {RequestMeta} meta */
    create: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        await activeVendor(trx, input.vendorId);
        if (input.salesOrderId) {
          const so = await repo.lockSalesOrder(trx, input.salesOrderId);
          if (!so || !(await access.covers(trx, auth, perms[ORDER_VIEW], so.owner_id))) {
            throw orderNotFound();
          }
          if (!LINKABLE_ORDER.includes(so.status)) {
            throw new AppError(
              'ORDER_NOT_OPEN',
              409,
              'Only a confirmed sales order that is not yet delivered can get a purchase order.',
            );
          }
        }
        await validateLines(trx, input.lines, input.salesOrderId);
        const computed = computePurchaseOrderTotals(input.lines);
        const number = await repo.nextNumber(trx, 'purchase_order');
        const id = await repo.insertPo(trx, {
          tenant_id: auth.tenantId,
          number,
          vendor_id: input.vendorId,
          sales_order_id: input.salesOrderId ?? null,
          currency: input.currency,
          subtotal: computed.subtotal,
          tax_total: computed.taxTotal,
          grand_total: computed.grandTotal,
          expected_date: input.expectedDate ?? null,
          delivery_address: input.deliveryAddress ?? null,
          notes: input.notes ?? null,
          created_by: auth.userId,
          updated_by: auth.userId,
        });
        await writeLines(trx, auth.tenantId, id, input.currency, input.lines, computed);
        await audit(trx, auth, 'purchase_order.created', id, meta, {
          newValues: {
            number,
            vendorId: input.vendorId,
            salesOrderId: input.salesOrderId ?? null,
            currency: input.currency,
            grandTotal: computed.grandTotal,
          },
        });
        return loadDetail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {any} input @param {RequestMeta} meta */
    update: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          input.version,
          ['draft'],
          'Only draft purchase orders can be edited.',
        );
        /** @type {Record<string, unknown>} */
        const patch = { updated_by: auth.userId };
        /** @type {Record<string, unknown>} */
        const oldValues = {};
        /** @type {Record<string, unknown>} */
        const newValues = {};
        if (input.vendorId !== undefined && input.vendorId !== po.vendor_id) {
          await activeVendor(trx, input.vendorId);
          patch.vendor_id = input.vendorId;
          oldValues.vendorId = po.vendor_id;
          newValues.vendorId = input.vendorId;
        }
        const currency = input.currency ?? trimText(po.currency);
        if (currency !== trimText(po.currency)) {
          // Lines carry the currency, so they are rewritten with the new one.
          if (!input.lines) {
            throw new AppError(
              'LINES_REQUIRED',
              400,
              'Send the lines again when you change the currency.',
            );
          }
          patch.currency = currency;
          oldValues.currency = trimText(po.currency);
          newValues.currency = currency;
        }
        if (input.expectedDate !== undefined) patch.expected_date = input.expectedDate;
        if (input.deliveryAddress !== undefined) patch.delivery_address = input.deliveryAddress;
        if (input.notes !== undefined) patch.notes = input.notes;
        if (input.lines) {
          await validateLines(trx, input.lines, po.sales_order_id);
          await repo.deleteLines(trx, id);
          const computed = computePurchaseOrderTotals(input.lines);
          await writeLines(trx, auth.tenantId, id, currency, input.lines, computed);
          patch.subtotal = computed.subtotal;
          patch.tax_total = computed.taxTotal;
          patch.grand_total = computed.grandTotal;
          oldValues.totals = {
            subtotal: po.subtotal,
            tax: po.tax_total,
            grandTotal: po.grand_total,
          };
          newValues.totals = {
            subtotal: computed.subtotal,
            tax: computed.taxTotal,
            grandTotal: computed.grandTotal,
          };
          newValues.lines = input.lines.length;
        }
        if ((await repo.updatePo(trx, id, po.version, patch)) !== 1) throw conflict();
        await audit(trx, auth, 'purchase_order.updated', id, meta, { oldValues, newValues });
        return loadDetail(trx, id);
      }),

    /**
     * Draft -> pending approval, fixing the value in the company base currency.
     * @param {AuthContext} auth @param {string} id @param {{ version: number, baseRate?: string }} input @param {RequestMeta} meta
     */
    submit: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          input.version,
          ['draft'],
          'Only draft purchase orders can be submitted.',
        );
        await activeVendor(trx, po.vendor_id);
        const baseCurrency = trimText(await repo.getBaseCurrency(trx)) || 'PKR';
        const currency = trimText(po.currency);
        if (currency !== baseCurrency && !input.baseRate) {
          throw new AppError(
            'BASE_RATE_REQUIRED',
            400,
            `Enter the exchange rate from ${currency} to ${baseCurrency}.`,
          );
        }
        const rate = currency === baseCurrency ? '1' : /** @type {string} */ (input.baseRate);
        const changed = await repo.updatePo(trx, id, po.version, {
          status: 'pending_approval',
          submitted_by: auth.userId,
          submitted_at: trx.fn.now(),
          rejected_reason: null,
          base_currency: baseCurrency,
          base_rate: rate,
          base_total: repo.baseTotalOf(trx, rate),
        });
        if (changed !== 1) throw conflict();
        const saved = await repo.getPo(trx, id);
        await audit(trx, auth, 'purchase_order.submitted', id, meta, {
          oldValues: { status: po.status },
          newValues: {
            status: 'pending_approval',
            grandTotal: saved.grand_total,
            baseCurrency,
            baseRate: saved.base_rate,
            baseTotal: saved.base_total,
          },
        });
        return loadDetail(trx, id);
      }),

    /**
     * Pending approval -> approved. Moves a linked confirmed sales order to in_fulfilment.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {number} version @param {RequestMeta} meta
     */
    approve: (auth, perms, id, version, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          version,
          ['pending_approval'],
          'This purchase order is not waiting for approval.',
        );
        if ([po.created_by, po.updated_by, po.submitted_by].includes(auth.userId)) {
          throw new AppError(
            'SELF_APPROVAL_FORBIDDEN',
            403,
            'You cannot approve a purchase order you created, edited, or submitted.',
          );
        }
        const settings = await repo.getSettings(trx);
        const limit = settings?.approval_limit ?? null;
        if (limit !== null && decCmp(po.base_total, limit) > 0 && !companyWide(perms)) {
          throw new AppError(
            'APPROVAL_LIMIT_EXCEEDED',
            403,
            `This purchase order is above the approval limit of ${limit}. The owner or a company manager must approve it.`,
          );
        }
        await activeVendor(trx, po.vendor_id);
        let order = null;
        if (po.sales_order_id) {
          order = await repo.lockSalesOrder(trx, po.sales_order_id);
          if (!order || order.status === 'cancelled') {
            throw new AppError('ORDER_NOT_OPEN', 409, 'The linked sales order was cancelled.');
          }
        }
        const changed = await repo.updatePo(trx, id, po.version, {
          status: 'approved',
          approved_by: auth.userId,
          approved_at: trx.fn.now(),
        });
        if (changed !== 1) throw conflict();
        await audit(trx, auth, 'purchase_order.approved', id, meta, {
          oldValues: { status: po.status },
          newValues: {
            status: 'approved',
            grandTotal: po.grand_total,
            baseTotal: po.base_total,
            approvalLimit: limit,
          },
        });
        if (order?.status === 'confirmed') {
          await moveOrder(
            trx,
            auth,
            order,
            'in_fulfilment',
            { purchaseOrderId: id, purchaseOrderNumber: po.number },
            meta,
          );
        }
        return loadDetail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number, reason: string }} input @param {RequestMeta} meta */
    reject: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          input.version,
          ['pending_approval'],
          'This purchase order is not waiting for approval.',
        );
        const changed = await repo.updatePo(trx, id, po.version, {
          status: 'draft',
          rejected_reason: input.reason,
        });
        if (changed !== 1) throw conflict();
        await audit(trx, auth, 'purchase_order.rejected', id, meta, {
          oldValues: { status: po.status },
          newValues: { status: 'draft', reason: input.reason },
        });
        return loadDetail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {number} version @param {RequestMeta} meta */
    send: (auth, id, version, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          version,
          ['approved'],
          'Approve the purchase order before marking it sent.',
        );
        await activeVendor(trx, po.vendor_id);
        const changed = await repo.updatePo(trx, id, po.version, {
          status: 'sent',
          sent_at: trx.fn.now(),
        });
        if (changed !== 1) throw conflict();
        await audit(trx, auth, 'purchase_order.sent', id, meta, {
          oldValues: { status: po.status },
          newValues: { status: 'sent' },
        });
        return loadDetail(trx, id);
      }),

    /**
     * Cancels a PO with no goods received. A linked order in fulfilment goes back to confirmed when no
     * other PO or delivery note keeps it there.
     * @param {AuthContext} auth @param {string} id @param {{ version: number, reason: string }} input @param {RequestMeta} meta
     */
    cancel: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          id,
          input.version,
          ['draft', 'pending_approval', 'approved', 'sent'],
          'Purchase orders with received goods cannot be cancelled.',
        );
        const changed = await repo.updatePo(trx, id, po.version, {
          status: 'cancelled',
          cancelled_at: trx.fn.now(),
          cancel_reason: input.reason,
        });
        if (changed !== 1) throw conflict();
        await audit(trx, auth, 'purchase_order.cancelled', id, meta, {
          oldValues: { status: po.status },
          newValues: { status: 'cancelled', reason: input.reason },
        });
        if (po.sales_order_id) {
          const order = await repo.lockSalesOrder(trx, po.sales_order_id);
          if (
            order?.status === 'in_fulfilment' &&
            !(await repo.orderHasOtherFulfilment(trx, order.id, id))
          ) {
            await moveOrder(
              trx,
              auth,
              order,
              'confirmed',
              { purchaseOrderId: id, purchaseOrderNumber: po.number },
              meta,
            );
          }
        }
        return loadDetail(trx, id);
      }),

    /**
     * Records a goods receipt against a sent or partially received PO and adds the goods to stock.
     * @param {AuthContext} auth @param {string} poId @param {any} input @param {RequestMeta} meta
     */
    receiveGoods: (auth, poId, input, meta) =>
      inTenant(auth, async (trx) => {
        const po = await lockedPo(
          trx,
          poId,
          input.version,
          ['sent', 'partially_received'],
          'Goods can only be received against a sent or partially received purchase order.',
        );
        const today = await repo.todayInKarachi(trx);
        if (input.receivedDate > today) {
          throw new AppError('INVALID_DATE', 400, 'The received date cannot be in the future.');
        }
        if (input.receivedDate < po.po_date) {
          throw new AppError(
            'INVALID_DATE',
            400,
            `The received date cannot be before the purchase order date (${po.po_date}).`,
          );
        }

        const poLines = await repo.lockLines(trx, poId);
        const lineMap = new Map(poLines.map((l) => [l.id, l]));
        const tracked = await repo.serialTrackedProductIds(trx, [
          ...new Set(poLines.map((l) => l.product_id).filter(Boolean)),
        ]);
        const seenLines = new Set();
        /** @type {Map<string, Set<string>>} serials per product in this receipt */
        const seenSerials = new Map();
        for (const item of input.lines) {
          if (seenLines.has(item.purchaseOrderLineId)) {
            throw new AppError(
              'DUPLICATE_LINE',
              400,
              'Each PO line can appear only once per receipt.',
            );
          }
          seenLines.add(item.purchaseOrderLineId);
          const line = lineMap.get(item.purchaseOrderLineId);
          if (!line) throw new AppError('INVALID_LINE', 400, 'Purchase order line not found.');
          if (decCmp(decAdd(line.received_quantity, item.quantity), line.quantity) > 0) {
            throw new AppError(
              'OVER_RECEIPT',
              400,
              `Cannot receive ${item.quantity} for "${line.description}" (remaining: ${decSub(line.quantity, line.received_quantity)}).`,
            );
          }
          const serials = /** @type {string[]} */ (item.serialNumbers);
          const isTracked = line.product_id && tracked.has(line.product_id);
          if (serials.length === 0 && !isTracked) continue;
          if (!line.product_id) {
            throw new AppError(
              'SERIAL_NEEDS_PRODUCT',
              400,
              'Serial numbers need a catalog product on the PO line.',
            );
          }
          if (!decIsInteger(item.quantity) || decCmp(serials.length, item.quantity) !== 0) {
            throw new AppError(
              isTracked && serials.length === 0 ? 'SERIALS_REQUIRED' : 'SERIAL_COUNT_MISMATCH',
              400,
              `Enter exactly ${item.quantity} serial number(s) for "${line.description}".`,
            );
          }
          const forProduct = seenSerials.get(line.product_id) ?? new Set();
          for (const sn of serials) {
            if (forProduct.has(sn)) {
              throw new AppError(
                'DUPLICATE_SERIAL',
                400,
                'Duplicate serial numbers in the same receipt.',
              );
            }
            forProduct.add(sn);
          }
          seenSerials.set(line.product_id, forProduct);
        }

        // Stock lock per product, in a fixed order so two receipts never wait on each other in a loop.
        const productIds = [
          ...new Set(
            input.lines.map(
              (/** @type {any} */ i) => lineMap.get(i.purchaseOrderLineId).product_id,
            ),
          ),
        ]
          .filter(Boolean)
          .sort();
        for (const productId of productIds) await lockProductStock(trx, auth.tenantId, productId);

        const number = await repo.nextNumber(trx, 'goods_receipt');
        const grId = await repo.insertReceipt(trx, {
          tenant_id: auth.tenantId,
          number,
          purchase_order_id: poId,
          received_date: input.receivedDate,
          notes: input.notes ?? null,
          received_by: auth.userId,
        });
        for (const item of input.lines) {
          const line = lineMap.get(item.purchaseOrderLineId);
          line.received_quantity = decAdd(line.received_quantity, item.quantity);
          await repo.setReceivedQuantity(trx, line.id, line.received_quantity);
          const grLineId = await repo.insertReceiptLine(trx, {
            tenant_id: auth.tenantId,
            goods_receipt_id: grId,
            purchase_order_line_id: line.id,
            product_id: line.product_id,
            description: line.description,
            quantity: item.quantity,
          });
          if (!line.product_id) continue;
          await repo.insertMovement(trx, {
            tenant_id: auth.tenantId,
            product_id: line.product_id,
            movement_type: 'receipt',
            quantity_delta: item.quantity,
            reference_type: 'goods_receipt',
            reference_id: grId,
            notes: `Received via ${number} (${po.number})`,
            created_by: auth.userId,
          });
          await repo.insertSerials(
            trx,
            item.serialNumbers.map((/** @type {string} */ sn) => ({
              tenant_id: auth.tenantId,
              product_id: line.product_id,
              serial_number: sn,
              status: 'in_stock',
              goods_receipt_line_id: grLineId,
              purchase_order_id: poId,
              created_by: auth.userId,
            })),
          );
        }

        const allReceived = poLines.every((l) => decCmp(l.received_quantity, l.quantity) >= 0);
        const status = allReceived ? 'received' : 'partially_received';
        if ((await repo.updatePo(trx, poId, po.version, { status })) !== 1) throw conflict();
        await audit(trx, auth, 'goods_receipt.created', poId, meta, {
          oldValues: { status: po.status },
          newValues: {
            status,
            receiptId: grId,
            receiptNumber: number,
            receivedDate: input.receivedDate,
            lines: input.lines.map((/** @type {any} */ i) => ({
              purchaseOrderLineId: i.purchaseOrderLineId,
              quantity: i.quantity,
              serials: i.serialNumbers.length,
            })),
          },
        });
        return {
          receiptId: grId,
          receiptNumber: number,
          purchaseOrder: await loadDetail(trx, poId),
        };
      }),

    /** @param {AuthContext} auth @param {{ page: number, pageSize: number }} q */
    listReceipts: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listReceipts(trx, q);
        return { data: rows, meta: { page: q.page, pageSize: q.pageSize, total } };
      }),

    /** @param {AuthContext} auth @param {string} id */
    getReceipt: (auth, id) =>
      inTenant(auth, async (trx) => {
        const gr = await repo.getReceipt(trx, id);
        if (!gr) throw grNotFound();
        const lines = await repo.getReceiptLines(trx, id);
        const serials = await repo.getSerialsOfReceiptLines(
          trx,
          lines.map((l) => l.id),
        );
        /** @type {Map<string, string[]>} */
        const byLine = new Map();
        for (const s of serials) {
          byLine.set(s.goods_receipt_line_id, [
            ...(byLine.get(s.goods_receipt_line_id) ?? []),
            s.serial_number,
          ]);
        }
        return {
          id: gr.id,
          number: gr.number,
          purchaseOrderId: gr.purchase_order_id,
          purchaseOrderNumber: gr.purchase_order_number,
          vendorName: gr.vendor_name,
          receivedDate: gr.received_date,
          notes: gr.notes,
          receivedByName: gr.received_by_name,
          createdAt: gr.created_at,
          lines: lines.map((l) => ({
            id: l.id,
            purchaseOrderLineId: l.purchase_order_line_id,
            productId: l.product_id,
            productName: l.product_name,
            sku: l.sku,
            description: l.description,
            quantity: l.quantity,
            serialNumbers: byLine.get(l.id) ?? [],
          })),
        };
      }),

    /** @param {AuthContext} auth */
    getSettings: (auth) =>
      inTenant(auth, async (trx) => publicSettings(await repo.getSettings(trx))),

    /**
     * Sets the company-wide approval limit (base currency; null = no limit) at the expected version.
     * Version 0 means the company has no settings row yet.
     * @param {AuthContext} auth @param {{ version: number, approvalLimit: string | null }} input @param {RequestMeta} meta
     */
    updateSettings: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const before = await repo.getSettings(trx);
        if ((before?.version ?? 0) !== input.version) throw settingsConflict();
        const saved = before
          ? (await repo.updateSettings(trx, input.version, input.approvalLimit, auth.userId)) === 1
          : (await repo.insertSettings(trx, auth.tenantId, input.approvalLimit, auth.userId)) === 1;
        if (!saved) throw settingsConflict();
        const after = await repo.getSettings(trx);
        await recordAudit(trx, auth.tenantId, {
          actorUserId: auth.userId,
          action: 'purchase_settings.updated',
          entityType: 'purchase_settings',
          entityId: auth.tenantId,
          oldValues: { approvalLimit: before?.approval_limit ?? null },
          newValues: { approvalLimit: after.approval_limit },
          meta,
        });
        return publicSettings(after);
      }),
  };
}
