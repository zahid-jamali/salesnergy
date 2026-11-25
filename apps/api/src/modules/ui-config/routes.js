// @ts-check
// /api/v1/ui-config: company UI settings. "me" routes need only a login (they affect only the user);
// company and role settings need company.ui.manage.
import { Router } from 'express';
import { z } from 'zod';

const versioned = z.object({ config: z.unknown(), version: z.number().int().min(0) });
const versionOnly = z.object({ version: z.number().int().min(1) });

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   service: import('./service.js').UiConfigService,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function uiConfigRoutes({ service, authenticate, requirePermission }) {
  const r = Router();
  r.use(authenticate);
  const manage = requirePermission('company.ui.manage');

  r.get('/me', async (_req, res) => {
    res.json({ data: await service.effective(res.locals.auth) });
  });

  r.put('/me', async (req, res) => {
    await service.saveMine(res.locals.auth, req.body, metaOf(req));
    res.json({ data: await service.effective(res.locals.auth) });
  });

  r.get('/', manage, async (_req, res) => {
    res.json({ data: await service.list(res.locals.auth) });
  });

  r.put('/company', manage, async (req, res) => {
    const { config, version } = versioned.parse(req.body);
    await service.saveCompany(res.locals.auth, config ?? {}, version, metaOf(req));
    res.json({ data: await service.list(res.locals.auth) });
  });

  r.delete('/company', manage, async (req, res) => {
    const { version } = versionOnly.parse(req.body ?? {});
    await service.saveCompany(res.locals.auth, null, version, metaOf(req));
    res.json({ data: await service.list(res.locals.auth) });
  });

  r.put('/roles/:roleId', manage, async (req, res) => {
    const { roleId } = z.object({ roleId: z.string().uuid() }).parse(req.params);
    const { config, version } = versioned.parse(req.body);
    await service.saveRole(res.locals.auth, roleId, config ?? {}, version, metaOf(req));
    res.json({ data: await service.list(res.locals.auth) });
  });

  r.delete('/roles/:roleId', manage, async (req, res) => {
    const { roleId } = z.object({ roleId: z.string().uuid() }).parse(req.params);
    const { version } = versionOnly.parse(req.body ?? {});
    await service.saveRole(res.locals.auth, roleId, null, version, metaOf(req));
    res.json({ data: await service.list(res.locals.auth) });
  });

  return r;
}
