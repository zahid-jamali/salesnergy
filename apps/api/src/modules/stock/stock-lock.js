// @ts-check
// One rule for every change of stock (goods receipts, deliveries, returns, cancellations, adjustments):
// take the product's stock lock first, then read on-hand, then write the movement, all in the same
// transaction. Stock never goes below zero (owner's decision, docs/planning/open-decisions.md).
import Decimal from 'decimal.js';
import { AppError } from '../../lib/errors.js';

/**
 * Waits until no other transaction changes this product's stock, until this transaction ends.
 * @param {import('knex').Knex.Transaction} trx @param {string} tenantId @param {string} productId
 */
export async function lockProductStock(trx, tenantId, productId) {
  await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`stock:${tenantId}:${productId}`]);
}

/**
 * Quantity on hand as exact text (3 decimals). Call after lockProductStock.
 * @param {import('knex').Knex.Transaction} trx @param {string} productId
 */
export async function onHandQuantity(trx, productId) {
  const row = await trx('stock_movements')
    .where({ product_id: productId })
    .first(trx.raw('coalesce(sum(quantity_delta), 0)::numeric(18,3)::text as on_hand'));
  return /** @type {string} */ (row?.on_hand ?? '0.000');
}

/**
 * Locks the product and refuses a change that would take stock below zero.
 * @param {import('knex').Knex.Transaction} trx @param {string} tenantId @param {string} productId
 * @param {string} delta signed quantity as text, e.g. "-2" for goods going out
 * @param {string} [productName] for the message
 * @returns {Promise<{ before: string, after: string }>}
 */
export async function checkStockChange(trx, tenantId, productId, delta, productName) {
  await lockProductStock(trx, tenantId, productId);
  const before = await onHandQuantity(trx, productId);
  const after = new Decimal(before).plus(new Decimal(delta));
  if (after.isNegative()) {
    throw new AppError(
      'NOT_ENOUGH_STOCK',
      409,
      `Not enough stock${productName ? ` of ${productName}` : ''}: ${before} on hand.`,
      { productId, onHand: before },
    );
  }
  return { before, after: after.toFixed(3) };
}
