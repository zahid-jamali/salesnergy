// @ts-check
import { Router } from 'express';
import { z } from 'zod';
import {
  adjustSchema,
  createStatementSchema,
  matchSchema,
  statementLineSchema,
  statementListQuerySchema,
  unreconciledQuerySchema,
} from './schemas.js';
import { createBankService } from './service.js';
import { readStatementUpload } from './upload.js';

const idParam = z.object({ id: z.uuid() });
const matchParam = idParam.extend({ matchId: z.uuid() });
const lineParam = idParam.extend({ lineId: z.uuid() });

/** @type {import('express').RequestHandler} */
const privateResponse = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent'),
  requestId: req.res?.locals.requestId,
});

/** @param {{ db: import('knex').Knex, authenticate: import('express').RequestHandler,
 * requirePermission: (key: string) => import('express').RequestHandler,
 * requireWritable: import('express').RequestHandler }} deps */
export function bankRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const r = Router();
  const service = createBankService({ db });
  const read = [privateResponse, authenticate, requirePermission('finance.bank.reconcile')];
  const write = [...read, requireWritable];

  r.get('/bank-reconciliation/options', ...read, async (_req, res) => {
    res.json({
      data: {
        ...(await service.options(res.locals.auth)),
        readOnly: res.locals.entitlements.subscription.isSuspended,
      },
    });
  });

  r.get('/bank-statements', ...read, async (req, res) => {
    const query = statementListQuerySchema.parse(req.query);
    res.json({ data: await service.list(res.locals.auth, query) });
  });

  r.post('/bank-statements', ...write, async (req, res) => {
    const input = req.is('multipart/form-data')
      ? await readStatementUpload(req)
      : { ...createStatementSchema.parse(req.body), source: /** @type {const} */ ('manual') };
    res.status(201).json({ data: await service.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/bank-statements/:id', ...read, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.post('/bank-statements/:id/lines', ...write, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const line = statementLineSchema.parse(req.body);
    res.status(201).json({ data: await service.addLine(res.locals.auth, id, line, metaOf(req)) });
  });

  r.post('/bank-statements/:id/matches', ...write, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = matchSchema.parse(req.body);
    res.status(201).json({ data: await service.match(res.locals.auth, id, input, metaOf(req)) });
  });

  r.delete('/bank-statements/:id/matches/:matchId', ...write, async (req, res) => {
    const { id, matchId } = matchParam.parse(req.params);
    res.json({ data: await service.unmatch(res.locals.auth, id, matchId, metaOf(req)) });
  });

  r.post('/bank-statements/:id/lines/:lineId/adjust', ...write, async (req, res) => {
    const { id, lineId } = lineParam.parse(req.params);
    const input = adjustSchema.parse(req.body);
    res.json({ data: await service.adjust(res.locals.auth, id, lineId, input, metaOf(req)) });
  });

  r.post('/bank-statements/:id/close', ...write, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.close(res.locals.auth, id, metaOf(req)) });
  });

  r.get('/bank-accounts/:id/unreconciled', ...read, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const query = unreconciledQuerySchema.parse(req.query);
    res.json({ data: await service.unreconciled(res.locals.auth, id, query) });
  });

  return r;
}
