// @ts-check
// /api/v1 routes for receipts, cheques, money accounts and money transfers (goal 20 part 1).
// Contract: docs/planning/goal-20-plan.md. `authenticate` here signs in AND checks the finance package
// feature (see app.js). Every route then checks finance.receipt.view or finance.receipt.manage
// (unscoped: finance is company-wide), and writes also requireWritable. Mounted at /api/v1, so
// middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  bounceChequeSchema,
  clearChequeSchema,
  createReceiptSchema,
  moneyTransferListQuerySchema,
  moneyTransferSchema,
  postReceiptSchema,
  receiptListQuerySchema,
  voidReceiptSchema,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { createReceiptService } from './service.js';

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
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function receiptRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createReceiptService({ db });
  const r = Router();

  const view = [authenticate, requirePermission('finance.receipt.view')];
  const manage = [authenticate, requirePermission('finance.receipt.manage'), requireWritable];

  /**
   * Passes when the user holds any one of the keys (each checked by requirePermission).
   * @param {string[]} keys @returns {import('express').RequestHandler}
   */
  const anyPermission = (keys) => async (req, res, next) => {
    for (const key of keys) {
      let passed = false;
      await requirePermission(key)(req, res, (/** @type {unknown} */ err) => {
        passed = !err;
      });
      if (passed) return next();
    }
    return next(new AppError('FORBIDDEN', 403, 'You do not have permission to do this.'));
  };

  // Money accounts and transfers. The account list is also needed for vendor payments and expenses.
  r.get(
    '/money-accounts',
    authenticate,
    anyPermission(['finance.receipt.view', 'finance.payable.view', 'finance.expense.view']),
    async (_req, res) => {
      res.json(await service.listMoneyAccounts(res.locals.auth));
    },
  );

  r.get('/money-transfers', ...view, async (req, res) => {
    const q = moneyTransferListQuerySchema.parse(req.query);
    res.json(await service.listTransfers(res.locals.auth, q));
  });

  r.post('/money-transfers', ...manage, async (req, res) => {
    const input = moneyTransferSchema.parse(req.body);
    const { created, data } = await service.createTransfer(res.locals.auth, input, metaOf(req));
    res.status(created ? 201 : 200).json({ data });
  });

  // Customer open invoices (for allocating a receipt)
  r.get('/customers/:id/open-invoices', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await service.openInvoices(res.locals.auth, id));
  });

  // Receipts and cheques
  r.get('/receipts', ...view, async (req, res) => {
    const q = receiptListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, q));
  });

  r.post('/receipts', ...manage, async (req, res) => {
    const input = createReceiptSchema.parse(req.body);
    res.status(201).json({ data: await service.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/receipts/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.post('/receipts/:id/post', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = postReceiptSchema.parse(req.body);
    res.json({ data: await service.post(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/receipts/:id/void', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = voidReceiptSchema.parse(req.body);
    res.json({ data: await service.void(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/receipts/:id/clear', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = clearChequeSchema.parse(req.body);
    res.json({ data: await service.clear(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/receipts/:id/bounce', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = bounceChequeSchema.parse(req.body);
    res.json({ data: await service.bounce(res.locals.auth, id, input, metaOf(req)) });
  });

  return r;
}
