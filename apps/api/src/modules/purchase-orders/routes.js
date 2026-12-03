// @ts-check
// /api/v1 routes for goal 17 purchase orders, goods receipts and purchase settings. Contract:
// docs/planning/goal-17-plan.md. Every route: authenticate (sign-in + the 'operations' package feature),
// requirePermission(key), and requireWritable on writes. This router is mounted at /api/v1, so
// middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  grCreateSchema,
  poActionSchema,
  poCreateSchema,
  poListQuerySchema,
  poRejectCancelSchema,
  poSubmitSchema,
  poUpdateSchema,
  purchaseSettingsSchema,
} from '@salesnergy/shared';
import { createPurchaseOrderService } from './service.js';

const idParam = z.object({ id: z.uuid() });
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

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
export function purchaseOrderRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createPurchaseOrderService({ db, accessService });
  const r = Router();
  const view = [authenticate, requirePermission('ops.purchase_order.view')];
  const manage = [authenticate, requirePermission('ops.purchase_order.manage'), requireWritable];
  const approve = [authenticate, requirePermission('ops.purchase_order.approve'), requireWritable];
  const receive = [authenticate, requirePermission('ops.stock.manage'), requireWritable];
  const settingsView = [authenticate, requirePermission('company.settings.view')];
  const settingsUpdate = [
    authenticate,
    requirePermission('company.settings.update'),
    requireWritable,
  ];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  r.get('/purchase-orders', ...view, async (req, res) => {
    const q = poListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, q));
  });

  r.post('/purchase-orders', ...manage, async (req, res) => {
    const input = poCreateSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.create(res.locals.auth, perms(res), input, metaOf(req)) });
  });

  r.get('/purchase-orders/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.patch('/purchase-orders/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = poUpdateSchema.parse(req.body);
    res.json({ data: await service.update(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/purchase-orders/:id/submit', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = poSubmitSchema.parse(req.body);
    res.json({ data: await service.submit(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/purchase-orders/:id/approve', ...approve, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = poActionSchema.parse(req.body);
    res.json({
      data: await service.approve(res.locals.auth, perms(res), id, version, metaOf(req)),
    });
  });

  r.post('/purchase-orders/:id/reject', ...approve, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = poRejectCancelSchema.parse(req.body);
    res.json({ data: await service.reject(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/purchase-orders/:id/send', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = poActionSchema.parse(req.body);
    res.json({ data: await service.send(res.locals.auth, id, version, metaOf(req)) });
  });

  r.post('/purchase-orders/:id/cancel', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = poRejectCancelSchema.parse(req.body);
    res.json({ data: await service.cancel(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/purchase-orders/:id/receipts', ...receive, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = grCreateSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.receiveGoods(res.locals.auth, id, input, metaOf(req)) });
  });

  r.get('/goods-receipts', ...view, async (req, res) => {
    const q = pageQuery.parse(req.query);
    res.json(await service.listReceipts(res.locals.auth, q));
  });

  r.get('/goods-receipts/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.getReceipt(res.locals.auth, id) });
  });

  r.get('/purchase-settings', ...settingsView, async (req, res) => {
    res.json({ data: await service.getSettings(res.locals.auth) });
  });

  r.put('/purchase-settings', ...settingsUpdate, async (req, res) => {
    const input = purchaseSettingsSchema.parse(req.body);
    res.json({ data: await service.updateSettings(res.locals.auth, input, metaOf(req)) });
  });

  return r;
}
