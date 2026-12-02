// Customers and contact people (goal 13) over HTTP against real Postgres: CRUD, data scope, duplicates,
// optimistic locking, assigning, archiving, primary contact, tenant isolation, suspension and audit.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'lantern-orchid-42-river';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!hasAdminUrl)('customers and contact people (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  let codeA;

  const api = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(bearer(token[who])).send(body);
  const login = (identifier, password) =>
    request(app).post('/api/v1/auth/login').send({ companyCode: codeA, identifier, password });

  async function newCompany(key, email, phone, legalName) {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ fullName: `${key} Owner`, email, phone, password: PW, acceptTerms: true });
    token[key] = signup.body.accessToken;
    await request(app).put('/api/v1/onboarding/step/1').set(bearer(token[key])).send({ legalName });
    await request(app)
      .put('/api/v1/onboarding/step/2')
      .set(bearer(token[key]))
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' });
    const fin = await request(app).post('/api/v1/onboarding/finish').set(bearer(token[key]));
    expect(fin.status).toBe(200);
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    id[`${key}Owner`] = user.id;
  }

  /** Adds an active member of company A directly (test setup only). */
  async function member(key, email, templateKey, extra = {}) {
    const r = await t
      .ownerDb('roles')
      .where({ tenant_id: company.a, template_key: templateKey })
      .first('id');
    const [u] = await t
      .ownerDb('users')
      .insert({
        tenant_id: company.a,
        full_name: key,
        email,
        password_hash: await hashPassword(PW),
        email_verified_at: new Date(),
        phone_verified_at: new Date(),
        ...extra,
      })
      .returning('id');
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: r.id });
    id[key] = u.id;
    token[key] = (await login(email, PW)).body.accessToken;
  }

  let n = 0;
  /** Creates a customer as `who` and returns it. */
  async function customer(who, body = {}) {
    n += 1;
    const res = await api(who, 'post', '/customers', { name: `Customer ${n} Lahore`, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'customers-int-access-secret-123',
      JWT_REFRESH_SECRET: 'customers-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner@alpha.test', '0300 1112233', 'Alpha Traders Pvt Ltd');
    await newCompany('b', 'owner@beta.test', '0300 4445566', 'Beta Systems Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.a })
      .update({ custom_limits: { maxUsers: 10 } });
    await member('cm', 'cm@alpha.test', 'company_manager');
    await member('smgr', 'smgr@alpha.test', 'sales_manager');
    await member('exec1', 'exec1@alpha.test', 'sales_executive', { reports_to: id.smgr });
    await member('exec2', 'exec2@alpha.test', 'sales_executive');
    await member('auditor', 'auditor@alpha.test', 'auditor');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('customers', () => {
    it('adds, reads, lists and changes a customer', async () => {
      const c = await customer('exec1', {
        name: 'Orbit Solutions',
        city: 'Karachi',
        phone: '021 3583 0000',
        email: 'Info@Orbit.test',
      });
      expect(c).toMatchObject({
        name: 'Orbit Solutions',
        city: 'Karachi',
        email: 'info@orbit.test',
        status: 'active',
        ownerId: id.exec1,
        ownerName: 'exec1',
        primaryContact: null,
        version: 1,
      });

      const got = await api('exec1', 'get', `/customers/${c.id}`);
      expect(got.status).toBe(200);
      expect(got.body.data.contacts).toEqual([]);

      const list = await api('exec1', 'get', '/customers?search=orbit');
      expect(list.status).toBe(200);
      expect(list.body.data.map((x) => x.id)).toEqual([c.id]);
      expect(list.body.page).toEqual({ page: 1, pageSize: 25, total: 1 });
      // Searching by phone digits finds it too.
      const byPhone = await api('exec1', 'get', '/customers?search=35830000');
      expect(byPhone.body.data.map((x) => x.id)).toEqual([c.id]);

      const upd = await api('exec1', 'patch', `/customers/${c.id}`, {
        version: 1,
        city: 'Lahore',
        notes: 'Prefers Dell',
      });
      expect(upd.status).toBe(200);
      expect(upd.body.data).toMatchObject({ city: 'Lahore', notes: 'Prefers Dell', version: 2 });

      const stale = await api('exec1', 'patch', `/customers/${c.id}`, {
        version: 1,
        city: 'Multan',
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    });

    it('treats search wildcards literally and pages the list', async () => {
      await customer('exec2', { name: '100% Pure_Water' });
      await customer('exec2', { name: '100 Pure Water', allowDuplicate: true });
      const res = await api('exec2', 'get', `/customers?search=${encodeURIComponent('100%')}`);
      expect(res.body.data.map((x) => x.name)).toEqual(['100% Pure_Water']);
      const page = await api('exec2', 'get', '/customers?search=pure&pageSize=1&page=2');
      expect(page.body.page).toEqual({ page: 2, pageSize: 1, total: 2 });
      expect(page.body.data).toHaveLength(1);
    });

    it('validates input', async () => {
      const res = await api('exec1', 'post', '/customers', { name: '', email: 'not-an-email' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('data scope', () => {
    it('a sales executive sees and changes only their own customers', async () => {
      const mine = await customer('exec1');
      const other = await customer('exec2');
      const list = (await api('exec1', 'get', '/customers?pageSize=100')).body.data.map(
        (x) => x.id,
      );
      expect(list).toContain(mine.id);
      expect(list).not.toContain(other.id);
      expect((await api('exec1', 'get', `/customers/${other.id}`)).status).toBe(404);
      expect((await api('exec1', 'get', `/customers/${other.id}/contacts`)).status).toBe(404);
      const patch = await api('exec1', 'patch', `/customers/${other.id}`, {
        version: 1,
        city: 'X',
      });
      expect(patch.status).toBe(404);
      expect((await api('exec1', 'post', `/customers/${other.id}/archive`)).status).toBe(404);
      expect(
        (await api('exec1', 'post', `/customers/${other.id}/contacts`, { fullName: 'Ali' })).status,
      ).toBe(404);
    });

    it('a sales manager sees and changes the team, not others', async () => {
      const team = await customer('exec1');
      const other = await customer('exec2');
      expect((await api('smgr', 'get', `/customers/${team.id}`)).status).toBe(200);
      const patch = await api('smgr', 'patch', `/customers/${team.id}`, { version: 1, city: 'X' });
      expect(patch.status).toBe(200);
      expect((await api('smgr', 'get', `/customers/${other.id}`)).status).toBe(404);
      const byOwner = await api('smgr', 'get', `/customers?ownerId=${id.exec2}`);
      expect(byOwner.body.data).toEqual([]);
      // Company manager sees everyone.
      expect((await api('cm', 'get', `/customers/${other.id}`)).status).toBe(200);
    });

    it('view-only roles can read but not change', async () => {
      const c = await customer('exec1');
      expect((await api('auditor', 'get', `/customers/${c.id}`)).status).toBe(200);
      expect((await api('auditor', 'post', '/customers', { name: 'Nope' })).status).toBe(403);
      const patch = await api('auditor', 'patch', `/customers/${c.id}`, { version: 1, city: 'X' });
      expect(patch.status).toBe(403);
    });
  });

  describe('duplicates', () => {
    let falcon;
    beforeAll(async () => {
      falcon = await customer('exec1', {
        name: 'Falcon Tech Pvt Ltd',
        phone: '0300 1234567',
        email: 'sales@falcon.test',
        ntn: '1234567-8',
      });
    });

    const tryCreate = (body) => api('exec2', 'post', '/customers', body);

    it('finds a similar name across the company and shows only safe details', async () => {
      const res = await tryCreate({ name: 'falcon tech' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('POSSIBLE_DUPLICATE');
      expect(res.body.error.details.matches).toEqual([
        {
          id: falcon.id,
          name: 'Falcon Tech Pvt Ltd',
          ownerName: 'exec1',
          status: 'active',
          reasons: ['name'],
        },
      ]);
    });

    it('matches phone in local and international form, and email in any case', async () => {
      const phone = await tryCreate({ name: 'Hawk Systems', phone: '+92 300 1234567' });
      expect(phone.status).toBe(409);
      expect(phone.body.error.details.matches[0].reasons).toEqual(['phone']);
      const email = await tryCreate({ name: 'Eagle Systems', email: 'SALES@falcon.test' });
      expect(email.status).toBe(409);
      expect(email.body.error.details.matches[0].reasons).toEqual(['email']);
    });

    it('saves anyway with allowDuplicate', async () => {
      const res = await tryCreate({ name: 'Falcon Technologies', phone: '03001234567' });
      expect(res.status).toBe(409);
      const ok = await tryCreate({
        name: 'Falcon Technologies',
        phone: '03001234567',
        allowDuplicate: true,
      });
      expect(ok.status).toBe(201);
    });

    it('never allows the same NTN twice', async () => {
      const res = await tryCreate({ name: 'Totally New', ntn: '1234567-8', allowDuplicate: true });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NTN_TAKEN');
    });

    it('checks duplicates on edit only for changed fields', async () => {
      const c = await customer('exec2', { name: 'Kestrel Traders' });
      const rename = await api('exec2', 'patch', `/customers/${c.id}`, {
        version: 1,
        name: 'Falcon Tech Limited',
      });
      expect(rename.status).toBe(409);
      expect(rename.body.error.code).toBe('POSSIBLE_DUPLICATE');
      const ntn = await api('exec2', 'patch', `/customers/${c.id}`, {
        version: 1,
        ntn: '1234567-8',
        allowDuplicate: true,
      });
      expect(ntn.body.error.code).toBe('NTN_TAKEN');
      // Its own unchanged values never count as a duplicate.
      const self = await api('exec1', 'patch', `/customers/${falcon.id}`, {
        version: falcon.version,
        name: 'Falcon Tech Pvt Ltd',
        city: 'Lahore',
      });
      expect(self.status).toBe(200);
    });

    it('has a check endpoint for the forms', async () => {
      const res = await api(
        'exec2',
        'get',
        `/customers/check-duplicates?name=${encodeURIComponent('FALCON TECH (PVT.) LTD.')}&ntn=1234567-8`,
      );
      expect(res.status).toBe(200);
      const m = res.body.data.find((x) => x.id === falcon.id);
      expect(m).toEqual({
        id: falcon.id,
        name: 'Falcon Tech Pvt Ltd',
        ownerName: 'exec1',
        status: 'active',
        reasons: ['name', 'ntn'],
      });
      const excluded = await api(
        'exec1',
        'get',
        `/customers/check-duplicates?ntn=1234567-8&excludeId=${falcon.id}`,
      );
      expect(excluded.body.data).toEqual([]);
      expect((await api('auditor', 'get', '/customers/check-duplicates?name=x')).status).toBe(403);
      // Too-short input finds nothing, so the check cannot be used to list customers letter by letter.
      const short = await api(
        'exec2',
        'get',
        '/customers/check-duplicates?name=fa&ntn=123&email=a@b',
      );
      expect(short.body.data).toEqual([]);
    });
  });

  describe('assigning', () => {
    it('without assign, a new customer belongs to its creator only', async () => {
      const res = await api('exec1', 'post', '/customers', {
        name: 'Assign Me',
        ownerId: id.exec2,
      });
      expect(res.status).toBe(403);
      const self = await api('exec1', 'post', '/customers', {
        name: 'Assign Myself',
        ownerId: id.exec1,
      });
      expect(self.status).toBe(201);
    });

    it('a manager assigns inside the team only', async () => {
      const ok = await customer('smgr', { name: 'Team Customer', ownerId: id.exec1 });
      expect(ok.ownerId).toBe(id.exec1);
      const out = await api('smgr', 'post', '/customers', { name: 'Not Team', ownerId: id.exec2 });
      expect(out.status).toBe(403);
    });

    it('changes the owner with the assign permission and records it', async () => {
      const c = await customer('exec1', { name: 'Owner Change Ltd' });
      expect(
        (await api('exec1', 'patch', `/customers/${c.id}/owner`, { ownerId: id.smgr })).status,
      ).toBe(403);
      const moved = await api('smgr', 'patch', `/customers/${c.id}/owner`, { ownerId: id.smgr });
      expect(moved.status).toBe(200);
      expect(moved.body.data).toMatchObject({ ownerId: id.smgr, ownerName: 'smgr', version: 2 });
      // Outside the manager's team: refused.
      const outside = await api('smgr', 'patch', `/customers/${c.id}/owner`, { ownerId: id.exec2 });
      expect(outside.status).toBe(403);
      // The company manager may give it to anyone; then the manager no longer sees it.
      const cm = await api('cm', 'patch', `/customers/${c.id}/owner`, { ownerId: id.exec2 });
      expect(cm.status).toBe(200);
      expect((await api('smgr', 'get', `/customers/${c.id}`)).status).toBe(404);
      expect((await api('exec2', 'get', `/customers/${c.id}`)).status).toBe(200);
      const unknown = await api('cm', 'patch', `/customers/${c.id}/owner`, {
        ownerId: '00000000-0000-4000-8000-000000000000',
      });
      expect(unknown.status).toBe(400);
      const audit = await t
        .ownerDb('audit_log')
        .where({ entity_id: c.id, action: 'customer.owner_changed' })
        .orderBy('created_at');
      expect(audit.map((a) => a.new_values.ownerId)).toEqual([id.smgr, id.exec2]);
    });

    it('cannot give a customer to someone in another company', async () => {
      const c = await customer('cm', { name: 'Cross Owner' });
      const res = await api('cm', 'patch', `/customers/${c.id}/owner`, { ownerId: id.bOwner });
      expect(res.status).toBe(400);
    });
  });

  describe('archiving', () => {
    it('archives and restores; an archived customer is read-only', async () => {
      const c = await customer('exec1', { name: 'Archive Me Co' });
      const arch = await api('exec1', 'post', `/customers/${c.id}/archive`);
      expect(arch.status).toBe(200);
      expect(arch.body.data.status).toBe('archived');

      const active = (await api('exec1', 'get', '/customers?pageSize=100')).body.data;
      expect(active.map((x) => x.id)).not.toContain(c.id);
      const archived = (await api('exec1', 'get', '/customers?status=archived')).body.data;
      expect(archived.map((x) => x.id)).toContain(c.id);

      const patch = await api('exec1', 'patch', `/customers/${c.id}`, {
        version: arch.body.data.version,
        city: 'X',
      });
      expect(patch.status).toBe(409);
      expect(patch.body.error.code).toBe('CUSTOMER_ARCHIVED');
      const contact = await api('exec1', 'post', `/customers/${c.id}/contacts`, { fullName: 'A' });
      expect(contact.status).toBe(409);
      expect((await api('exec1', 'post', `/customers/${c.id}/archive`)).status).toBe(409);

      const restored = await api('exec1', 'post', `/customers/${c.id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.data.status).toBe('active');
      expect((await api('exec1', 'post', `/customers/${c.id}/restore`)).status).toBe(409);
    });

    it('archived customers still count as duplicates', async () => {
      const c = await customer('exec1', { name: 'Sleeping Giant' });
      await api('exec1', 'post', `/customers/${c.id}/archive`);
      const res = await api('exec2', 'post', '/customers', { name: 'Sleeping Giant Pvt Ltd' });
      expect(res.status).toBe(409);
      expect(res.body.error.details.matches[0]).toMatchObject({ id: c.id, status: 'archived' });
    });
  });

  describe('contact people', () => {
    it('keeps exactly one primary contact', async () => {
      const c = await customer('exec1', { name: 'Contacts Co' });
      const first = await api('exec1', 'post', `/customers/${c.id}/contacts`, {
        fullName: 'Ayesha Khan',
        designation: 'IT Manager',
        phone: '0321 5556677',
      });
      expect(first.status).toBe(201);
      expect(first.body.data).toMatchObject({ customerId: c.id, isPrimary: true });
      const second = await api('exec1', 'post', `/customers/${c.id}/contacts`, {
        fullName: 'Bilal Ahmed',
      });
      expect(second.body.data.isPrimary).toBe(false);

      const move = await api(
        'exec1',
        'patch',
        `/customers/${c.id}/contacts/${second.body.data.id}`,
        { isPrimary: true, designation: 'CFO' },
      );
      expect(move.status).toBe(200);
      expect(move.body.data).toMatchObject({ isPrimary: true, designation: 'CFO' });
      const list = (await api('exec1', 'get', `/customers/${c.id}/contacts`)).body.data;
      expect(list.filter((x) => x.isPrimary).map((x) => x.id)).toEqual([second.body.data.id]);
      const detail = (await api('exec1', 'get', `/customers/${c.id}`)).body.data;
      expect(detail.primaryContact).toMatchObject({
        id: second.body.data.id,
        fullName: 'Bilal Ahmed',
      });
      expect(detail.contacts).toHaveLength(2);

      // A third one marked primary at creation takes the mark.
      const third = await api('exec1', 'post', `/customers/${c.id}/contacts`, {
        fullName: 'Chand Bibi',
        isPrimary: true,
      });
      expect(third.body.data.isPrimary).toBe(true);
      const del = await api('exec1', 'delete', `/customers/${c.id}/contacts/${third.body.data.id}`);
      expect(del.status).toBe(204);
      // The oldest remaining contact becomes primary.
      const after = (await api('exec1', 'get', `/customers/${c.id}/contacts`)).body.data;
      expect(after.filter((x) => x.isPrimary).map((x) => x.id)).toEqual([first.body.data.id]);
    });

    it('a contact id of another customer is not found', async () => {
      const c1 = await customer('exec1', { name: 'Contact Owner One' });
      const c2 = await customer('exec1', { name: 'Contact Owner Two' });
      const p = await api('exec1', 'post', `/customers/${c1.id}/contacts`, { fullName: 'Dua' });
      const res = await api('exec1', 'patch', `/customers/${c2.id}/contacts/${p.body.data.id}`, {
        fullName: 'X',
      });
      expect(res.status).toBe(404);
      expect(
        (await api('exec1', 'delete', `/customers/${c2.id}/contacts/${p.body.data.id}`)).status,
      ).toBe(404);
    });
  });

  describe('tenant isolation', () => {
    it('company B cannot see or change company A customers or contacts', async () => {
      const c = await customer('a', { name: 'Alpha Only Client', ntn: '7777777-1' });
      const contact = (await api('a', 'post', `/customers/${c.id}/contacts`, { fullName: 'Ehsan' }))
        .body.data;

      expect((await api('b', 'get', `/customers/${c.id}`)).status).toBe(404);
      expect((await api('b', 'get', `/customers/${c.id}/contacts`)).status).toBe(404);
      expect(
        (await api('b', 'patch', `/customers/${c.id}`, { version: 1, city: 'X' })).status,
      ).toBe(404);
      expect((await api('b', 'post', `/customers/${c.id}/archive`)).status).toBe(404);
      expect(
        (await api('b', 'patch', `/customers/${c.id}/owner`, { ownerId: id.bOwner })).status,
      ).toBe(404);
      expect(
        (await api('b', 'post', `/customers/${c.id}/contacts`, { fullName: 'Intruder' })).status,
      ).toBe(404);
      expect(
        (await api('b', 'patch', `/customers/${c.id}/contacts/${contact.id}`, { fullName: 'X' }))
          .status,
      ).toBe(404);
      expect((await api('b', 'delete', `/customers/${c.id}/contacts/${contact.id}`)).status).toBe(
        404,
      );

      const list = await api('b', 'get', '/customers?pageSize=100');
      expect(list.body.data.map((x) => x.id)).not.toContain(c.id);
      const dup = await api('b', 'get', '/customers/check-duplicates?name=Alpha%20Only%20Client');
      expect(dup.body.data).toEqual([]);
      // NTN is unique per company only.
      const same = await api('b', 'post', '/customers', {
        name: 'Alpha Only Client',
        ntn: '7777777-1',
      });
      expect(same.status).toBe(201);

      const still = await t.ownerDb('customer_contacts').where({ id: contact.id }).first();
      expect(still.full_name).toBe('Ehsan');
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const c = await customer('exec1', { name: 'Before Suspension' });
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const add = await api('exec1', 'post', '/customers', { name: 'During Suspension' });
        expect(add.status).toBe(403);
        expect(add.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const patch = await api('exec1', 'patch', `/customers/${c.id}`, { version: 1, city: 'X' });
        expect(patch.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const contact = await api('exec1', 'post', `/customers/${c.id}/contacts`, {
          fullName: 'Z',
        });
        expect(contact.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('exec1', 'get', `/customers/${c.id}`)).status).toBe(200);
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });
  });

  describe('audit', () => {
    it('records every change', async () => {
      const c = await customer('exec1', { name: 'Audited Co' });
      await api('exec1', 'patch', `/customers/${c.id}`, { version: 1, city: 'Quetta' });
      const p = (await api('exec1', 'post', `/customers/${c.id}/contacts`, { fullName: 'Faraz' }))
        .body.data;
      await api('exec1', 'patch', `/customers/${c.id}/contacts/${p.id}`, { designation: 'Owner' });
      await api('exec1', 'delete', `/customers/${c.id}/contacts/${p.id}`);
      await api('exec1', 'post', `/customers/${c.id}/archive`);
      await api('exec1', 'post', `/customers/${c.id}/restore`);

      const rows = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a })
        .whereIn('entity_id', [c.id, p.id])
        .orderBy('created_at')
        .select('action', 'actor_user_id', 'old_values', 'new_values');
      expect(rows.map((r) => r.action)).toEqual([
        'customer.created',
        'customer.updated',
        'contact.created',
        'contact.updated',
        'contact.deleted',
        'customer.archived',
        'customer.restored',
      ]);
      expect(rows.every((r) => r.actor_user_id === id.exec1)).toBe(true);
      expect(rows[1].old_values).toEqual({ city: null });
      expect(rows[1].new_values).toEqual({ city: 'Quetta' });
    });
  });
});
