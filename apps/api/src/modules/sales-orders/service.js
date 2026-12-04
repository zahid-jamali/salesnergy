// @ts-check
// Sales orders (goal 16): one order per accepted quotation, a draft that can be edited, confirmed (with
// the base-currency value used for targets) or cancelled. Contract: docs/planning/goal-16-plan.md.
// Rules:
// - Data scope follows the order owner (the quotation owner): 404 outside sales.order.view, 403 inside
//   view but outside sales.order.manage.
// - The order copies the accepted version's totals and its included and selected lines as stored. The
//   owner, team path (owner and managers above, nearest first) and department are a snapshot.
// - base_net_total is calculated in SQL numeric (round half-up, 2 places), never with JavaScript floats.
// - Cost and margin are shown only with sales.quotation.cost.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createDealAccess } from '../deals/access.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, string[] | null>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').salesOrderListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateSalesOrderSchema>} UpdateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').confirmSalesOrderSchema>} ConfirmInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').cancelSalesOrderSchema>} CancelInput */

const VIEW = 'sales.order.view';
const MANAGE = 'sales.order.manage';
const QUOTATION_VIEW = 'sales.quotation.view';
const COST = 'sales.quotation.cost';

const notFound = () => new AppError('NOT_FOUND', 404, 'This sales order was not found.');
const forbidden = (msg = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, msg);
const conflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this sales order. Reload it and try again.',
  );
const orderExists = () =>
  new AppError('ORDER_EXISTS', 409, 'A sales order was already made from this quotation.');

/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003') {
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  }
  if (err?.code === '23505') {
    if (err.constraint === 'sales_orders_one_per_quotation_key') return orderExists();
    return new AppError('CONFLICT', 409, 'Someone else changed this sales order. Reload it.');
  }
  return err;
}

/** @param {any} o @param {boolean} canCost */
function publicOrder(o, canCost) {
  /** @type {Record<string, unknown>} */
  const totals = {
    subtotal: o.subtotal,
    discount: o.discount_total,
    net: o.net_total,
    tax: o.tax_total,
    grandTotal: o.grand_total,
  };
  if (canCost) {
    totals.cost = o.cost_total;
    totals.margin = o.margin_percent ?? null;
  }
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    quotationId: o.quotation_id,
    quotationNumber: o.quotation_number,
    dealId: o.deal_id,
    dealTitle: o.deal_title,
    customerId: o.customer_id,
    customerName: o.customer_name,
    ownerId: o.owner_id,
    ownerName: o.owner_name,
    teamPath: o.team_path ?? [],
    currency: trimText(o.currency),
    totals,
    baseCurrency: trimText(o.base_currency),
    baseRate: o.base_rate ?? null,
    baseNetTotal: o.base_net_total ?? null,
    customerReference: o.customer_reference ?? null,
    expectedDeliveryDate: o.expected_delivery_date ?? null,
    deliveryAddress: o.delivery_address ?? null,
    notes: o.notes ?? null,
    confirmedAt: o.confirmed_at ?? null,
    cancelledAt: o.cancelled_at ?? null,
    cancelReason: o.cancel_reason ?? null,
    version: o.version,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  };
}

/** @param {any} l @param {boolean} canCost */
function publicLine(l, canCost) {
  /** @type {Record<string, unknown>} */
  const line = {
    id: l.id,
    position: l.position,
    sectionTitle: l.section_title,
    brandId: l.brand_id ?? null,
    brandName: l.brand_name ?? null,
    productId: l.product_id ?? null,
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unit_price,
    currency: trimText(l.currency),
    discountPercent: l.discount_percent,
    taxRate: l.tax_rate,
    invoicedQuantity: l.invoiced_quantity ?? '0.000',
    amounts: {
      gross: l.gross_amount,
      discount: l.discount_amount,
      net: l.net_amount,
      tax: l.tax_amount,
      total: l.total_amount,
    },
  };
  if (canCost) line.cost = l.cost_amount ?? null;
  return line;
}

/**
 * Company-wide access (as in the access module): every scoped permission covers the whole company.
 * The owner's permissions are all 'all', so this covers the owner too.
 * @param {Record<string, string[] | null>} perms
 */
const companyWide = (perms) =>
  Object.values(perms).every((v) => v === null || v === undefined || v.includes('all'));

/**
 * @param {{ db: import('knex').Knex, accessService: import('../access/service.js').AccessService }} deps
 */
