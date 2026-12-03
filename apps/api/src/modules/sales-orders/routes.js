// @ts-check
// /api/v1 routes for goal 16 (sales orders). Contract: docs/planning/goal-16-plan.md.
// Every route: authenticate, requirePermission(key), and requireWritable on writes. The service applies
// the data scope (order owner) to the list and every :id route. This router is mounted at /api/v1,
// so middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  cancelSalesOrderSchema,
  confirmSalesOrderSchema,
  createSalesOrderSchema,
  salesOrderListQuerySchema,
  updateSalesOrderSchema,
} from '@salesnergy/shared';
import { createSalesOrderService } from './service.js';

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
export function salesOrderRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createSalesOrderService({ db, accessService });
  const r = Router();

  const view = [authenticate, requirePermission('sales.order.view')];
  const manage = [authenticate, requirePermission('sales.order.manage'), requireWritable];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  r.get('/sales-orders', ...view, async (req, res) => {
    const q = salesOrderListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, perms(res), q));
  });

  r.post('/sales-orders', ...manage, async (req, res) => {
    const input = createSalesOrderSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.create(res.locals.auth, perms(res), input, metaOf(req)) });
  });

  r.get('/sales-orders/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, perms(res), id) });
  });

  r.patch('/sales-orders/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateSalesOrderSchema.parse(req.body);
    res.json({ data: await service.update(res.locals.auth, perms(res), id, input, metaOf(req)) });
  });

  r.post('/sales-orders/:id/confirm', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = confirmSalesOrderSchema.parse(req.body);
    res.json({ data: await service.confirm(res.locals.auth, perms(res), id, input, metaOf(req)) });
  });

  r.post('/sales-orders/:id/cancel', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = cancelSalesOrderSchema.parse(req.body);
    res.json({ data: await service.cancel(res.locals.auth, perms(res), id, input, metaOf(req)) });
  });

  return r;
}
