// @ts-check
// Goal 18 routes. app.js signs in and checks the 'operations' package feature before these run; each
// route then checks its permission, and writes are refused for a suspended company.
import { Router } from 'express';
import { z } from 'zod';
import {
  dnCancelSchema,
  dnCreateSchema,
  dnDeliverSchema,
  dnListQuerySchema,
  dnReturnSchema,
} from '@salesnergy/shared';
import { createDeliveryNoteService } from './service.js';

const idParam = z.object({ id: z.uuid() });
/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: req.res?.locals.requestId,
});

/**
 * @param {{
 *   db: import('knex').Knex,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function deliveryNoteRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createDeliveryNoteService({ db });
  const r = Router();
  const view = [authenticate, requirePermission('ops.delivery.view')];
  const manage = [authenticate, requirePermission('ops.delivery.manage'), requireWritable];

  r.get('/delivery-notes', ...view, async (req, res) => {
    const q = dnListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, q));
  });

  r.post('/delivery-notes', ...manage, async (req, res) => {
    const input = dnCreateSchema.parse(req.body);
    res.status(201).json({ data: await service.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/delivery-notes/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.post('/delivery-notes/:id/deliver', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = dnDeliverSchema.parse(req.body);
    res.json({ data: await service.deliver(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/delivery-notes/:id/cancel', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = dnCancelSchema.parse(req.body);
    res.json({ data: await service.cancel(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/delivery-notes/:id/returns', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = dnReturnSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.recordReturn(res.locals.auth, id, input, metaOf(req)) });
  });

  return r;
}
