// @ts-check
// /api/v1 routes for pipeline stages and the deal timeline (goal 14). Contract: docs/planning/goal-14-plan.md.
// Every route: authenticate, requirePermission(key), and requireWritable on writes. The service applies the
// deal scope (deals/access.js). Only these exact paths are defined; the deals module owns the other
// /deals routes.
import { Router } from 'express';
import { z } from 'zod';
import {
  createActivitySchema,
  linkDealFileSchema,
  pipelineStagesSchema,
  updateActivitySchema,
} from '@salesnergy/shared';
import { createPipelineService } from './service.js';

const dealParam = z.object({ id: z.uuid() });
const activityParam = z.object({ id: z.uuid(), activityId: z.uuid() });
const stagesQuery = z.object({ all: z.enum(['0', '1']).optional() });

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
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function pipelineRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createPipelineService({ db, accessService });
  const r = Router();

  const view = [authenticate, requirePermission('crm.deal.view')];
  const manage = [authenticate, requirePermission('crm.deal.manage'), requireWritable];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  r.get('/pipeline/stages', ...view, async (req, res) => {
    const { all } = stagesQuery.parse(req.query);
    res.json({
      data: await service.listStages(res.locals.auth, perms(res), { all: all === '1' }),
    });
  });

  r.put(
    '/pipeline/stages',
    authenticate,
    requirePermission('crm.pipeline.manage'),
    requireWritable,
    async (req, res) => {
      const input = pipelineStagesSchema.parse(req.body);
      res.json({
        data: await service.replaceStages(res.locals.auth, perms(res), input, metaOf(req)),
      });
    },
  );

  r.get('/deals/:id/activities', ...view, async (req, res) => {
    const { id } = dealParam.parse(req.params);
    res.json({ data: await service.listActivities(res.locals.auth, perms(res), id) });
  });

  r.post('/deals/:id/activities', ...manage, async (req, res) => {
    const { id } = dealParam.parse(req.params);
    const input = createActivitySchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.addActivity(res.locals.auth, perms(res), id, input) });
  });

  r.patch('/deals/:id/activities/:activityId', ...manage, async (req, res) => {
    const { id, activityId } = activityParam.parse(req.params);
    const input = updateActivitySchema.parse(req.body);
    res.json({
      data: await service.updateActivity(res.locals.auth, perms(res), id, activityId, input),
    });
  });

  r.delete('/deals/:id/activities/:activityId', ...manage, async (req, res) => {
    const { id, activityId } = activityParam.parse(req.params);
    await service.deleteActivity(res.locals.auth, perms(res), id, activityId, metaOf(req));
    res.status(204).end();
  });

  r.post('/deals/:id/files', ...manage, async (req, res) => {
    const { id } = dealParam.parse(req.params);
    const { fileId } = linkDealFileSchema.parse(req.body);
    res.status(201).json({ data: await service.linkFile(res.locals.auth, perms(res), id, fileId) });
  });

  return r;
}
