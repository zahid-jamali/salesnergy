// @ts-check
// /api/v1 routes for invoices and credit notes (goal 19). Contract: docs/planning/goal-19-plan.md.
// `authenticate` here signs in AND checks the finance package feature (see app.js). Every route then
// checks finance.invoice.view or finance.invoice.manage (unscoped: finance is company-wide), and writes
// also requireWritable. Mounted at /api/v1, so middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  cancelInvoiceSchema,
  createCreditNoteSchema,
  createInvoiceSchema,
  creditNoteListQuerySchema,
  invoiceListQuerySchema,
  postCreditNoteSchema,
  postInvoiceSchema,
  updateInvoiceSchema,
} from '@salesnergy/shared';
import { createTemplatesService } from '../settings/templates-service.js';
import { createInvoiceService } from './service.js';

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
export function invoiceRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createInvoiceService({ db });
  const templates = createTemplatesService({ db });
  const r = Router();

  const view = [authenticate, requirePermission('finance.invoice.view')];
  const manage = [authenticate, requirePermission('finance.invoice.manage'), requireWritable];

  // Invoices
  r.get('/invoices', ...view, async (req, res) => {
    const q = invoiceListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, q));
  });

  r.post('/invoices', ...manage, async (req, res) => {
    const input = createInvoiceSchema.parse(req.body);
    res.status(201).json({ data: await service.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/invoices/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.patch('/invoices/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateInvoiceSchema.parse(req.body);
    res.json({ data: await service.update(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/invoices/:id/post', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = postInvoiceSchema.parse(req.body);
    res.json({ data: await service.post(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/invoices/:id/cancel', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = cancelInvoiceSchema.parse(req.body);
    res.json({ data: await service.cancel(res.locals.auth, id, input, metaOf(req)) });
  });

  // The print page: company details and the invoice template (the same shapes as the template
  // preview, without needing settings permissions) plus the posted invoice.
  r.get('/invoices/:id/print', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const invoice = await service.printable(res.locals.auth, id);
    const { company, template } = await templates.preview(res.locals.auth, 'invoice');
    res.json({ data: { company, template, invoice } });
  });

  // Credit notes
  r.get('/credit-notes', ...view, async (req, res) => {
    const q = creditNoteListQuerySchema.parse(req.query);
    res.json(await service.listCreditNotes(res.locals.auth, q));
  });

  r.post('/credit-notes', ...manage, async (req, res) => {
    const input = createCreditNoteSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.createCreditNote(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/credit-notes/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.getCreditNote(res.locals.auth, id) });
  });

  r.post('/credit-notes/:id/post', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = postCreditNoteSchema.parse(req.body);
    res.json({ data: await service.postCreditNote(res.locals.auth, id, input, metaOf(req)) });
  });

  return r;
}
