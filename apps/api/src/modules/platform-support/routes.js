// @ts-check
import { Router } from 'express';
import { requirePlatformPermission } from '../../middleware/authenticate-platform.js';

/**
 * Platform support routes (mounted at /api/v1/platform/support)
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createPlatformSupportService>,
 *   authenticatePlatform: import('express').RequestHandler,
 * }} deps
 */
export function platformSupportRoutes({ service, authenticatePlatform }) {
  const router = Router();
  router.use(authenticatePlatform);

  router.get(
    '/sessions',
    requirePlatformPermission('platform.support.access'),
    async (_req, res, next) => {
      try {
        const sessions = await service.listActiveGrants();
        res.json({ sessions });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:tenantId/diagnostics',
    requirePlatformPermission('platform.support.access'),
    async (req, res, next) => {
      try {
        const actorId = res.locals.platformAuth.userId;
        const diagnostics = await service.getTenantDiagnostics(req.params.tenantId, actorId);
        res.json({ diagnostics });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

/**
 * Company-side support consent routes (mounted at /api/v1/company/support)
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createPlatformSupportService>,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function companySupportRoutes({ service, authenticate, requirePermission }) {
  const router = Router();
  router.use(authenticate);

  router.get('/grant', requirePermission('company.settings.view'), async (_req, res, next) => {
    try {
      const grant = await service.getActiveCompanyGrant(res.locals.auth);
      res.json(grant);
    } catch (err) {
      next(err);
    }
  });

  router.post('/grant', requirePermission('company.settings.update'), async (req, res, next) => {
    try {
      const grant = await service.createCompanyGrant(res.locals.auth, req.body);
      res.status(201).json({ grant });
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    '/grant/:id',
    requirePermission('company.settings.update'),
    async (req, res, next) => {
      try {
        const grant = await service.revokeCompanyGrant(res.locals.auth, req.params.id);
        res.json({ grant });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
