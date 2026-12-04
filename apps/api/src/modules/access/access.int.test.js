// Roles, permissions, data scopes and hierarchy over HTTP against real Postgres with RLS.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { hashPassword } from '../auth/password.js';
import { createAccessService } from './service.js';

const PW = 'river-tiger-77-lamp';

describe.skipIf(!hasAdminUrl)('access control API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const id = {}; // user ids by short name
  const role = {}; // role ids by template key (company A)
  const token = {}; // access tokens by short name
  let bRoles;
  let A;
  let B;

  const as = (who) => ({ authorization: `Bearer ${token[who]}` });
  const get = (who, path) => request(app).get(`/api/v1${path}`).set(as(who));
  const send = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(as(who)).send(body);
  const names = (res) => res.body.data.map((u) => u.fullName).sort();

  beforeAll(async () => {
    t = await createTestDatabase();
    [A, B] = (
      await t
        .ownerDb('tenants')
        .insert([
          { code: 'AAAA', name: 'Alpha' },
          { code: 'BBBB', name: 'Beta' },
        ])
        .returning('id')
    ).map((r) => r.id);

    // Seed roles, levels and departments the way company setup will: app role, inside the company.
    const access = createAccessService({ db: t.appDb });
    const seed = (tenantId) =>
      runInTenantContext({ tenantId }, () =>
        withTenant(t.appDb, (trx) => access.seedCompanyAccess(trx, tenantId)),
      );
    Object.assign(role, await seed(A));
    bRoles = await seed(B);
    expect(await seed(A)).toEqual(role); // safe to run twice

    const ops = await t
      .ownerDb('departments')
      .where({ tenant_id: A, name: 'Operations' })
      .first('id');
    const sales = await t.ownerDb('departments').where({ tenant_id: A, name: 'Sales' }).first('id');
    const hash = await hashPassword(PW);
    // name, tenant, reports to, department, roles
    const people = [
      ['owner', A, null, null, ['owner']],
      ['cm', A, 'owner', null, ['company_manager']],
      ['director', A, 'cm', sales.id, ['sales_director']],
      ['smgr', A, 'director', sales.id, ['sales_manager']],
      ['exec1', A, 'smgr', sales.id, ['sales_executive']],
      ['exec2', A, 'smgr', sales.id, ['sales_executive']],
      ['opsm', A, 'cm', ops.id, ['operations_manager']],
      ['opsx', A, 'opsm', ops.id, ['operations_executive']],
      ['auditor', A, 'owner', null, ['auditor']],
      ['bowner', B, null, null, ['owner']],
    ];
    for (const [name, tenantId, boss, dept, roles] of people) {
      const [row] = await t
        .ownerDb('users')
        .insert({
          tenant_id: tenantId,
          full_name: name,
          email: `${name}@x.test`,
          password_hash: hash,
          reports_to: boss ? id[boss] : null,
          department_id: dept,
        })
        .returning('id');
      id[name] = row.id;
      const map = tenantId === A ? role : bRoles;
      await t
        .ownerDb('user_roles')
        .insert(roles.map((r) => ({ tenant_id: tenantId, user_id: row.id, role_id: map[r] })));
    }

    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'access-int-secret-value-1234567',
      JWT_REFRESH_SECRET: 'access-int-refresh-value-7654321',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
    });
    for (const [name, tenantId] of people) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          companyCode: tenantId === A ? 'AAAA' : 'BBBB',
          identifier: `${name}@x.test`,
          password: PW,
        });
      expect(res.status, name).toBe(200);
      token[name] = res.body.accessToken;
    }
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('what each person may do', () => {
    it('reports effective permissions for the web app', async () => {
      const exec = await get('exec1', '/access/me');
      expect(exec.body.permissions).toEqual({
        'company.user.view': ['own'],
        'company.file.view': ['own'],
        'company.file.upload': null,
        'company.file.delete': ['own'],
        'crm.customer.view': ['own'],
        'crm.customer.manage': ['own'],
        'crm.deal.view': ['own'],
        'crm.deal.manage': ['own'],
        'desk.workspace.use': null,
        'chat.workspace.use': null,
        'notifications.inbox.use': null,
        'sales.quotation.view': ['own'],
        'sales.quotation.manage': ['own'],
        'sales.order.view': ['own'],
        'sales.order.manage': ['own'],
        'sales.target.view': ['own'],
        'catalog.product.view': null,
      });
      expect(exec.body.isOwner).toBe(false);
      const owner = await get('owner', '/access/me');
      expect(owner.body.isOwner).toBe(true);
      expect(owner.body.permissions['company.user.view']).toEqual(['all']);
      expect(owner.body.permissions['company.role.manage']).toBeNull();
      expect(owner.body.permissions['desk.company.publish']).toBeNull();
    });

    it('needs a signed-in user and the right permission', async () => {
      expect((await request(app).get('/api/v1/users')).status).toBe(401);
      expect((await get('exec1', '/roles')).status).toBe(403);
      expect((await send('exec1', 'post', '/roles', { name: 'X' })).status).toBe(403);
      expect(
        (await send('director', 'put', '/hierarchy/levels', { levels: [{ name: 'Top' }] })).status,
      ).toBe(403);
    });
  });

  describe('data scopes on the people list', () => {
    it.each([
      ['exec1', ['exec1']],
      ['smgr', ['exec1', 'exec2', 'smgr']],
      ['director', ['director', 'exec1', 'exec2', 'smgr']],
      ['opsm', ['opsm', 'opsx']],
    ])('%s sees only %j', async (who, expected) => {
      expect(names(await get(who, '/users'))).toEqual(expected);
    });

    it('company manager, auditor and owner see the whole company and nobody from another company', async () => {
      for (const who of ['cm', 'auditor', 'owner']) {
        const list = names(await get(who, '/users'));
        expect(list).toHaveLength(9);
        expect(list).not.toContain('bowner');
      }
    });

    it('gives 404 for a person outside the scope, so ids cannot be probed', async () => {
      expect((await get('exec1', `/users/${id.exec2}`)).status).toBe(404);
      expect((await get('exec1', `/users/${id.exec1}`)).status).toBe(200);
      expect((await get('smgr', `/users/${id.exec2}`)).status).toBe(200);
      expect((await get('cm', `/users/${id.bowner}`)).status).toBe(404);
    });

    it('follows a team when a person moves to another manager', async () => {
      const move = await send('cm', 'patch', `/users/${id.exec2}/position`, {
        reportsToId: id.opsm,
      });
      expect(move.status).toBe(200);
      expect(names(await get('smgr', '/users'))).toEqual(['exec1', 'smgr']);
      expect(names(await get('director', '/users'))).not.toContain('exec2');
      await send('cm', 'patch', `/users/${id.exec2}/position`, { reportsToId: id.smgr });
      expect(names(await get('smgr', '/users'))).toContain('exec2');
    });

    it('moving a manager moves their whole team', async () => {
      await send('cm', 'patch', `/users/${id.smgr}/position`, { reportsToId: id.cm });
      expect(names(await get('director', '/users'))).toEqual(['director']);
      await send('cm', 'patch', `/users/${id.smgr}/position`, { reportsToId: id.director });
      expect(names(await get('director', '/users'))).toEqual([
        'director',
        'exec1',
        'exec2',
        'smgr',
      ]);
    });
  });

  describe('reporting lines and levels', () => {
    it('refuses a loop and a manager from another company', async () => {
      const loop = await send('cm', 'patch', `/users/${id.director}/position`, {
        reportsToId: id.exec1,
      });
      expect(loop.status).toBe(409);
      expect(loop.body.error.message).toMatch(/below them/);
      expect(
        (await send('cm', 'patch', `/users/${id.exec1}/position`, { reportsToId: id.bowner }))
          .status,
      ).toBe(404);
    });

    it('lets the company rename, reorder and add levels, but not remove one in use', async () => {
      const structure = await get('cm', '/hierarchy');
      const levels = structure.body.data.levels;
      expect(levels.map((l) => l.name)).toEqual([
        'Owner',
        'Company Manager',
        'Sales Director',
        'Sales Manager',
        'Sales Executive',
      ]);

      const top = levels[0];
      await send('owner', 'patch', `/users/${id.owner}/position`, { levelId: top.id });
      const swapped = [
        levels[0],
        { ...levels[1], name: 'General Manager' },
        levels[3],
        levels[2],
        levels[4],
        { name: 'Trainee' },
      ];
      const res = await send('cm', 'put', '/hierarchy/levels', { levels: swapped });
      expect(res.status).toBe(200);
      expect(res.body.data.map((l) => l.name)).toEqual([
        'Owner',
        'General Manager',
        'Sales Manager',
        'Sales Director',
        'Sales Executive',
        'Trainee',
      ]);
      const withoutTop = await send('cm', 'put', '/hierarchy/levels', { levels: swapped.slice(1) });
      expect(withoutTop.status).toBe(409);
    });

    it('does not let someone on the top level report to anyone', async () => {
      const res = await send('owner', 'patch', `/users/${id.owner}/position`, {
        reportsToId: id.cm,
      });
      expect(res.status).toBe(409);
    });

    it('manages departments; removing one keeps its people', async () => {
      const dup = await send('cm', 'post', '/departments', { name: 'operations' });
      expect(dup.status).toBe(409);
      const made = await send('cm', 'post', '/departments', { name: 'Support' });
      expect(made.status).toBe(201);
      expect(
        (await send('cm', 'patch', `/departments/${made.body.data.id}`, { name: 'Customer Care' }))
          .status,
      ).toBe(200);
      await send('cm', 'patch', `/users/${id.auditor}/position`, {
        departmentId: made.body.data.id,
      });
      expect((await send('cm', 'delete', `/departments/${made.body.data.id}`)).status).toBe(204);
      const auditor = await get('cm', `/users/${id.auditor}`);
      expect(auditor.status).toBe(200);
      expect(auditor.body.data.departmentId).toBeNull();
    });
  });

  describe('roles', () => {
    it('creates, renames and deletes a role; names are unique per company', async () => {
      const made = await send('cm', 'post', '/roles', {
        name: 'Sales Lead',
        grants: [{ key: 'company.user.view', scope: 'team' }],
      });
      expect(made.status).toBe(201);
      expect(made.body.data.grants).toEqual([
        { key: 'company.user.view', effect: 'allow', scope: 'team' },
      ]);
      expect((await send('cm', 'post', '/roles', { name: 'sales lead' })).status).toBe(409);
      // Another company may use the same name.
      expect((await send('bowner', 'post', '/roles', { name: 'Sales Lead' })).status).toBe(201);
      expect(
        (
          await send('cm', 'patch', `/roles/${made.body.data.id}`, {
            version: 1,
            name: 'Team Lead',
          })
        ).body.data.name,
      ).toBe('Team Lead');
      expect((await send('cm', 'delete', `/roles/${made.body.data.id}`)).status).toBe(204);
    });

    it('rejects unknown keys and missing or extra scopes', async () => {
      const bad = [
        [{ key: 'platform.tenant.delete' }],
        [{ key: 'company.user.view' }],
        [{ key: 'company.role.view', scope: 'all' }],
      ];
      for (const grants of bad)
        expect(
          (await send('cm', 'post', '/roles', { name: `Bad ${Math.random()}`, grants })).status,
        ).toBe(400);
    });

    it('keeps the owner role as it is, and refuses to delete a role in use', async () => {
      expect(
        (await send('cm', 'patch', `/roles/${role.owner}`, { version: 1, name: 'Boss' })).status,
      ).toBe(409);
      expect((await send('cm', 'delete', `/roles/${role.owner}`)).status).toBe(409);
      const inUse = await send('cm', 'delete', `/roles/${role.sales_executive}`);
      expect(inUse.status).toBe(409);
      expect(inUse.body.error.message).toMatch(/given to 2 people/);
    });

    it('lets a deny in any role win', async () => {
      const deny = await send('cm', 'post', '/roles', {
        name: 'No people list',
        grants: [{ key: 'company.user.view', effect: 'deny' }],
      });
      await send('cm', 'put', `/users/${id.smgr}/roles`, {
        roleIds: [role.sales_manager, deny.body.data.id],
      });
      expect((await get('smgr', '/users')).status).toBe(403);
      await send('cm', 'put', `/users/${id.smgr}/roles`, { roleIds: [role.sales_manager] });
      expect((await get('smgr', '/users')).status).toBe(200);
    });

    it("cannot see or use another company's roles", async () => {
      expect(
        (await send('cm', 'patch', `/roles/${bRoles.auditor}`, { version: 1, name: 'Mine now' }))
          .status,
      ).toBe(404);
      expect(
        (await send('cm', 'put', `/users/${id.exec1}/roles`, { roleIds: [bRoles.company_manager] }))
          .status,
      ).toBe(404);
      const list = await get('cm', '/roles');
      expect(list.body.data.map((r) => r.id)).not.toContain(bRoles.auditor);
    });
  });

  describe('no giving out more than you have', () => {
    let roleAdmin;

    beforeAll(async () => {
      // A director who may manage roles, but only has team-wide people access.
      const res = await send('owner', 'post', '/roles', {
        name: 'Role Admin',
        grants: [
          { key: 'company.role.view' },
          { key: 'company.role.manage' },
          { key: 'company.user.manage', scope: 'team' },
        ],
      });
      roleAdmin = res.body.data.id;
      await send('owner', 'put', `/users/${id.director}/roles`, {
        roleIds: [role.sales_director, roleAdmin],
      });
    });

    it('cannot create a role wider than their own access', async () => {
      const wider = await send('director', 'post', '/roles', {
        name: 'Everyone viewer',
        grants: [{ key: 'company.user.view', scope: 'all' }],
      });
      expect(wider.status).toBe(403);
      const same = await send('director', 'post', '/roles', {
        name: 'Team viewer',
        grants: [{ key: 'company.user.view', scope: 'direct' }],
      });
      expect(same.status).toBe(201);
    });

    it('cannot give someone a role with more access than their own', async () => {
      const res = await send('director', 'put', `/users/${id.exec1}/roles`, {
        roleIds: [role.company_manager],
      });
      expect(res.status).toBe(403);
      expect(res.body.error.message).toMatch(/do not have it yourself/);
    });

    it('cannot change a role they hold themselves', async () => {
      const res = await send('director', 'patch', `/roles/${roleAdmin}`, {
        version: 1,
        grants: [
          { key: 'company.role.view' },
          { key: 'company.role.manage' },
          { key: 'company.hierarchy.manage' },
        ],
      });
      expect(res.status).toBe(403);
      expect(res.body.error.message).toMatch(/role you have yourself/);
    });

    it('cannot change their own roles (for example to drop a block)', async () => {
      const res = await send('director', 'put', `/users/${id.director}/roles`, {
        roleIds: [role.sales_director, roleAdmin],
      });
      expect(res.status).toBe(403);
      expect(res.body.error.message).toMatch(/your own roles/);
    });

    it('can only change roles of people they manage, and never an owner', async () => {
      // cm and owner are above the director, outside their team.
      expect((await send('director', 'put', `/users/${id.cm}/roles`, { roleIds: [] })).status).toBe(
        404,
      );
      expect(
        (await send('director', 'put', `/users/${id.owner}/roles`, { roleIds: [role.owner] }))
          .status,
      ).toBe(404);
    });

    it('cannot take away a role that covers more than they have', async () => {
      await send('owner', 'put', `/users/${id.exec1}/roles`, {
        roleIds: [role.sales_executive, role.auditor],
      });
      const res = await send('director', 'put', `/users/${id.exec1}/roles`, {
        roleIds: [role.sales_executive],
      });
      expect(res.status).toBe(403);
      await send('owner', 'put', `/users/${id.exec1}/roles`, { roleIds: [role.sales_executive] });
    });

    it('cannot lift a block on something they do not have company-wide', async () => {
      const block = await send('owner', 'post', '/roles', {
        name: 'No activity log',
        grants: [{ key: 'company.audit.view', effect: 'deny' }],
      });
      const blockId = block.body.data.id;
      // Removing the blocking role from someone in their team ...
      await send('owner', 'put', `/users/${id.exec1}/roles`, {
        roleIds: [role.sales_executive, blockId],
      });
      const lift = await send('director', 'put', `/users/${id.exec1}/roles`, {
        roleIds: [role.sales_executive],
      });
      expect(lift.status).toBe(403);
      // ... or editing the block out of the role.
      const edit = await send('director', 'patch', `/roles/${blockId}`, { version: 1, grants: [] });
      expect(edit.status).toBe(403);
      expect(edit.body.error.message).toMatch(/lift the block/);
      // Someone with company-wide access may.
      expect(
        (await send('cm', 'patch', `/roles/${blockId}`, { version: 1, grants: [] })).status,
      ).toBe(200);
      await send('owner', 'put', `/users/${id.exec1}/roles`, { roleIds: [role.sales_executive] });
    });

    it('only an owner can give or remove the owner role', async () => {
      expect(
        (await send('director', 'put', `/users/${id.exec1}/roles`, { roleIds: [role.owner] }))
          .status,
      ).toBe(403);
      expect((await send('cm', 'put', `/users/${id.owner}/roles`, { roleIds: [] })).status).toBe(
        403,
      );
    });
  });

  describe('changing reporting lines cannot widen your own reach', () => {
    it('needs company-wide access', async () => {
      const editor = await send('owner', 'post', '/roles', {
        name: 'Org Editor',
        grants: [{ key: 'company.hierarchy.view' }, { key: 'company.hierarchy.manage' }],
      });
      await send('owner', 'put', `/users/${id.smgr}/roles`, {
        roleIds: [role.sales_manager, editor.body.data.id],
      });
      // A team-scoped manager would otherwise put the whole company under themselves.
      const grab = await send('smgr', 'patch', `/users/${id.cm}/position`, {
        reportsToId: id.smgr,
      });
      expect(grab.status).toBe(403);
      const dept = await send('smgr', 'patch', `/users/${id.smgr}/position`, {
        departmentId: null,
      });
      expect(dept.status).toBe(403);
      await send('owner', 'put', `/users/${id.smgr}/roles`, { roleIds: [role.sales_manager] });
    });

    it("lets only an owner change an owner's position", async () => {
      const res = await send('cm', 'patch', `/users/${id.owner}/position`, {
        levelId: null,
        reportsToId: id.cm,
      });
      expect(res.status).toBe(403);
    });
  });

  describe('safety nets', () => {
    it('refuses a role edit based on an old copy', async () => {
      const made = await send('cm', 'post', '/roles', { name: 'Versioned' });
      const roleId = made.body.data.id;
      expect(
        (await send('cm', 'patch', `/roles/${roleId}`, { version: 1, name: 'V2' })).status,
      ).toBe(200);
      const stale = await send('cm', 'patch', `/roles/${roleId}`, { version: 1, name: 'V3' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.message).toMatch(/changed this role/);
    });

    it('fails closed when a list is asked for without scopes', async () => {
      const access = createAccessService({ db: t.appDb });
      await expect(
        runInTenantContext({ tenantId: A, userId: id.exec1 }, () =>
          withTenant(t.appDb, (trx) =>
            access.visibleUserIds(trx, { tenantId: A, userId: id.exec1 }, undefined),
          ),
        ),
      ).rejects.toThrow(/needs the scopes/);
    });
  });

  describe('the company always keeps an owner', () => {
    it('refuses to remove the last active owner, allows it once there is another', async () => {
      const alone = await send('owner', 'put', `/users/${id.owner}/roles`, { roleIds: [] });
      expect(alone.status).toBe(409);
      expect(alone.body.error.message).toMatch(/at least one active owner/);

      expect(
        (await send('owner', 'put', `/users/${id.cm}/roles`, { roleIds: [role.owner] })).status,
      ).toBe(200);
      expect(
        (
          await send('owner', 'put', `/users/${id.owner}/roles`, {
            roleIds: [role.company_manager],
          })
        ).status,
      ).toBe(200);
      expect((await get('cm', '/access/me')).body.isOwner).toBe(true);
      expect((await get('owner', '/access/me')).body.isOwner).toBe(false);
    });

    it('wrote every change to the activity log', async () => {
      const actions = await t.ownerDb('audit_log').where({ tenant_id: A }).pluck('action');
      expect(actions).toEqual(
        expect.arrayContaining([
          'role.created',
          'role.updated',
          'role.deleted',
          'user.roles_changed',
          'user.position_changed',
          'hierarchy.levels_changed',
          'department.created',
          'department.renamed',
          'department.deleted',
        ]),
      );
    });
  });
});
