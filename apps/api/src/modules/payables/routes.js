// @ts-check
// /api/v1 routes for vendor bills, vendor payments and expenses (goal 20 part 2).
// Contract: docs/planning/goal-20-plan.md. `authenticate` here signs in AND checks the finance package
// feature (see app.js). Every route then checks its unscoped finance permission, and writes also
// requireWritable. Approving needs finance.payable.approve (bills and expenses). Mounted at /api/v1, so
// middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  billListQuerySchema,
  createBillSchema,
  createExpenseSchema,
  createVendorPaymentSchema,
  documentActionSchema,
  expenseListQuerySchema,
  updateBillSchema,
  updateExpenseSchema,
  vendorPaymentListQuerySchema,
  voidDocumentSchema,
} from '@salesnergy/shared';
import { createContext } from './common.js';
import { createBillService } from './bills.js';
import { createVendorPaymentService } from './vendor-payments.js';
import { createExpenseService } from './expenses.js';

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
export function payableRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const ctx = createContext(db);
  const bills = createBillService(ctx);
  const payments = createVendorPaymentService(ctx);
  const expenses = createExpenseService(ctx);
  const r = Router();

  const can = (/** @type {string} */ key) => [authenticate, requirePermission(key)];
  const write = (/** @type {string} */ key) => [...can(key), requireWritable];

  /**
   * POST /<base>/:id/<action> for a service method taking (auth, id, input, meta).
   * @param {string} path @param {string} key @param {import('zod').ZodType<any>} schema
   * @param {(auth: any, id: string, input: any, meta: any) => Promise<unknown>} fn
   */
  const action = (path, key, schema, fn) =>
    r.post(path, ...write(key), async (req, res) => {
      const { id } = idParam.parse(req.params);
      const input = schema.parse(req.body);
      res.json({ data: await fn(res.locals.auth, id, input, metaOf(req)) });
    });

  // ---- Bills ----
  r.get('/vendors/:id/open-bills', ...can('finance.payable.view'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await bills.openBills(res.locals.auth, id));
  });

  r.get('/bills', ...can('finance.payable.view'), async (req, res) => {
    res.json(await bills.list(res.locals.auth, billListQuerySchema.parse(req.query)));
  });

  r.post('/bills', ...write('finance.payable.manage'), async (req, res) => {
    const input = createBillSchema.parse(req.body);
    res.status(201).json({ data: await bills.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/bills/:id', ...can('finance.payable.view'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await bills.get(res.locals.auth, id) });
  });

  r.patch('/bills/:id', ...write('finance.payable.manage'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateBillSchema.parse(req.body);
    res.json({ data: await bills.update(res.locals.auth, id, input, metaOf(req)) });
  });

  action('/bills/:id/submit', 'finance.payable.manage', documentActionSchema, bills.submit);
  action('/bills/:id/approve', 'finance.payable.approve', documentActionSchema, bills.approve);
  action('/bills/:id/post', 'finance.payable.manage', documentActionSchema, bills.post);
  action('/bills/:id/void', 'finance.payable.manage', voidDocumentSchema, bills.void);

  // ---- Vendor payments ----
  r.get('/vendor-payments', ...can('finance.payable.view'), async (req, res) => {
    res.json(await payments.list(res.locals.auth, vendorPaymentListQuerySchema.parse(req.query)));
  });

  r.post('/vendor-payments', ...write('finance.payable.manage'), async (req, res) => {
    const input = createVendorPaymentSchema.parse(req.body);
    res.status(201).json({ data: await payments.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/vendor-payments/:id', ...can('finance.payable.view'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await payments.get(res.locals.auth, id) });
  });

  action(
    '/vendor-payments/:id/post',
    'finance.payable.manage',
    documentActionSchema,
    payments.post,
  );
  action('/vendor-payments/:id/void', 'finance.payable.manage', voidDocumentSchema, payments.void);

  // ---- Expenses ----
  r.get('/expenses', ...can('finance.expense.view'), async (req, res) => {
    res.json(await expenses.list(res.locals.auth, expenseListQuerySchema.parse(req.query)));
  });

  r.post('/expenses', ...write('finance.expense.manage'), async (req, res) => {
    const input = createExpenseSchema.parse(req.body);
    res.status(201).json({ data: await expenses.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/expenses/:id', ...can('finance.expense.view'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await expenses.get(res.locals.auth, id) });
  });

  r.patch('/expenses/:id', ...write('finance.expense.manage'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateExpenseSchema.parse(req.body);
    res.json({ data: await expenses.update(res.locals.auth, id, input, metaOf(req)) });
  });

  action('/expenses/:id/submit', 'finance.expense.manage', documentActionSchema, expenses.submit);
  action(
    '/expenses/:id/approve',
    'finance.payable.approve',
    documentActionSchema,
    expenses.approve,
  );
  action('/expenses/:id/post', 'finance.expense.manage', documentActionSchema, expenses.post);
  action('/expenses/:id/void', 'finance.expense.manage', voidDocumentSchema, expenses.void);

  return r;
}
