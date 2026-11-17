// @ts-check
import { Router } from 'express';

/**
 * Creates billing and packages routes.
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createEntitlementsService>,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function createBillingRoutes({ service, authenticate, requirePermission }) {
  const router = Router();

  /**
   * GET /api/v1/packages
   * Public or authenticated catalog of packages, features, and prices.
   */
  router.get('/packages', async (_req, res, next) => {
    try {
      const packages = await service.listPackages();
      res.json({ packages });
    } catch (err) {
      next(err);
    }
  });

  /**
   * GET /api/v1/billing/entitlements
   * Returns current tenant's subscription status, effective limits, usage, and enabled features.
   */
  router.get(
    '/billing/entitlements',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const entitlements = await service.getTenantEntitlements(auth.tenantId, auth.userId);
        res.json(entitlements);
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/subscription
   * Returns current tenant's subscription details and package summary.
   */
  router.get(
    '/billing/subscription',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const data = await service.getTenantEntitlements(auth.tenantId, auth.userId);
        res.json({
          subscription: data.subscription,
          package: data.package,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
