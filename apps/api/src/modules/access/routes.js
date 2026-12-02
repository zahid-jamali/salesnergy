// @ts-check
// /api/v1 routes for access control. Every route: authenticate, then requirePermission(key); list and
// :id routes apply the data scope in the service.
import { Router } from 'express';
import * as s from './schema.js';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   accessService: import('./service.js').AccessService,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function accessRoutes({ accessService, authenticate, requirePermission }) {
  const r = Router();
  r.use(authenticate);

  // What the signed-in user may do (the web app shows or hides controls from this).
  r.get('/access/me', async (_req, res) => {
    const access = (res.locals.access ??= await accessService.getAccess(res.locals.auth));
    res.json(access);
  });

  // ---- People ------------------------------------------------------------------------------------
  r.get('/users', requirePermission('company.user.view'), async (_req, res) => {
    res.json({ data: await accessService.listUsers(res.locals.auth, res.locals.scope) });
  });

  r.get('/users/seats', requirePermission('company.user.view'), async (_req, res) => {
    res.json({ data: await accessService.getSeatUsage(res.locals.auth) });
  });

  // Invite: the person receives an email link and chooses their own password.
  r.post('/users', requirePermission('company.user.manage'), async (req, res) => {
    const input = s.inviteUserSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await accessService.inviteUser(res.locals.auth, input, metaOf(req)) });
  });

  r.post('/users/:id/invitation', requirePermission('company.user.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    await accessService.resendInvitation(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  r.delete('/users/:id/invitation', requirePermission('company.user.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    await accessService.cancelInvitation(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  r.get('/users/:id', requirePermission('company.user.view'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    res.json({ data: await accessService.getUser(res.locals.auth, res.locals.scope, id) });
  });

  r.patch('/users/:id', requirePermission('company.user.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    const input = s.updateUserSchema.parse(req.body);
    res.json({ data: await accessService.updateUser(res.locals.auth, id, input, metaOf(req)) });
  });

  r.patch('/users/:id/status', requirePermission('company.user.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    const { status } = s.setUserStatusSchema.parse(req.body);
    res.json({
      data: await accessService.setUserStatus(res.locals.auth, id, status, metaOf(req)),
    });
  });

  r.put('/users/:id/roles', requirePermission('company.role.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    const { roleIds } = s.userRolesSchema.parse(req.body);
    res.json({ data: await accessService.setUserRoles(res.locals.auth, id, roleIds, metaOf(req)) });
  });

  r.patch(
    '/users/:id/position',
    requirePermission('company.hierarchy.manage'),
    async (req, res) => {
      const { id } = s.idParam.parse(req.params);
      const input = s.positionSchema.parse(req.body);
      res.json({ data: await accessService.setPosition(res.locals.auth, id, input, metaOf(req)) });
    },
  );

  // ---- Roles ---------------------------------------------------------------------------------------
  r.get('/roles', requirePermission('company.role.view'), async (_req, res) => {
    res.json({ data: await accessService.listRoles(res.locals.auth) });
  });

  r.post('/roles', requirePermission('company.role.manage'), async (req, res) => {
    const input = s.createRoleSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await accessService.createRole(res.locals.auth, input, metaOf(req)) });
  });

  r.patch('/roles/:id', requirePermission('company.role.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    const input = s.updateRoleSchema.parse(req.body);
    res.json({ data: await accessService.updateRole(res.locals.auth, id, input, metaOf(req)) });
  });

  r.delete('/roles/:id', requirePermission('company.role.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    await accessService.deleteRole(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  // ---- Levels and departments -------------------------------------------------------------------------
  r.get('/hierarchy', requirePermission('company.hierarchy.view'), async (_req, res) => {
    res.json({ data: await accessService.getStructure(res.locals.auth) });
  });

  r.put('/hierarchy/levels', requirePermission('company.hierarchy.manage'), async (req, res) => {
    const { levels } = s.levelsSchema.parse(req.body);
    res.json({ data: await accessService.setLevels(res.locals.auth, levels, metaOf(req)) });
  });

  r.post('/departments', requirePermission('company.hierarchy.manage'), async (req, res) => {
    const { name } = s.departmentSchema.parse(req.body);
    res
      .status(201)
      .json({ data: await accessService.createDepartment(res.locals.auth, name, metaOf(req)) });
  });

  r.patch('/departments/:id', requirePermission('company.hierarchy.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    const { name } = s.departmentSchema.parse(req.body);
    res.json({
      data: await accessService.renameDepartment(res.locals.auth, id, name, metaOf(req)),
    });
  });

  r.delete('/departments/:id', requirePermission('company.hierarchy.manage'), async (req, res) => {
    const { id } = s.idParam.parse(req.params);
    await accessService.deleteDepartment(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  return r;
}

/**
 * /api/v1/invitations: public step of an invitation (the person has no login yet).
 * Mounted before the company routers, which require a login for everything under /api/v1.
 * @param {{ accessService: import('./service.js').AccessService }} deps
 */
export function invitationRoutes({ accessService }) {
  const r = Router();
  r.use((_req, res, next) => {
    res.set('cache-control', 'no-store');
    next();
  });
  r.post('/accept', async (req, res) => {
    const input = s.acceptInvitationSchema.parse(req.body);
    res.json({ data: await accessService.acceptInvitation(input, metaOf(req)) });
  });
  return r;
}
