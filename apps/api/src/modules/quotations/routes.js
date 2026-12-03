// @ts-check
// /api/v1 routes for goal 15 (quotations). Contract: docs/planning/goal-15-plan.md.
// Every route: authenticate, requirePermission(key), and requireWritable on writes. The service applies
// the data scope (quotation owner) to the list and every :id route. This router is mounted at /api/v1,
// so middleware is attached per route, never with r.use().
import { Router } from 'express';
import { z } from 'zod';
import {
  acceptQuotationSchema,
  approveQuotationSchema,
  createQuotationSchema,
  quotationListQuerySchema,
  quotationSettingsSchema,
  rejectQuotationSchema,
  returnQuotationSchema,
  saveQuotationVersionSchema,
} from '@salesnergy/shared';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { createTemplatesService } from '../settings/templates-service.js';
import { createQuotationService } from './service.js';

const idParam = z.object({ id: z.uuid() });
const printQuery = z.object({ v: z.coerce.number().int().min(1).max(100000).optional() });
const versionParam = z.object({
  id: z.uuid(),
  versionNo: z.coerce.number().int().min(1).max(100000),
});

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/** True when any line of the raw body carries a cost price (null means "not given"). @param {any} body */
const sendsCost = (body) =>
  Array.isArray(body?.sections) &&
  body.sections.some(
    (/** @type {any} */ s) =>
      Array.isArray(s?.lines) &&
      s.lines.some(
        (/** @type {any} */ l) =>
          l && typeof l === 'object' && l.costPrice !== undefined && l.costPrice !== null,
      ),
  );

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 *   entitlementsService: ReturnType<typeof import('../billing/service.js').createEntitlementsService>,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function quotationRoutes({
  db,
  accessService,
  entitlementsService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createQuotationService({ db, accessService });
  const templates = createTemplatesService({ db });
  const r = Router();

  const view = [authenticate, requirePermission('sales.quotation.view')];
  const manage = [authenticate, requirePermission('sales.quotation.manage'), requireWritable];
  const approve = [authenticate, requirePermission('sales.quotation.approve'), requireWritable];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  /** @param {import('express').Response} res */
  const multiBrand = async (res) => {
    const auth = res.locals.auth;
    res.locals.entitlements ??= await entitlementsService.getTenantEntitlements(
      auth.tenantId,
      auth.userId,
    );
    return res.locals.entitlements.features?.multiBrandQuotations === true;
  };

  r.get('/quotations', ...view, async (req, res) => {
    const q = quotationListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, perms(res), q));
  });

  r.post('/quotations', ...manage, async (req, res) => {
    const input = createQuotationSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.create(res.locals.auth, perms(res), input, metaOf(req)) });
  });

  r.get('/quotations/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, perms(res), id) });
  });

  // The print page: company details and the quotation template (the same shapes as the template
  // preview, without needing settings permissions) plus the quotation without any cost or margin.
  r.get('/quotations/:id/print', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { v } = printQuery.parse(req.query);
    // Scope check first, so nothing about the company is read for a quotation the user cannot see.
    const quotation = await service.printable(res.locals.auth, perms(res), id, v);
    const { company, template } = await templates.preview(res.locals.auth, 'quotation');
    res.json({ data: { company, template, quotation } });
  });

  r.get('/quotations/:id/versions/:versionNo', ...view, async (req, res) => {
    const { id, versionNo } = versionParam.parse(req.params);
    res.json({ data: await service.getVersion(res.locals.auth, perms(res), id, versionNo) });
  });

  r.put('/quotations/:id/versions/:versionNo', ...manage, async (req, res) => {
    const { id, versionNo } = versionParam.parse(req.params);
    // Cost price without the cost permission is refused before anything else (even a bad value).
    if (sendsCost(req.body) && !can(perms(res), 'sales.quotation.cost')) {
      throw new AppError('FORBIDDEN', 403, 'You do not have permission to set cost prices.');
    }
    const input = saveQuotationVersionSchema.parse(req.body);
    const opts = { multiBrand: await multiBrand(res) };
    res.json({
      data: await service.save(
        res.locals.auth,
        perms(res),
        id,
        versionNo,
        input,
        opts,
        metaOf(req),
      ),
    });
  });

  r.post('/quotations/:id/submit', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.submit(res.locals.auth, perms(res), id, metaOf(req)) });
  });

  r.post('/quotations/:id/approve', ...approve, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { note } = approveQuotationSchema.parse(req.body ?? {});
    res.json({
      data: await service.decide(res.locals.auth, perms(res), id, 'approve', note, metaOf(req)),
    });
  });

  r.post('/quotations/:id/return', ...approve, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { reason } = returnQuotationSchema.parse(req.body);
    res.json({
      data: await service.decide(res.locals.auth, perms(res), id, 'return', reason, metaOf(req)),
    });
  });

  r.post('/quotations/:id/send', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.send(res.locals.auth, perms(res), id, metaOf(req)) });
  });

  r.post('/quotations/:id/accept', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { selectedSectionIds } = acceptQuotationSchema.parse(req.body ?? {});
    res.json({
      data: await service.accept(res.locals.auth, perms(res), id, selectedSectionIds, metaOf(req)),
    });
  });

  r.post('/quotations/:id/reject', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { reason } = rejectQuotationSchema.parse(req.body);
    res.json({
      data: await service.reject(res.locals.auth, perms(res), id, reason, metaOf(req)),
    });
  });

  r.post('/quotations/:id/revise', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.revise(res.locals.auth, perms(res), id, metaOf(req)) });
  });

  // ---- Company quotation rules ---------------------------------------------------------------------
  r.get(
    '/quotation-settings',
    authenticate,
    requirePermission('company.settings.view'),
    async (_req, res) => {
      res.json({ data: await service.getSettings(res.locals.auth) });
    },
  );

  r.put(
    '/quotation-settings',
    authenticate,
    requirePermission('company.settings.update'),
    requireWritable,
    async (req, res) => {
      const input = quotationSettingsSchema.parse(req.body);
      res.json({ data: await service.updateSettings(res.locals.auth, input, metaOf(req)) });
    },
  );

  return r;
}
