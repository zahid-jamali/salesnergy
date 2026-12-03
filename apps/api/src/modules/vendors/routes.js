// @ts-check
import { Router } from 'express';
import { z } from 'zod';
import {
  vendorContactSchema,
  vendorCreateSchema,
  vendorListQuerySchema,
  vendorStatusSchema,
  vendorUpdateSchema,
} from '@salesnergy/shared';
import { createVendorService } from './service.js';

const idParam = z.object({ id: z.uuid() });
const contactParam = z.object({ id: z.uuid(), contactId: z.uuid() });

const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: req.res?.locals.requestId,
});

export function vendorRoutes({ db, authenticate, requirePermission, requireWritable }) {
  const service = createVendorService({ db });
  const r = Router();
  const view = [authenticate, requirePermission('ops.vendor.view')];
  const manage = [authenticate, requirePermission('ops.vendor.manage'), requireWritable];

  r.get('/vendors', ...view, async (req, res) => {
    const q = vendorListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, q));
  });

  r.post('/vendors', ...manage, async (req, res) => {
    const input = vendorCreateSchema.parse(req.body);
    res.status(201).json({ data: await service.create(res.locals.auth, input, metaOf(req)) });
  });

  r.get('/vendors/:id', ...view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, id) });
  });

  r.patch('/vendors/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = vendorUpdateSchema.parse(req.body);
    res.json({ data: await service.update(res.locals.auth, id, input, metaOf(req)) });
  });

  r.post('/vendors/:id/archive', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = vendorStatusSchema.parse(req.body);
    res.json({
      data: await service.setStatus(res.locals.auth, id, 'archived', version, metaOf(req)),
    });
  });

  r.post('/vendors/:id/restore', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = vendorStatusSchema.parse(req.body);
    res.json({
      data: await service.setStatus(res.locals.auth, id, 'active', version, metaOf(req)),
    });
  });

  r.post('/vendors/:id/contacts', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = vendorContactSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.addContact(res.locals.auth, id, input, metaOf(req)) });
  });

  r.patch('/vendors/:id/contacts/:contactId', ...manage, async (req, res) => {
    const { id, contactId } = contactParam.parse(req.params);
    const input = vendorContactSchema.parse(req.body);
    res.json({
      data: await service.updateContact(res.locals.auth, id, contactId, input, metaOf(req)),
    });
  });

  r.delete('/vendors/:id/contacts/:contactId', ...manage, async (req, res) => {
    const { id, contactId } = contactParam.parse(req.params);
    await service.deleteContact(res.locals.auth, id, contactId, metaOf(req));
    res.status(204).end();
  });

  return r;
}
