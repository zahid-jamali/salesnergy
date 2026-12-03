// @ts-check
// /api/v1 routes for sales targets (goal 16). Contract: docs/planning/goal-16-plan.md.
// Every route: authenticate, requirePermission(key) (sets the data scope), and requireWritable on writes.
// The service checks the target person against the view and manage scopes.
import { Router } from 'express';
import { z } from 'zod';
import { setTargetSchema, targetPeriodQuerySchema } from '@salesnergy/shared';
import { createTargetService } from './service.js';

const idParam = z.object({ id: z.uuid() });

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 *   entitlementsService: ReturnType<typeof import('../billing/service.js').createEntitlementsService>,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function targetRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createTargetService({ db, accessService });
  const r = Router();
  r.use('/targets', authenticate);

  const view = requirePermission('sales.target.view');
  const manage = [requirePermission('sales.target.manage'), requireWritable];

  r.get('/targets', view, async (req, res) => {
    const q = targetPeriodQuerySchema.parse(req.query);
    res.json({ data: await service.list(res.locals.auth, res.locals.scope, q) });
  });

  // Before any '/targets/:id' route so the path is not read as an id.
  r.get('/targets/leaderboard', view, async (req, res) => {
    const q = targetPeriodQuerySchema.parse(req.query);
    res.json({ data: await service.leaderboard(res.locals.auth, res.locals.scope, q) });
  });

  r.put('/targets', ...manage, async (req, res) => {
    const input = setTargetSchema.parse(req.body);
    res.json({
      data: await service.set(res.locals.auth, res.locals.access, input, metaOf(req)),
    });
  });

  r.delete('/targets/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    await service.remove(res.locals.auth, res.locals.access, id, metaOf(req));
    res.status(204).end();
  });

  return r;
}
