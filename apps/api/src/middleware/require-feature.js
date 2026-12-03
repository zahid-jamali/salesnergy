// @ts-check
// Route guard: the tenant must have the package feature flag enabled.
// Runs after `authenticate`.
import { AppError } from '../lib/errors.js';

/**
 * @param {ReturnType<typeof import('../modules/billing/service.js').createEntitlementsService>} entitlementsService
 */
export function createRequireFeature(entitlementsService) {
  /**
   * @param {string} featureKey
   * @returns {import('express').RequestHandler}
   */
  return (featureKey) => async (_req, res, next) => {
    try {
      const auth = res.locals.auth;
      if (!auth?.tenantId) {
        throw new AppError('UNAUTHENTICATED', 401, 'Please sign in to access this feature.');
      }
      res.locals.entitlements ??= await entitlementsService.getTenantEntitlements(
        auth.tenantId,
        auth.userId,
      );

      // A suspended company keeps reading its data; writes are stopped by requireWritable.
      if (
        res.locals.entitlements.subscription.isSuspended &&
        !['GET', 'HEAD'].includes(_req.method)
      ) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. Read-only access only.',
        );
      }

      if (res.locals.entitlements.features[featureKey] !== true) {
        throw new AppError(
          'FEATURE_NOT_IN_PACKAGE',
          403,
          `Your company plan does not include the '${featureKey}' feature. Upgrade your plan to access it.`,
          {
            feature: featureKey,
            currentPackage: res.locals.entitlements.package.code,
          },
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
