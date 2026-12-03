// @ts-check
// /api/v1 routes for deals (goal 14). Contract: docs/planning/goal-14-plan.md.
// Every route: authenticate, requirePermission(key), and requireWritable on writes. The service applies the
// data scope (via access.js) to the list, the board and every :id route. The pipeline module adds
// /pipeline/stages and /deals/:id/activities|files.
import { Router } from 'express';
import { z } from 'zod';
import {
  createDealSchema,
  dealBoardQuerySchema,
  dealListQuerySchema,
  dealOwnerSchema,
  moveDealStageSchema,
  updateDealSchema,
} from '@salesnergy/shared';
import { createDealService } from './service.js';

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
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function dealRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createDealService({ db, accessService });
  const r = Router();
  r.use('/deals', authenticate);

  const view = requirePermission('crm.deal.view');
  const manage = [requirePermission('crm.deal.manage'), requireWritable];
  const assign = [requirePermission('crm.deal.assign'), requireWritable];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  r.get('/deals', view, async (req, res) => {
    const q = dealListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, perms(res), q));
  });

  // Before '/deals/:id' so the path is not read as an id.
  r.get('/deals/board', view, async (req, res) => {
    const q = dealBoardQuerySchema.parse(req.query);
    res.json({ data: await service.board(res.locals.auth, perms(res), q) });
  });

  r.post('/deals', ...manage, async (req, res) => {
    const input = createDealSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.create(res.locals.auth, perms(res), input, metaOf(req)) });
  });

  r.get('/deals/:id', view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, perms(res), id) });
  });

  r.patch('/deals/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateDealSchema.parse(req.body);
    res.json({
      data: await service.update(res.locals.auth, perms(res), id, input, metaOf(req)),
    });
  });

  r.patch('/deals/:id/owner', ...assign, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { ownerId } = dealOwnerSchema.parse(req.body);
    res.json({
      data: await service.changeOwner(res.locals.auth, perms(res), id, ownerId, metaOf(req)),
    });
  });

  r.post('/deals/:id/stage', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = moveDealStageSchema.parse(req.body);
    res.json({
      data: await service.moveStage(res.locals.auth, perms(res), id, input, metaOf(req)),
    });
  });

  return r;
}
