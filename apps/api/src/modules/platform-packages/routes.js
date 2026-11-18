// @ts-check
import { Router } from 'express';
import { requirePlatformPermission } from '../../middleware/authenticate-platform.js';

/**
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createPlatformPackagesService>,
 *   authenticatePlatform: import('express').RequestHandler,
 * }} deps
 */
export function platformPackagesRoutes({ service, authenticatePlatform }) {
  const router = Router();
  router.use(authenticatePlatform);

  router.get('/', requirePlatformPermission('platform.tenant.view'), async (_req, res, next) => {
    try {
      const packages = await service.listPackages();
      res.json({ packages });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePlatformPermission('platform.package.manage'), async (req, res, next) => {
    try {
      const actorId = res.locals.platformAuth.userId;
      const pkg = await service.createPackage(req.body, actorId);
      res.status(201).json({ package: pkg });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:code',
    requirePlatformPermission('platform.package.manage'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const pkg = await service.updatePackage(req.params.code, req.body, actorId);
        res.json({ package: pkg });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
