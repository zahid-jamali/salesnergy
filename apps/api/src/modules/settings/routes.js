// @ts-check
// /api/v1/settings: company settings. Every route: company login + permission.
import { Router } from 'express';
import { z } from 'zod';
import {
  documentTypeSchema,
  numberSeriesUpdateSchema,
  updateCompanySettingsSchema,
} from '@salesnergy/shared';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   service: import('./service.js').SettingsService,
 *   templates: import('./templates-service.js').TemplatesService,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function settingsRoutes({ service, templates, authenticate, requirePermission }) {
  const r = Router();
  r.use(authenticate);

  r.get('/company', requirePermission('company.settings.view'), async (_req, res) => {
    res.json({ data: await service.getCompany(res.locals.auth) });
  });

  r.put('/company', requirePermission('company.settings.update'), async (req, res) => {
    const input = updateCompanySettingsSchema.parse(req.body);
    res.json({ data: await service.updateCompany(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/numbering', requirePermission('company.settings.view'), async (_req, res) => {
    res.json({ data: await service.listNumberSeries(res.locals.auth) });
  });

  r.put('/numbering', requirePermission('company.settings.update'), async (req, res) => {
    const { series } = numberSeriesUpdateSchema.parse(req.body);
    await service.updateNumberSeries(res.locals.auth, series, metaOf(req));
    res.json({ data: await service.listNumberSeries(res.locals.auth) });
  });

  // ---- Document templates -------------------------------------------------------------------
  const docType = (req) => z.object({ docType: documentTypeSchema }).parse(req.params).docType;
  const versioned = z.object({ template: z.unknown(), version: z.number().int().min(0) });

  r.get('/documents', requirePermission('company.settings.view'), async (_req, res) => {
    res.json({ data: await templates.list(res.locals.auth) });
  });

  r.get('/documents/:docType', requirePermission('company.settings.view'), async (req, res) => {
    res.json({ data: await templates.get(res.locals.auth, docType(req)) });
  });

  r.put('/documents/:docType', requirePermission('company.settings.update'), async (req, res) => {
    const { template, version } = versioned.parse(req.body);
    res.json({
      data: await templates.save(
        res.locals.auth,
        docType(req),
        template ?? {},
        version,
        metaOf(req),
      ),
    });
  });

  r.delete(
    '/documents/:docType',
    requirePermission('company.settings.update'),
    async (req, res) => {
      const { version } = z.object({ version: z.number().int().min(1) }).parse(req.body ?? {});
      res.json({
        data: await templates.save(res.locals.auth, docType(req), null, version, metaOf(req)),
      });
    },
  );

  // Preview of the saved template, or of a draft sent in the body (nothing is saved).
  r.post(
    '/documents/:docType/preview',
    requirePermission('company.settings.view'),
    async (req, res) => {
      const { template } = z.object({ template: z.unknown().optional() }).parse(req.body ?? {});
      res.json({ data: await templates.preview(res.locals.auth, docType(req), template) });
    },
  );

  return r;
}
