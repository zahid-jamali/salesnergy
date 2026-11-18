// @ts-check
import { Router } from 'express';
import { requirePlatformPermission } from '../../middleware/authenticate-platform.js';

/**
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createPlatformTenantsService>,
 *   authenticatePlatform: import('express').RequestHandler,
 * }} deps
 */
export function platformTenantsRoutes({ service, authenticatePlatform }) {
  const router = Router();
  router.use(authenticatePlatform);

  router.get('/', requirePlatformPermission('platform.tenant.view'), async (req, res, next) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : null;
      const tenants = await service.listTenants(search);
      res.json({ tenants });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', requirePlatformPermission('platform.tenant.view'), async (req, res, next) => {
    try {
      const tenant = await service.getTenant(req.params.id);
      res.json(tenant);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:id/status',
    requirePlatformPermission('platform.tenant.manage'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const result = await service.updateStatus(req.params.id, req.body, actorId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id/subscription',
    requirePlatformPermission('platform.tenant.manage'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const result = await service.updateSubscriptionOverrides(req.params.id, req.body, actorId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
