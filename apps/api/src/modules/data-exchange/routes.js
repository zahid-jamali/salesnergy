import express, { Router } from 'express';
import { pipeline } from 'node:stream/promises';
import { salesReportFiltersSchema } from '@salesnergy/shared';
import { z } from 'zod';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { MAX_UPLOAD_BYTES } from './spreadsheet.js';
import { createRateLimiter, rateKey } from '../auth/rate-limit.js';

const dataset = z.enum(['customers', 'products', 'vendors', 'sales']);
const spreadsheetFormat = z.enum(['csv', 'xlsx']);
const uploadQuery = z.object({
  format: spreadsheetFormat,
  mapping: z.string().max(1500).optional(),
});
const mappingSchema = z.record(z.string().regex(/^[a-zA-Z]+$/), z.number().int().min(0).max(39));
const formatSchema = z.enum(['csv', 'xlsx', 'pdf']);
const exportSchema = z
  .object({ dataset, format: formatSchema, filters: salesReportFiltersSchema.optional() })
  .refine(
    (v) => (v.dataset === 'sales' ? Boolean(v.filters) : v.format !== 'pdf'),
    'Choose valid report dates or a spreadsheet format.',
  );
const mime = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
const idFrom = (req) => z.uuid().parse(req.params.id);
const attachment = (res, format, name) =>
  res.set({
    'Cache-Control': 'no-store',
    'Content-Type': mime[format],
    'Content-Disposition': `attachment; filename="${name}"`,
  });

export function dataExchangeRoutes({
  service,
  authenticate,
  requirePermission,
  requireImportExport,
  accessService,
  db,
}) {
  const router = Router();
  const limiter = createRateLimiter(db);
  const rate = (kind, max) => async (_req, res, next) => {
    const { tenantId, userId } = res.locals.auth;
    const retryAfterSeconds = await limiter.hit(rateKey(kind, tenantId, userId), {
      max,
      window: 300,
      block: 300,
    });
    if (retryAfterSeconds)
      throw new AppError('TOO_MANY_ATTEMPTS', 429, 'Please wait before preparing another file.', {
        retryAfterSeconds,
      });
    next();
  };
  router.use(authenticate, requireImportExport, async (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.locals.access = await accessService.getAccess(res.locals.auth);
    const { permissions } = res.locals.access;
    if (!can(permissions, 'data.batch.import') && !can(permissions, 'data.batch.export')) {
      throw new AppError('FORBIDDEN', 403, 'You do not have permission to use file jobs.');
    }
    next();
  });
  const importPermission = requirePermission('data.batch.import');
  router.get('/options', async (_req, res) =>
    res.json({ data: await service.options(res.locals.auth) }),
  );
  router.get('/jobs', async (_req, res) => res.json({ data: await service.list(res.locals.auth) }));
  router.get('/jobs/:id', async (req, res) =>
    res.json({ data: await service.status(res.locals.auth, idFrom(req)) }),
  );
  router.get('/template/:dataset/:format', importPermission, async (req, res) => {
    const name = dataset.parse(req.params.dataset);
    const format = spreadsheetFormat.parse(req.params.format);
    const result = await service.template(res.locals.auth, name, format);
    attachment(res, format, `${name}-template.${format}`).send(result);
  });
  router.post(
    '/preview/:dataset',
    importPermission,
    rate('exchange:preview', 20),
    express.raw({ type: 'application/octet-stream', limit: MAX_UPLOAD_BYTES, inflate: false }),
    async (req, res) => {
      const name = dataset.parse(req.params.dataset);
      const q = uploadQuery.parse(req.query);
      let mapping;
      if (q.mapping) {
        let decoded;
        try {
          decoded = JSON.parse(q.mapping);
        } catch {
          throw new AppError('INVALID_MAPPING', 400, 'Choose the spreadsheet columns again.');
        }
        mapping = mappingSchema.parse(decoded);
      }
      const data = await service.inspect(
        res.locals.auth,
        name,
        req.body,
        `table.${q.format}`,
        mapping,
      );
      res.status(mapping ? 201 : 200).json({ data });
    },
  );
  router.post('/jobs/:id/commit', importPermission, async (req, res) => {
    res.status(202).json({ data: await service.startImport(res.locals.auth, idFrom(req)) });
  });
  router.post('/jobs/:id/rollback', importPermission, async (req, res) => {
    res.json({ data: await service.rollback(res.locals.auth, idFrom(req)) });
  });
  router.post(
    '/exports',
    requirePermission('data.batch.export'),
    rate('exchange:export', 12),
    async (req, res) => {
      const input = exportSchema.parse(req.body);
      res.status(202).json({
        data: await service.requestExport(
          res.locals.auth,
          input.dataset,
          input.format,
          input.filters,
        ),
      });
    },
  );
  router.get('/jobs/:id/download', requirePermission('data.batch.export'), async (req, res) => {
    const result = await service.download(res.locals.auth, idFrom(req));
    attachment(res, result.format, result.name);
    await pipeline(result.stream, res);
  });
  return router;
}
