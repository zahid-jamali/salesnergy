// @ts-check
// /api/v1 routes for the accounting core (goal 19). Contract: docs/planning/goal-19-plan.md.
// `authenticate` here signs in AND checks the finance package feature (see app.js). Every route then
// checks its finance.* permission, and writes also requireWritable. This router is mounted at /api/v1,
// so middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  createGlAccountSchema,
  createJournalSchema,
  fiscalPeriodQuerySchema,
  fiscalPeriodRefSchema,
  glAccountListQuerySchema,
  journalListQuerySchema,
  ledgerQuerySchema,
  reverseJournalSchema,
  trialBalanceQuerySchema,
  updateGlAccountSchema,
} from '@salesnergy/shared';
import { createAccountingService } from './service.js';

const idParam = z.object({ id: z.uuid() });
const requestKey = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/)
  .optional();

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
export function accountingRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createAccountingService({ db });
  const r = Router();

  /** @param {string} key */
  const read = (key) => [authenticate, requirePermission(key)];
  /** @param {string} key */
  const write = (key) => [authenticate, requirePermission(key), requireWritable];

  // Chart of accounts
  r.get('/gl-accounts', ...read('finance.account.view'), async (req, res) => {
    const q = glAccountListQuerySchema.parse(req.query);
    res.json(await service.listAccounts(res.locals.auth, q));
  });

  r.post('/gl-accounts', ...write('finance.account.manage'), async (req, res) => {
    const input = createGlAccountSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.createAccount(res.locals.auth, input, metaOf(req)) });
  });

  r.patch('/gl-accounts/:id', ...write('finance.account.manage'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateGlAccountSchema.parse(req.body);
    res.json({ data: await service.updateAccount(res.locals.auth, id, input, metaOf(req)) });
  });

  // Fiscal periods
  r.get('/fiscal-periods', ...read('finance.account.view'), async (req, res) => {
    const q = fiscalPeriodQuerySchema.parse(req.query);
    res.json(await service.listPeriods(res.locals.auth, q));
  });

  // By year and number: makes that year's periods first (GET only lists, it never writes).
  r.post('/fiscal-periods/lock', ...write('finance.period.manage'), async (req, res) => {
    const ref = fiscalPeriodRefSchema.parse(req.body);
    res.json({ data: await service.lockPeriod(res.locals.auth, ref, metaOf(req)) });
  });

  r.post('/fiscal-periods/unlock', ...write('finance.period.manage'), async (req, res) => {
    const ref = fiscalPeriodRefSchema.parse(req.body);
    res.json({ data: await service.unlockPeriod(res.locals.auth, ref, metaOf(req)) });
  });

  r.post('/fiscal-periods/:id/lock', ...write('finance.period.manage'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.lockPeriod(res.locals.auth, id, metaOf(req)) });
  });

  r.post('/fiscal-periods/:id/unlock', ...write('finance.period.manage'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.unlockPeriod(res.locals.auth, id, metaOf(req)) });
  });

  // Journals
  r.get('/journals', ...read('finance.journal.view'), async (req, res) => {
    const q = journalListQuerySchema.parse(req.query);
    res.json(await service.listJournals(res.locals.auth, q));
  });

  r.post('/journals', ...write('finance.journal.post'), async (req, res) => {
    const input = createJournalSchema.parse(req.body);
    const key = requestKey.parse(req.get('Idempotency-Key'));
    res
      .status(201)
      .json({ data: await service.postManualJournal(res.locals.auth, input, metaOf(req), key) });
  });

  r.get('/journals/:id', ...read('finance.journal.view'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.getJournal(res.locals.auth, id) });
  });

  r.post('/journals/:id/reverse', ...write('finance.journal.post'), async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = reverseJournalSchema.parse(req.body ?? {});
    res
      .status(201)
      .json({ data: await service.reverseJournal(res.locals.auth, id, input, metaOf(req)) });
  });

  // Ledger and trial balance
  r.get('/ledger', ...read('finance.journal.view'), async (req, res) => {
    const q = ledgerQuerySchema.parse(req.query);
    res.json(await service.ledger(res.locals.auth, q));
  });

  r.get('/trial-balance', ...read('finance.journal.view'), async (req, res) => {
    const q = trialBalanceQuerySchema.parse(req.query);
    res.json(await service.trialBalance(res.locals.auth, q));
  });

  return r;
}
