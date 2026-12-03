// @ts-check
// /api/v1 routes for goal 17 stock. Every route: authenticate (sign-in + the 'operations' package
// feature), requirePermission(key), and requireWritable on writes. Adjusting stock needs
// ops.stock.adjust; receiving goods (ops.stock.manage) is on the purchase order routes.
import { Router } from 'express';
import {
  stockAdjustSchema,
  stockListQuerySchema,
  stockSerialQuerySchema,
} from '@salesnergy/shared';
import { createStockService } from './service.js';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   db: import('knex').Knex,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function stockRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createStockService({ db });
  const r = Router();
  const view = [authenticate, requirePermission('ops.stock.view')];
  const adjust = [authenticate, requirePermission('ops.stock.adjust'), requireWritable];

  r.get('/stock', ...view, async (req, res) => {
    const q = stockListQuerySchema.parse(req.query);
    res.json(await service.listOnHand(res.locals.auth, q));
  });

  r.get('/stock/movements', ...view, async (req, res) => {
    const q = stockListQuerySchema.parse(req.query);
    res.json(await service.listMovements(res.locals.auth, q));
  });

  r.get('/stock/serials', ...view, async (req, res) => {
    const q = stockSerialQuerySchema.parse(req.query);
    res.json(await service.listSerials(res.locals.auth, q));
  });

  r.post('/stock/adjust', ...adjust, async (req, res) => {
    const input = stockAdjustSchema.parse(req.body);
    res.status(201).json({ data: await service.adjust(res.locals.auth, input, metaOf(req)) });
  });

  return r;
}
