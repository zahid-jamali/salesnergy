import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { deskFileModule } from '@salesnergy/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const password = 'lantern-river-23-finch';
const date = '2026-12-04';
const range = '?from=2026-12-01&to=2026-12-31';
const data = (response, status = 200) => {
  expect(response.status, JSON.stringify(response.body?.error)).toBe(status);
  return response.body.data;
};

describe.skipIf(!hasAdminUrl)('Goal 23 My Desk (PostgreSQL)', () => {
  let db, app, folder;
  const users = {};
  const api = (who, method, path) => {
    const call = request(app)[method](`/api/v1${path}`);
    return who ? call.set('Authorization', `Bearer ${users[who].token}`) : call;
  };
  const desk = (who, method, path) => api(who, method, `/desk${path}`);
  const save = async (who, kind, input) =>
    data(await desk(who, 'post', `/${kind}`).send(input), 201);
  const list = async (who, path) => data(await desk(who, 'get', path)).entries;
  const upload = (who, visibility = 'company') =>
    api(who, 'post', '/files/upload')
      .field('module', deskFileModule)
      .field('visibility', visibility)
      .attach('file', Buffer.from('Goal 23 shared document.\n'), 'desk.txt');

  async function company(who, number, paid) {
    const email = `goal23-${who}@example.com`;
    const signup = await api(null, 'post', '/auth/signup')
      .send({
        fullName: `Desk ${who} Owner`,
        email,
        phone: `+92300002300${number}`,
        password,
        acceptTerms: true,
      })
      .expect(201);
    const row = await db.ownerDb('users').where({ email }).first();
    users[who] = { token: signup.body.accessToken, tenantId: row.tenant_id, userId: row.id };
    await api(who, 'put', '/onboarding/step/1')
      .send({ legalName: `Desk ${who}` })
      .expect(200);
    await api(who, 'put', '/onboarding/step/2')
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' })
      .expect(200);
    await api(who, 'post', '/onboarding/finish').expect(200);
    if (paid) {
      const pkg = await db.ownerDb('packages').where({ code: 'starter' }).first('id');
      await db
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: row.tenant_id })
        .update({ package_id: pkg.id });
    }
  }

  async function member(who, templateKey) {
    const tenantId = users.a.tenantId;
    const email = `goal23-${who}@example.com`;
    const role = await db
      .ownerDb('roles')
      .where({ tenant_id: tenantId, template_key: templateKey })
      .first();
    const [user] = await db
      .ownerDb('users')
      .insert({
        tenant_id: tenantId,
        email,
        full_name: who,
        password_hash: await hashPassword(password),
        email_verified_at: new Date(),
        phone_verified_at: new Date(),
      })
      .returning('id');
    await db
      .ownerDb('user_roles')
      .insert({ tenant_id: tenantId, user_id: user.id, role_id: role.id });
    const { code } = await db.ownerDb('tenants').where({ id: tenantId }).first('code');
    const login = await api(null, 'post', '/auth/login')
      .send({ companyCode: code, identifier: email, password })
      .expect(200);
    users[who] = { token: login.body.accessToken, tenantId, userId: user.id };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    folder = await mkdtemp(join(tmpdir(), 'salesnergy-desk-test-'));
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: db.appUrl,
      STORAGE_PATH: folder,
      JWT_ACCESS_SECRET: 'desk-integration-access-secret-123',
      JWT_REFRESH_SECRET: 'desk-integration-refresh-secret-123',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: db.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await company('a', 1, true);
    await company('b', 2, true);
    await company('free', 3, false);
    await member('staff', 'sales_executive');
    await member('manager', 'company_manager');
  });

  afterAll(async () => {
    await db?.cleanup();
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  it('enforces login and the package independently for each tool', async () => {
    await desk(null, 'get', '/availability').expect(401);
    const flags = data(await desk('staff', 'get', '/availability'));
    expect(flags).toMatchObject({ tools: { tasks: true, files: true }, publish: false });
    expect(data(await desk('manager', 'get', '/availability')).publish).toBe(true);
    expect(Object.values(data(await desk('free', 'get', '/availability')).tools)).not.toContain(
      true,
    );
    for (const path of [
      '/tasks',
      '/notes',
      '/events',
      '/holidays',
      '/announcements',
      `/calendar${range}`,
    ]) {
      const response = await desk('free', 'get', path).expect(403);
      expect(response.body.error.code).toBe('FEATURE_NOT_IN_PACKAGE');
    }
    await upload('free').expect(403);
  });

  it('honours an explicit My Desk role denial even when the plan includes it', async () => {
    const role = await db
      .ownerDb('roles')
      .where({ tenant_id: users.a.tenantId, template_key: 'sales_executive' })
      .first();
    const grant = db
      .ownerDb('role_permissions')
      .where({ role_id: role.id, permission_key: 'desk.workspace.use' });
    await grant.clone().update({ effect: 'deny' });
    try {
      expect(data(await desk('staff', 'get', '/availability')).tools.tasks).toBe(false);
      await desk('staff', 'get', '/tasks').expect(403);
      await desk('staff', 'post', '/notes').send({ title: 'Denied' }).expect(403);
    } finally {
      await grant.update({ effect: 'allow' });
    }
  });

  it('keeps tasks, notes and events private within the company and across companies', async () => {
    for (const kind of ['tasks', 'notes', 'events']) {
      const entry = await save('staff', kind, { title: `Personal ${kind}`, day: date });
      expect(await list('staff', `/${kind}`)).toContainEqual(
        expect.objectContaining({ id: entry.id }),
      );
      for (const other of ['a', 'manager', 'b']) {
        expect(await list(other, `/${kind}`)).not.toContainEqual(
          expect.objectContaining({ id: entry.id }),
        );
        await desk(other, 'patch', `/${kind}/${entry.id}`)
          .send({ title: 'Changed', day: date, version: entry.version })
          .expect(404);
        await desk(other, 'delete', `/${kind}/${entry.id}`)
          .send({ version: entry.version })
          .expect(404);
      }
    }
    const rows = await db.appDb('desk_entries').select('id');
    expect(rows).toEqual([]);
    const trxAs = (who, fn) => runInTenantContext(users[who], () => withTenant(db.appDb, fn));
    expect(await trxAs('a', (trx) => trx('desk_entries').select('id'))).toEqual([]);
    await expect(
      trxAs('b', (trx) =>
        trx('desk_entries').insert({
          tenant_id: users.a.tenantId,
          created_by: users.staff.userId,
          kind: 'notes',
          title: 'Wrong tenant',
        }),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      trxAs('a', (trx) =>
        trx('desk_entries').insert({
          tenant_id: users.a.tenantId,
          created_by: users.staff.userId,
          kind: 'notes',
          title: 'Wrong user',
        }),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('shows due and reminder tasks, checks versions and validates dates', async () => {
    const entry = await save('a', 'tasks', {
      title: 'Call vendor',
      day: '2026-12-05',
      reminderDay: date,
      priority: 'high',
    });
    const reminders = () => list('a', `/tasks?remindBy=${date}`);
    expect(await reminders()).toContainEqual(
      expect.objectContaining({ id: entry.id, priority: 'high' }),
    );
    await desk('a', 'post', '/tasks')
      .send({ title: 'Invalid', day: date, reminderDay: '2026-12-05' })
      .expect(400);
    await desk('a', 'post', '/events').send({ title: 'Invalid', day: '2026-02-30' }).expect(400);
    await desk('a', 'get', '/calendar?from=2025-12-01&to=2026-12-31').expect(400);
    const patch = () =>
      desk('a', 'patch', `/tasks/${entry.id}`).send({
        title: entry.title,
        day: entry.day,
        reminderDay: entry.reminderDay,
        done: true,
        version: entry.version,
      });
    const results = await Promise.all([patch(), patch()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await reminders()).not.toContainEqual(expect.objectContaining({ id: entry.id }));
    await desk('a', 'delete', `/tasks/${entry.id}`).send({ version: 2 }).expect(204);
    expect(await list('a', '/tasks')).not.toContainEqual(expect.objectContaining({ id: entry.id }));
  });

  it('limits publication to authorised people and company content to the company', async () => {
    const announcement = await save('manager', 'announcements', {
      title: 'Quarter end',
      body: 'Company notice',
    });
    const holiday = await save('a', 'holidays', { title: 'Company closing', day: date });
    expect(await list('staff', '/announcements')).toContainEqual(
      expect.objectContaining({ id: announcement.id }),
    );
    expect(await list('staff', `/calendar${range}`)).toContainEqual(
      expect.objectContaining({ id: holiday.id }),
    );
    for (const kind of ['announcements', 'holidays']) {
      const entry = kind === 'holidays' ? holiday : announcement;
      await desk('staff', 'post', `/${kind}`).send({ title: 'Denied', day: date }).expect(403);
      await desk('staff', 'delete', `/${kind}/${entry.id}`).send({ version: 1 }).expect(403);
      await desk('b', 'patch', `/${kind}/${entry.id}`)
        .send({ title: 'Denied', day: date, version: 1 })
        .expect(404);
      expect(await list('b', `/${kind}`)).toEqual([]);
    }
    const audit = await db.ownerDb('audit_log').where({ entity_id: announcement.id }).first();
    expect(audit).toMatchObject({ action: 'desk.announcements.created' });
  });

  it('shows deal dates and task links only within the current CRM scope', async () => {
    const customer = data(
      await api('a', 'post', '/customers').send({ name: 'Desk Calendar Customer' }),
      201,
    );
    const deal = data(
      await api('a', 'post', '/deals').send({
        title: 'Scope sensitive deal',
        customerId: customer.id,
        expectedCloseDate: date,
      }),
      201,
    );
    expect(data(await desk('a', 'get', `/calendar${range}`)).deals).toContainEqual(
      expect.objectContaining({ id: deal.id, day: date }),
    );
    for (const who of ['staff', 'b']) {
      expect(data(await desk(who, 'get', `/calendar${range}`)).deals).toEqual([]);
      await desk(who, 'post', '/tasks').send({ title: 'Link denied', dealId: deal.id }).expect(404);
    }
    const linked = await save('a', 'tasks', { title: 'Check deal', dealId: deal.id });
    expect(linked.deal).toEqual({ id: deal.id, title: deal.title });
  });

  it('shares files within the company and checks scope and plan at every file entry point', async () => {
    await upload('a', 'private').expect(400);
    const { file } = (await upload('a').expect(201)).body;
    const url = `/files/${file.id}`;
    const listing = `/files?module=${deskFileModule}`;
    expect((await api('staff', 'get', listing).expect(200)).body.files).toContainEqual(
      expect.objectContaining({ id: file.id, canDelete: false }),
    );
    await api('staff', 'get', `${url}/download`)
      .expect(200)
      .expect('X-Content-Type-Options', 'nosniff');
    await api('staff', 'delete', url).expect(403);
    await api('b', 'get', `${url}/download`).expect(404);
    await api('b', 'delete', url).expect(404);
    const subscription = db.ownerDb('tenant_subscriptions').where({ tenant_id: users.a.tenantId });
    await subscription.clone().update({ custom_features: { deskFiles: false } });
    try {
      expect((await api('a', 'get', listing).expect(200)).body.files).toEqual([]);
      expect((await api('a', 'get', '/files').expect(200)).body.files).not.toContainEqual(
        expect.objectContaining({ id: file.id }),
      );
      await api('a', 'get', url).expect(404);
      await api('a', 'get', `${url}/download`).expect(404);
      await api('a', 'delete', url).expect(404);
    } finally {
      await subscription.update({ custom_features: {} });
    }
    await api('a', 'delete', url).expect(200);
  });

  it('keeps reads available during suspension and refuses writes', async () => {
    const subscription = db.ownerDb('tenant_subscriptions').where({ tenant_id: users.a.tenantId });
    const previous = await subscription.clone().first('status');
    await subscription.clone().update({ status: 'suspended' });
    try {
      await desk('a', 'get', '/notes').expect(200);
      expect(data(await desk('a', 'get', '/availability')).writable).toBe(false);
      await desk('a', 'post', '/notes').send({ title: 'Denied' }).expect(403);
      await upload('a').expect(403);
    } finally {
      await subscription.update(previous);
    }
  });
});
