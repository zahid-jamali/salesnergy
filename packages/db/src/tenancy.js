// @ts-check
// Tenant context and the single entry point for tenant data access (docs/architecture/multi-tenancy-and-rls.md).
import { AsyncLocalStorage } from 'node:async_hooks';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @typedef {{ tenantId: string, userId?: string }} TenantContext */

/** @type {AsyncLocalStorage<Readonly<TenantContext>>} */
const storage = new AsyncLocalStorage();

/**
 * Runs `fn` with a tenant context. The tenant id must come from the verified session, never the client.
 * @template T
 * @param {TenantContext} context
 * @param {() => T} fn
 * @returns {T}
 */
export function runInTenantContext(context, fn) {
  if (!context || !UUID.test(context.tenantId ?? '')) {
    throw new Error('runInTenantContext needs a valid tenantId');
  }
  if (context.userId !== undefined && !UUID.test(context.userId)) {
    throw new Error('runInTenantContext got an invalid userId');
  }
  return storage.run(Object.freeze({ tenantId: context.tenantId, userId: context.userId }), fn);
}

/** @returns {Readonly<TenantContext> | undefined} */
export function getTenantContext() {
  return storage.getStore();
}

/**
 * Runs `fn` in a transaction scoped to the current tenant. All tenant table access must go through here.
 * `set_config(..., true)` is transaction-local, so the setting never leaks to the next user of the pooled connection.
 * Do not nest calls; pass the `trx` down instead.
 * @template T
 * @param {import('knex').Knex} db Knex instance connected as the app role.
 * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
 * @param {import('knex').Knex.TransactionConfig} [options]
 * @returns {Promise<T>}
 */
export async function withTenant(db, fn, options) {
  const context = storage.getStore();
  if (!context) {
    throw new Error('withTenant called without a tenant context');
  }
  return db.transaction(async (trx) => {
    await trx.raw(
      "select set_config('app.tenant_id', ?, true), set_config('app.user_id', ?, true)",
      [context.tenantId, context.userId ?? ''],
    );
    return fn(trx);
  }, options);
}
