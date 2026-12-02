// @ts-check
// Route guard for writes: a suspended company is read-only (docs/product/packages-and-billing.md).
// Runs after `authenticate`. Reuses entitlements already loaded for this request.
import { AppError } from '../lib/errors.js';

/**
 * @param {ReturnType<typeof import('../modules/billing/service.js').createEntitlementsService>} entitlementsService
 * @returns {import('express').RequestHandler}
 */
export function createRequireWritable(entitlementsService) {
  return async (_req, res, next) => {
    try {
      const auth = res.locals.auth;
      res.locals.entitlements ??= await entitlementsService.getTenantEntitlements(
        auth.tenantId,
        auth.userId,
      );
      if (res.locals.entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company account is suspended. You can look at your data but not change it. Please renew.',
        );
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
