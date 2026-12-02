// @ts-check
// /api/v1 routes for brands and products (goal 13). Contract: docs/planning/goal-13-plan.md.
// Every route: authenticate, then requirePermission(key); writes also need a company that is not suspended.
// Catalog permissions are not scoped (one product list per company).
import { Router } from 'express';
import { z } from 'zod';
import {
  brandSchema,
  createProductSchema,
  productListQuerySchema,
  updateBrandSchema,
  updateProductSchema,
} from '@salesnergy/shared';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { createCatalogService } from './service.js';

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
 *   accessService: import('../access/service.js').AccessService,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable: import('express').RequestHandler,
 * }} deps
 */
export function catalogRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createCatalogService({ db });
  const r = Router();
  const canView = [authenticate, requirePermission('catalog.product.view')];
  const canManage = [authenticate, requirePermission('catalog.product.manage'), requireWritable];

  /** @param {import('express').Response} res */
  const permsOf = (res) => res.locals.access.permissions;

  /** Cost price without the cost permission is refused before anything else (even a bad value). */
  const costGuard = (
    /** @type {import('express').Request} */ req,
    /** @type {import('express').Response} */ res,
  ) => {
    const sent = Boolean(req.body) && Object.hasOwn(req.body, 'costPrice');
    if (sent && !can(permsOf(res), 'catalog.product.cost')) {
      throw new AppError('FORBIDDEN', 403, 'You do not have permission to set cost prices.');
    }
    return sent;
  };

  // ---- Brands ------------------------------------------------------------------------------------
  r.get('/brands', ...canView, async (_req, res) => {
    res.json({ data: await service.listBrands(res.locals.auth) });
  });

  r.post('/brands', ...canManage, async (req, res) => {
    const input = brandSchema.parse(req.body);
    res.status(201).json({ data: await service.createBrand(res.locals.auth, input, metaOf(req)) });
  });

  r.patch('/brands/:id', ...canManage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateBrandSchema.parse(req.body);
    res.json({ data: await service.updateBrand(res.locals.auth, id, input, metaOf(req)) });
  });

  r.delete('/brands/:id', ...canManage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    await service.deleteBrand(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  // ---- Products ----------------------------------------------------------------------------------
  r.get('/products', ...canView, async (req, res) => {
    const query = productListQuerySchema.parse(req.query);
    res.json(await service.listProducts(res.locals.auth, permsOf(res), query));
  });

  r.get('/products/:id', ...canView, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.getProduct(res.locals.auth, permsOf(res), id) });
  });

  r.post('/products', ...canManage, async (req, res) => {
    // The schema fills costPrice with null when absent, so presence is read from the raw body.
    const costSent = costGuard(req, res);
    const input = createProductSchema.parse(req.body);
    res.status(201).json({
      data: await service.createProduct(
        res.locals.auth,
        permsOf(res),
        input,
        { costSent },
        metaOf(req),
      ),
    });
  });

  r.patch('/products/:id', ...canManage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    costGuard(req, res);
    const input = updateProductSchema.parse(req.body);
    res.json({
      data: await service.updateProduct(res.locals.auth, permsOf(res), id, input, metaOf(req)),
    });
  });

  return r;
}
