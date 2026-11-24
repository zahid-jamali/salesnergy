// @ts-check
// /api/v1/settings: company settings. Every route: company login + permission.
import { Router } from 'express';
import { numberSeriesUpdateSchema, updateCompanySettingsSchema } from '@salesnergy/shared';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   service: import('./service.js').SettingsService,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function settingsRoutes({ service, authenticate, requirePermission }) {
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

  return r;
}
