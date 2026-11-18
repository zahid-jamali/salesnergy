// @ts-check
import { Router } from 'express';
import { requirePlatformPermission } from '../../middleware/authenticate-platform.js';

/**
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createPlatformUsersService>,
 *   authenticatePlatform: import('express').RequestHandler,
 * }} deps
 */
export function platformUsersRoutes({ service, authenticatePlatform }) {
  const router = Router();
  router.use(authenticatePlatform);

  router.get('/', requirePlatformPermission('platform.user.manage'), async (_req, res, next) => {
    try {
      const users = await service.listUsers();
      res.json({ users });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePlatformPermission('platform.user.manage'), async (req, res, next) => {
    try {
      const actorId = res.locals.platformAuth.userId;
      const result = await service.createManager(req.body, actorId);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:id',
    requirePlatformPermission('platform.user.manage'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const result = await service.updateManager(req.params.id, req.body, actorId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/:id/reset-2fa',
    requirePlatformPermission('platform.user.manage'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const result = await service.resetManager2fa(req.params.id, actorId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