export function createSalesOrderService({ db, accessService }) {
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

  /** @param {Permissions} perms */
  const canCost = (perms) => Object.hasOwn(perms, COST);

  /** The detail Order object (with lines). @param {Trx} trx @param {string} id @param {Permissions} perms */
  async function loadOrder(trx, id, perms) {
    const o = await repo.getOrder(trx, id);
    const lines = await repo.getLines(trx, id);
    return {
      ...publicOrder(o, canCost(perms)),
      lines: lines.map((l) => publicLine(l, canCost(perms))),
    };
  }

  /**
   * An order the user may change, locked for this transaction, in one of `statuses` and at the
   * expected version. 404 outside the view scope, 403 inside view but outside manage, 409 otherwise.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} id
   * @param {number} version @param {string[]} statuses @param {() => AppError} wrongStatus
   */
  async function lockedOrder(trx, auth, perms, id, version, statuses, wrongStatus) {
    const o = await repo.lockOrder(trx, id);
    if (!o || !(await access.covers(trx, auth, perms[VIEW], o.owner_id))) throw notFound();
    if (!(await access.covers(trx, auth, perms[MANAGE], o.owner_id))) throw forbidden();
    if (!statuses.includes(o.status)) throw wrongStatus();
    if (o.version !== version) throw conflict();
    return o;
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {any} o @param {string} action @param {Record<string, unknown>} values @param {RequestMeta} meta */
  const audit = (trx, auth, o, action, values, meta) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType: 'sales_order',
      entityId: o.id,
      newValues: { number: o.number, ...values },
      meta,
    });

  /** @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch */
  async function update(trx, id, version, patch) {
    if ((await repo.updateOrder(trx, id, version, patch)) !== 1) throw conflict();
  }

  return {
    /** @param {AuthContext} auth @param {Permissions} perms @param {ListQuery} q */
    list: (auth, perms, q) =>
      inTenant(auth, async (trx) => {
        const ownerIds = await access.visibleOwnerIds(
          trx,
          auth,
          /** @type {string[]} */ (perms[VIEW]),
        );
        const { rows, total } = await repo.listOrders(trx, { ...q, ownerIds });
        return {
          data: rows.map((r) => publicOrder(r, canCost(perms))),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} id */
    get: (auth, perms, id) =>
      inTenant(auth, async (trx) => {
        const ownerId = await repo.getOwnerOf(trx, id);
        if (!ownerId || !(await access.covers(trx, auth, perms[VIEW], ownerId))) throw notFound();
        return loadOrder(trx, id, perms);
      }),

    /**
     * Makes the draft order from the quotation's accepted version.
     * @param {AuthContext} auth @param {Permissions} perms @param {{ quotationId: string }} input @param {RequestMeta} meta
     */
    create: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        const q = await repo.lockQuotation(trx, input.quotationId);
        if (!q || !(await access.covers(trx, auth, perms[QUOTATION_VIEW], q.owner_id))) {
          throw new AppError('NOT_FOUND', 404, 'This quotation was not found.');
        }
        if (
          !(await access.covers(trx, auth, perms[MANAGE], q.owner_id)) ||
          !(await access.covers(trx, auth, perms['sales.order.view'], q.owner_id))
        ) {
          throw forbidden('You can only make sales orders for quotations of people in your team.');
        }
        const v = await repo.getAcceptedVersion(trx, q.id);
        if (!v) {
          throw new AppError(
            'QUOTATION_NOT_ACCEPTED',
            409,
            'Only a quotation the customer accepted can become a sales order.',
          );
        }
        if (await repo.orderExistsForQuotation(trx, q.id)) throw orderExists();
        const owner = await repo.getOwnerSnapshot(trx, q.owner_id);
        if (!owner) throw new AppError('NOT_FOUND', 404, 'The quotation owner was not found.');
        const baseCurrency = trimText(await repo.getBaseCurrency(trx)) || 'PKR';
        const currency = trimText(v.currency);
        const number = await repo.nextNumber(trx);
        const id = await repo.insertOrder(trx, {
          tenant_id: auth.tenantId,
          number,
          quotation_id: q.id,
          quotation_version_id: v.id,
          deal_id: q.deal_id,
          customer_id: q.customer_id,
          owner_id: q.owner_id,
          owner_name: owner.full_name,
          team_path: owner.team_path,
          department_id: owner.department_id ?? null,
          currency,
          subtotal: v.subtotal,
          discount_total: v.discount_total,
          net_total: v.net_total,
          tax_total: v.tax_total,
          grand_total: v.grand_total,
          cost_total: v.cost_total ?? '0',
          margin_percent: v.margin_percent ?? null,
          base_currency: baseCurrency,
          created_by: auth.userId,
        });
        const lines = await repo.getCountedLines(trx, v.id);
        await repo.insertLines(
          trx,
          lines.map((l, i) => ({
            tenant_id: auth.tenantId,
            order_id: id,
            position: i + 1,
            section_title: l.section_title,
            brand_id: l.brand_id ?? null,
            brand_name: l.brand_name ?? null,
            product_id: l.product_id ?? null,
            description: l.description,
            quantity: l.quantity,
            unit: l.unit,
            unit_price: l.unit_price,
            currency: trimText(l.currency),
            discount_percent: l.discount_percent,
            tax_rate: l.tax_rate,
            gross_amount: l.gross_amount,
            discount_amount: l.discount_amount,
            net_amount: l.net_amount,
            tax_amount: l.tax_amount,
            total_amount: l.total_amount,
            cost_amount: l.cost_amount ?? null,
          })),
        );
        await audit(
          trx,
          auth,
          { id, number },
          'sales_order.created',
          {
            quotationId: q.id,
            quotationNumber: q.number,
            ownerId: q.owner_id,
            currency,
            grandTotal: v.grand_total,
            lines: lines.length,
          },
          meta,
        );
        return loadOrder(trx, id, perms);
      }),

    /**
     * Changes the draft's customer PO number, expected delivery date, delivery address and notes.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {UpdateInput} input @param {RequestMeta} meta
     */
    update: (auth, perms, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const o = await lockedOrder(
          trx,
          auth,
          perms,
          id,
          input.version,
          ['draft'],
          () => new AppError('NOT_EDITABLE', 409, 'Only a draft sales order can be changed.'),
        );
        /** @type {Record<string, unknown>} */
        const patch = {};
        if (input.customerReference !== undefined) {
          patch.customer_reference = input.customerReference;
        }
        if (input.expectedDeliveryDate !== undefined) {
          patch.expected_delivery_date = input.expectedDeliveryDate;
        }
        if (input.deliveryAddress !== undefined) patch.delivery_address = input.deliveryAddress;
        if (input.notes !== undefined) patch.notes = input.notes;
        await update(trx, o.id, o.version, patch);
        await audit(trx, auth, o, 'sales_order.updated', patch, meta);
        return loadOrder(trx, o.id, perms);
      }),

    /**
     * Draft -> confirmed, saving the order's net value in the company base currency.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {ConfirmInput} input @param {RequestMeta} meta
     */
    confirm: (auth, perms, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const o = await lockedOrder(
          trx,
          auth,
          perms,
          id,
          input.version,
          ['draft'],
          () => new AppError('INVALID_STATUS', 409, 'Only a draft sales order can be confirmed.'),
        );
        const sameCurrency = trimText(o.currency) === trimText(o.base_currency);
        if (!sameCurrency && !input.baseRate) {
          throw new AppError(
            'BASE_RATE_REQUIRED',
            400,
            `Enter the exchange rate from ${trimText(o.currency)} to ${trimText(o.base_currency)}.`,
          );
        }
        // The rate sets the order's value for targets, so the owner does not choose it for their own
        // order (someone else confirms it), unless their access is company-wide.
        if (!sameCurrency && o.owner_id === auth.userId && !companyWide(perms)) {
          throw forbidden(
            'Someone else, for example your manager, needs to confirm an order in another currency.',
          );
        }
        const rate = sameCurrency ? '1' : /** @type {string} */ (input.baseRate);
        await update(trx, o.id, o.version, {
          status: 'confirmed',
          base_rate: rate,
          base_net_total: repo.baseNetTotalOf(trx, rate),
          confirmed_at: trx.fn.now(),
        });
        const saved = await repo.getOrder(trx, o.id);
        await audit(
          trx,
          auth,
          o,
          'sales_order.confirmed',
          { baseRate: saved.base_rate, baseNetTotal: saved.base_net_total },
          meta,
        );
        return loadOrder(trx, o.id, perms);
      }),

    /**
     * Draft or confirmed -> cancelled, with a reason.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {CancelInput} input @param {RequestMeta} meta
     */
    cancel: (auth, perms, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const o = await lockedOrder(
          trx,
          auth,
          perms,
          id,
          input.version,
          ['draft', 'confirmed'],
          () =>
            new AppError(
              'INVALID_STATUS',
              409,
              'Only a draft or confirmed sales order can be cancelled.',
            ),
        );
        await update(trx, o.id, o.version, {
          status: 'cancelled',
          cancelled_at: trx.fn.now(),
          cancel_reason: input.reason,
        });
        await audit(
          trx,
          auth,
          o,
          'sales_order.cancelled',
          { fromStatus: o.status, reason: input.reason },
          meta,
        );
        return loadOrder(trx, o.id, perms);
      }),
  };
}

/** @typedef {ReturnType<typeof createSalesOrderService>} SalesOrderService */
