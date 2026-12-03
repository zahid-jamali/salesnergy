// @ts-check
// Stock on hand, movements ledger, serials and manual adjustments (goal 17).
// Rules:
// - Stock never goes below zero. Every change takes the product's stock lock (stock-lock.js) inside the
//   transaction: checkStockChange for decreases, lockProductStock for increases.
// - A product is serial-tracked once it has any serial number. Adjusting it lists the serials: a
//   decrease names exactly that many in-stock serials (they become written_off), an increase names the
//   new serials.
// - Adjusting needs ops.stock.adjust (only Company Manager and Operations Manager by default).
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { decAdd, decCmp, decIsInteger } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { checkStockChange, lockProductStock, onHandQuantity } from './stock-lock.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */

/** @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003') {
    return new AppError('AMOUNT_TOO_LARGE', 400, 'A quantity is too large.');
  }
  if (err?.code === '23505' && err.constraint === 'stock_serials_unique_key') {
    return new AppError(
      'DUPLICATE_SERIAL',
      409,
      'One of these serial numbers already exists for this product.',
    );
  }
  return err;
}

const serialError = (/** @type {string} */ code, /** @type {string} */ msg) =>
  new AppError(code, 400, msg);

/** @param {{ db: import('knex').Knex }} deps */
export function createStockService({ db }) {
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

  /** @param {{ rows: any[], total: number }} r @param {{ page: number, pageSize: number }} q */
  const paged = (r, q) => ({
    data: r.rows,
    meta: { page: q.page, pageSize: q.pageSize, total: r.total },
  });

  return {
    /** @param {AuthContext} auth @param {any} q */
    listOnHand: (auth, q) => inTenant(auth, async (trx) => paged(await repo.listOnHand(trx, q), q)),

    /** @param {AuthContext} auth @param {any} q */
    listMovements: (auth, q) =>
      inTenant(auth, async (trx) => paged(await repo.listMovements(trx, q), q)),

    /** @param {AuthContext} auth @param {any} q */
    listSerials: (auth, q) =>
      inTenant(auth, async (trx) => paged(await repo.listSerials(trx, q), q)),

    /**
     * Records a manual stock adjustment with a reason.
     * @param {AuthContext} auth
     * @param {{ productId: string, quantityDelta: string, notes: string, serialNumbers: string[] }} input
     * @param {RequestMeta} meta
     */
    adjust: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const product = await repo.getProduct(trx, input.productId);
        if (!product) throw new AppError('NOT_FOUND', 404, 'This product was not found.');
        const decrease = input.quantityDelta.startsWith('-');
        const amount = decrease ? input.quantityDelta.slice(1) : input.quantityDelta;
        const serials = input.serialNumbers;

        // Lock first, so the on-hand figure and the serial rows cannot change under us.
        let before;
        let after;
        if (decrease) {
          ({ before, after } = await checkStockChange(
            trx,
            auth.tenantId,
            product.id,
            input.quantityDelta,
            product.name,
          ));
        } else {
          await lockProductStock(trx, auth.tenantId, product.id);
          before = await onHandQuantity(trx, product.id);
          after = decAdd(before, input.quantityDelta);
        }

        const tracked = await repo.isSerialTracked(trx, product.id);
        if (tracked || serials.length > 0) {
          if (!decIsInteger(amount) || decCmp(serials.length, amount) !== 0) {
            throw serialError(
              serials.length === 0 ? 'SERIALS_REQUIRED' : 'SERIAL_COUNT_MISMATCH',
              `This product has serial numbers: list exactly ${amount} serial number(s).`,
            );
          }
          if (new Set(serials).size !== serials.length) {
            throw serialError('DUPLICATE_SERIAL', 'A serial number is listed twice.');
          }
        }

        const movement = await repo.insertMovement(trx, {
          tenant_id: auth.tenantId,
          product_id: product.id,
          movement_type: 'adjustment',
          quantity_delta: input.quantityDelta,
          reference_type: 'manual_adjustment',
          notes: input.notes,
          created_by: auth.userId,
        });

        if (serials.length > 0 && decrease) {
          const rows = await repo.lockInStockSerials(trx, product.id, serials);
          if (rows.length !== serials.length) {
            throw serialError(
              'SERIAL_NOT_IN_STOCK',
              'One or more of these serial numbers are not in stock for this product.',
            );
          }
          await repo.writeOffSerials(
            trx,
            rows.map((r) => r.id),
            input.notes.slice(0, 500),
          );
        } else if (serials.length > 0) {
          await repo.insertSerials(
            trx,
            serials.map((sn) => ({
              tenant_id: auth.tenantId,
              product_id: product.id,
              serial_number: sn,
              status: 'in_stock',
              notes: input.notes.slice(0, 500),
              created_by: auth.userId,
            })),
          );
        }

        await recordAudit(trx, auth.tenantId, {
          actorUserId: auth.userId,
          action: 'stock.adjusted',
          entityType: 'product',
          entityId: product.id,
          oldValues: { onHand: before },
          newValues: {
            onHand: after,
            quantityDelta: input.quantityDelta,
            notes: input.notes,
            movementId: movement.id,
            serialNumbers: serials,
          },
          meta,
        });

        return {
          id: movement.id,
          productId: movement.product_id,
          quantityDelta: movement.quantity_delta,
          onHandBefore: before,
          onHandAfter: after,
          notes: movement.notes,
          serialNumbers: serials,
          createdAt: movement.created_at,
        };
      }),
  };
}
