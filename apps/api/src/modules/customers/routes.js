// @ts-check
// /api/v1 routes for customers and their contact people (goal 13). Contract: docs/planning/goal-13-plan.md.
// Every route: authenticate, requirePermission(key) (sets the data scope), and requireWritable on writes.
// The service applies the scope to every list and :id route.
import { Router } from 'express';
import { z } from 'zod';
import {
  createContactSchema,
  createCustomerSchema,
  customerListQuerySchema,
  customerOwnerSchema,
  duplicateCheckQuerySchema,
  updateContactSchema,
  updateCustomerSchema,
} from '@salesnergy/shared';
import { createCustomerService } from './service.js';

const idParam = z.object({ id: z.uuid() });
const contactParam = z.object({ id: z.uuid(), contactId: z.uuid() });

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
export function customerRoutes({
  db,
  accessService,
  authenticate,
  requirePermission,
  requireWritable,
}) {
  const service = createCustomerService({ db, accessService });
  const r = Router();
  r.use('/customers', authenticate);

  const view = requirePermission('crm.customer.view');
  const manage = [requirePermission('crm.customer.manage'), requireWritable];
  const assign = [requirePermission('crm.customer.assign'), requireWritable];
  /** @param {import('express').Response} res */
  const perms = (res) => res.locals.access.permissions;

  r.get('/customers', view, async (req, res) => {
    const q = customerListQuerySchema.parse(req.query);
    res.json(await service.list(res.locals.auth, res.locals.scope, q));
  });

  // Before '/customers/:id' so the path is not read as an id.
  r.get(
    '/customers/check-duplicates',
    requirePermission('crm.customer.manage'),
    async (req, res) => {
      const q = duplicateCheckQuerySchema.parse(req.query);
      res.json({ data: await service.checkDuplicates(res.locals.auth, q) });
    },
  );

  r.post('/customers', ...manage, async (req, res) => {
    const input = createCustomerSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await service.create(res.locals.auth, perms(res), input, metaOf(req)) });
  });

  r.get('/customers/:id', view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.get(res.locals.auth, res.locals.scope, id) });
  });

  r.patch('/customers/:id', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateCustomerSchema.parse(req.body);
    res.json({
      data: await service.update(
        res.locals.auth,
        perms(res),
        res.locals.scope,
        id,
        input,
        metaOf(req),
      ),
    });
  });

  r.patch('/customers/:id/owner', ...assign, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { ownerId } = customerOwnerSchema.parse(req.body);
    res.json({
      data: await service.changeOwner(
        res.locals.auth,
        perms(res),
        res.locals.scope,
        id,
        ownerId,
        metaOf(req),
      ),
    });
  });

  for (const [path, status] of /** @type {const} */ ([
    ['archive', 'archived'],
    ['restore', 'active'],
  ])) {
    r.post(`/customers/:id/${path}`, ...manage, async (req, res) => {
      const { id } = idParam.parse(req.params);
      res.json({
        data: await service.setStatus(
          res.locals.auth,
          perms(res),
          res.locals.scope,
          id,
          status,
          metaOf(req),
        ),
      });
    });
  }

  // ---- Contact people ----------------------------------------------------------------------------
  r.get('/customers/:id/contacts', view, async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ data: await service.listContacts(res.locals.auth, res.locals.scope, id) });
  });

  r.post('/customers/:id/contacts', ...manage, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = createContactSchema.parse(req.body);
    res.status(201).json({
      data: await service.createContact(
        res.locals.auth,
        perms(res),
        res.locals.scope,
        id,
        input,
        metaOf(req),
      ),
    });
  });

  r.patch('/customers/:id/contacts/:contactId', ...manage, async (req, res) => {
    const { id, contactId } = contactParam.parse(req.params);
    const input = updateContactSchema.parse(req.body);
    res.json({
      data: await service.updateContact(
        res.locals.auth,
        perms(res),
        res.locals.scope,
        id,
        contactId,
        input,
        metaOf(req),
      ),
    });
  });

  r.delete('/customers/:id/contacts/:contactId', ...manage, async (req, res) => {
    const { id, contactId } = contactParam.parse(req.params);
    await service.deleteContact(
      res.locals.auth,
      perms(res),
      res.locals.scope,
      id,
      contactId,
      metaOf(req),
    );
    res.status(204).end();
  });

  return r;
}
