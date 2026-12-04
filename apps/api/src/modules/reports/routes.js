// @ts-check
// /api/v1/reports/* (goal 21). `authenticate` signs in AND checks the finance package feature (see
// app.js). Every report needs finance.report.view. Reports are GET only and never write, so a suspended
// company can still read them (no requireWritable). `format=csv` sends the same report as a CSV file.
import { Router } from 'express';
import { z } from 'zod';
import { toCsv, csvFilename } from './csv.js';
import {
  asOfQuerySchema,
  cashBookQuerySchema,
  customerStatementQuerySchema,
  dayBookQuerySchema,
  profitAndLossQuerySchema,
  rangeQuerySchema,
  vendorStatementQuerySchema,
} from './schema.js';
import { createReportsService } from './service.js';

const optionsQuery = z.object({
  kind: z.enum(['customer', 'vendor', 'money']),
  search: z.string().trim().max(100).default(''),
});

/**
 * @param {{
 *   db: import('knex').Knex,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function reportRoutes({ db, authenticate, requirePermission }) {
  const service = createReportsService({ db });
  const r = Router();
  const can = [authenticate, requirePermission('finance.report.view')];
  r.get('/reports/options', ...can, async (req, res) => {
    const q = optionsQuery.parse(req.query);
    res.set('Cache-Control', 'no-store').json({ data: await service.options(res.locals.auth, q) });
  });

  /** @type {Array<[string, import('zod').ZodType<any>, keyof typeof service]>} */
  const reports = [
    ['trial-balance', asOfQuerySchema, 'trialBalance'],
    ['profit-and-loss', profitAndLossQuerySchema, 'profitAndLoss'],
    ['balance-sheet', asOfQuerySchema, 'balanceSheet'],
    ['cash-flow', rangeQuerySchema, 'cashFlow'],
    ['ar-ageing', asOfQuerySchema, 'arAgeing'],
    ['ap-ageing', asOfQuerySchema, 'apAgeing'],
    ['customer-statement', customerStatementQuerySchema, 'customerStatement'],
    ['vendor-statement', vendorStatementQuerySchema, 'vendorStatement'],
    ['cash-book', cashBookQuerySchema, 'cashBook'],
    ['day-book', dayBookQuerySchema, 'dayBook'],
    ['sales-tax', rangeQuerySchema, 'salesTax'],
    ['withholding', rangeQuerySchema, 'withholding'],
  ];

  for (const [path, schema, method] of reports) {
    r.get(`/reports/${path}`, ...can, async (req, res) => {
      const q = schema.parse(req.query);
      const { data, csv } = await service[method](res.locals.auth, q);
      res.set('Cache-Control', 'no-store');
      if (q.format !== 'csv') return void res.json({ data });
      const filename = csvFilename(csv.name);
      res
        .status(200)
        .set('Content-Type', 'text/csv; charset=utf-8')
        .set('Content-Disposition', `attachment; filename="${filename}"`)
        .send(toCsv(csv.headers, csv.rows));
    });
  }

  return r;
}
