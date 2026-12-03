// Deals (goal 14) over HTTP against real Postgres: default stages, create rules, data scope, assigning,
// editing with versions, exact money, stage moves and timeline entries, list and board, tenant isolation,
// suspension and audit.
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

describe.skipIf(!hasAdminUrl)('deals (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  const stage = {};
  const stageB = {};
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
  async function customer(who, body = {}) {
    n += 1;
    const res = await api(who, 'post', '/customers', {
      name: `Deal Customer ${n} Lahore`,
      allowDuplicate: true,
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  async function contact(who, customerId, fullName) {
    const res = await api(who, 'post', `/customers/${customerId}/contacts`, { fullName });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  async function deal(who, body) {
    const res = await api(who, 'post', '/deals', { title: `Deal ${(n += 1)}`, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  /** Winning needs an accepted quotation (goal 15); made directly for these deal tests. */
  async function acceptedQuotation(d) {
    const deal = await t.ownerDb('deals').where({ id: d.id }).first();
    const [q] = await t
      .ownerDb('quotations')
      .insert({
        tenant_id: deal.tenant_id,
        number: `QT-TEST-${(n += 1)}`,
        deal_id: deal.id,
        customer_id: deal.customer_id,
        owner_id: deal.owner_id,
      })
      .returning('id');
    await t.ownerDb('quotation_versions').insert({
      tenant_id: deal.tenant_id,
      quotation_id: q.id,
      version_no: 1,
      status: 'accepted',
      currency: 'PKR',
    });
  }

  /** A customer of each member, made once. */
  const cust = {};

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'deals-int-access-secret-123',
      JWT_REFRESH_SECRET: 'deals-int-refresh-secret-321',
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
    for (const s of await t
      .ownerDb('pipeline_stages')
      .where({ tenant_id: company.a })
      .orderBy('position')) {
      stage[s.name] = s;
    }
    for (const s of await t.ownerDb('pipeline_stages').where({ tenant_id: company.b })) {
      stageB[s.name] = s;
    }
    for (const who of ['exec1', 'exec2', 'smgr', 'cm', 'a', 'b']) cust[who] = await customer(who);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  const activities = (dealId) =>
    t.ownerDb('deal_activities').where({ deal_id: dealId }).orderBy('created_at');

  it('gives every company the default stages when setup finishes', async () => {
    const names = Object.keys(stage);
    expect(names).toEqual([
      'New',
      'Qualified',
      'Requirement/Proposal',
      'Quotation Sent',
      'Negotiation',
      'Won',
      'Lost',
    ]);
    expect(stage.Won).toMatchObject({ kind: 'won', probability: 100 });
    expect(stage.Lost).toMatchObject({ kind: 'lost', probability: 0 });
    expect(Object.keys(stageB)).toHaveLength(7);
  });

  describe('create', () => {
    it('uses the defaults: own deal, first open stage, its probability, created entry', async () => {
      const c = await contact('exec1', cust.exec1.id, 'Bilal');
      const d = await deal('exec1', {
        title: 'Laptops for HQ',
        customerId: cust.exec1.id,
        contactId: c.id,
        value: '1,250,000.50',
        expectedCloseDate: '2027-01-31',
        source: 'Referral',
      });
      expect(d).toMatchObject({
        title: 'Laptops for HQ',
        customerId: cust.exec1.id,
        customerName: cust.exec1.name,
        contactId: c.id,
        contactName: 'Bilal',
        ownerId: id.exec1,
        ownerName: 'exec1',
        stageId: stage.New.id,
        stageName: 'New',
        status: 'open',
        value: '1250000.50',
        currency: 'PKR',
        expectedCloseDate: '2027-01-31',
        probability: 10,
        source: 'Referral',
        notes: null,
        lostReason: null,
        closedAt: null,
        version: 1,
      });
      const acts = await activities(d.id);
      expect(acts.map((a) => a.type)).toEqual(['created']);
      expect(acts[0].created_by).toBe(id.exec1);

      const got = await api('exec1', 'get', `/deals/${d.id}`);
      expect(got.status).toBe(200);
      expect(got.body.data).toEqual(d);
    });

    it('accepts a given open stage and probability, refuses a closed or unknown stage', async () => {
      const d = await deal('exec1', {
        customerId: cust.exec1.id,
        stageId: stage.Qualified.id,
        probability: 33,
      });
      expect(d).toMatchObject({ stageId: stage.Qualified.id, probability: 33 });
      for (const stageId of [stage.Won.id, stageB.New.id]) {
        const res = await api('exec1', 'post', '/deals', {
          title: 'X',
          customerId: cust.exec1.id,
          stageId,
        });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_STAGE');
      }
    });

    it('refuses a contact of another customer', async () => {
      const other = await customer('exec1');
      const c = await contact('exec1', other.id, 'Wrong Person');
      const res = await api('exec1', 'post', '/deals', {
        title: 'X',
        customerId: cust.exec1.id,
        contactId: c.id,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('refuses an archived or invisible customer', async () => {
      const archived = await customer('exec1');
      expect((await api('exec1', 'post', `/customers/${archived.id}/archive`)).status).toBe(200);
      const a = await api('exec1', 'post', '/deals', { title: 'X', customerId: archived.id });
      expect(a.status).toBe(409);
      expect(a.body.error.code).toBe('CUSTOMER_ARCHIVED');
      const b = await api('exec1', 'post', '/deals', { title: 'X', customerId: cust.exec2.id });
      expect(b.status).toBe(404);
    });

    it('validates input', async () => {
      const res = await api('exec1', 'post', '/deals', { title: '', customerId: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('money', () => {
    it('keeps amounts exact and refuses numbers', async () => {
      const small = await deal('exec1', { customerId: cust.exec1.id, value: '0.10' });
      expect(small.value).toBe('0.10');
      const big = await deal('exec1', {
        customerId: cust.exec1.id,
        value: '9999999999999999.99',
      });
      expect(big.value).toBe('9999999999999999.99');
      expect((await api('exec1', 'get', `/deals/${big.id}`)).body.data.value).toBe(
        '9999999999999999.99',
      );
      const num = await api('exec1', 'post', '/deals', {
        title: 'X',
        customerId: cust.exec1.id,
        value: 400,
      });
      expect(num.status).toBe(400);
      const none = await deal('exec1', { customerId: cust.exec1.id, value: '' });
      expect(none.value).toBeNull();
    });
  });

  describe('data scope', () => {
    it('a sales executive sees and changes only their own deals', async () => {
      const mine = await deal('exec1', { customerId: cust.exec1.id });
      const other = await deal('exec2', { customerId: cust.exec2.id });
      const list = (await api('exec1', 'get', '/deals?pageSize=100')).body.data.map((x) => x.id);
      expect(list).toContain(mine.id);
      expect(list).not.toContain(other.id);
      expect((await api('exec1', 'get', `/deals/${other.id}`)).status).toBe(404);
      expect(
        (await api('exec1', 'patch', `/deals/${other.id}`, { version: 1, title: 'Y' })).status,
      ).toBe(404);
      expect(
        (
          await api('exec1', 'post', `/deals/${other.id}/stage`, {
            version: 1,
            stageId: stage.Qualified.id,
          })
        ).status,
      ).toBe(404);
      const board = (await api('exec1', 'get', '/deals/board')).body.data.flatMap((c) =>
        c.deals.map((d) => d.id),
      );
      expect(board).toContain(mine.id);
      expect(board).not.toContain(other.id);
    });

    it('a sales manager sees and changes the team, not others', async () => {
      const team = await deal('exec1', { customerId: cust.exec1.id });
      const other = await deal('exec2', { customerId: cust.exec2.id });
      expect((await api('smgr', 'get', `/deals/${team.id}`)).status).toBe(200);
      const upd = await api('smgr', 'patch', `/deals/${team.id}`, { version: 1, notes: 'Hi' });
      expect(upd.status).toBe(200);
      expect((await api('smgr', 'get', `/deals/${other.id}`)).status).toBe(404);
    });

    it('view without manage can read but not change', async () => {
      const d = await deal('exec1', { customerId: cust.exec1.id });
      expect((await api('auditor', 'get', `/deals/${d.id}`)).status).toBe(200);
      expect((await api('auditor', 'get', '/deals')).status).toBe(200);
      expect(
        (await api('auditor', 'patch', `/deals/${d.id}`, { version: 1, title: 'Y' })).status,
      ).toBe(403);
      expect(
        (await api('auditor', 'post', '/deals', { title: 'Y', customerId: cust.exec1.id })).status,
      ).toBe(403);
    });
  });

  describe('assigning', () => {
    it('an executive cannot make a deal for someone else', async () => {
      const res = await api('exec1', 'post', '/deals', {
        title: 'X',
        customerId: cust.exec1.id,
        ownerId: id.exec2,
      });
      expect(res.status).toBe(403);
      const own = await deal('exec1', { customerId: cust.exec1.id, ownerId: id.exec1 });
      expect(own.ownerId).toBe(id.exec1);
    });

    it('a manager gives deals only inside the team', async () => {
      const made = await deal('smgr', { customerId: cust.smgr.id, ownerId: id.exec1 });
      expect(made.ownerId).toBe(id.exec1);
      const outside = await api('smgr', 'post', '/deals', {
        title: 'X',
        customerId: cust.smgr.id,
        ownerId: id.exec2,
      });
      expect(outside.status).toBe(403);

      const d = await deal('smgr', { customerId: cust.smgr.id });
      const toExec2 = await api('smgr', 'patch', `/deals/${d.id}/owner`, { ownerId: id.exec2 });
      expect(toExec2.status).toBe(403);
      const toExec1 = await api('smgr', 'patch', `/deals/${d.id}/owner`, { ownerId: id.exec1 });
      expect(toExec1.status).toBe(200);
      expect(toExec1.body.data).toMatchObject({
        ownerId: id.exec1,
        ownerName: 'exec1',
        version: 2,
      });
      const acts = await activities(d.id);
      expect(acts.at(-1)).toMatchObject({
        type: 'owner_changed',
        meta: {
          fromOwnerId: id.smgr,
          fromOwnerName: 'smgr',
          toOwnerId: id.exec1,
          toOwnerName: 'exec1',
        },
      });
      // An executive has no assign permission at all.
      expect(
        (await api('exec1', 'patch', `/deals/${d.id}/owner`, { ownerId: id.smgr })).status,
      ).toBe(403);
    });

    it('refuses an inactive or unknown owner and a deal outside the assign scope', async () => {
      const d = await deal('cm', { customerId: cust.cm.id });
      const bOwner = await api('cm', 'patch', `/deals/${d.id}/owner`, { ownerId: id.bOwner });
      expect(bOwner.status).toBe(400);
      expect(bOwner.body.error.code).toBe('INVALID_OWNER');
      const outside = await deal('exec2', { customerId: cust.exec2.id });
      expect(
        (await api('smgr', 'patch', `/deals/${outside.id}/owner`, { ownerId: id.smgr })).status,
      ).toBe(404);
    });
  });

  describe('edit', () => {
    it('changes fields with a version check', async () => {
      const d = await deal('exec1', { customerId: cust.exec1.id, value: '100' });
      const upd = await api('exec1', 'patch', `/deals/${d.id}`, {
        version: 1,
        title: 'Renamed',
        value: '250.75',
        currency: 'USD',
        probability: 55,
        expectedCloseDate: '2027-03-01',
      });
      expect(upd.status).toBe(200);
      expect(upd.body.data).toMatchObject({
        title: 'Renamed',
        value: '250.75',
        currency: 'USD',
        probability: 55,
        expectedCloseDate: '2027-03-01',
        version: 2,
      });
      const stale = await api('exec1', 'patch', `/deals/${d.id}`, { version: 1, title: 'Old' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const other = await customer('exec1');
      const c = await contact('exec1', other.id, 'Elsewhere');
      const bad = await api('exec1', 'patch', `/deals/${d.id}`, { version: 2, contactId: c.id });
      expect(bad.status).toBe(400);
    });
  });

  describe('stage moves', () => {
    it('moves, loses with a reason, wins and reopens, writing timeline entries', async () => {
      const d = await deal('exec1', { customerId: cust.exec1.id });
      const move = (body) => api('exec1', 'post', `/deals/${d.id}/stage`, body);
      await acceptedQuotation(d);

      const q = await move({ version: 1, stageId: stage.Negotiation.id });
      expect(q.status).toBe(200);
      expect(q.body.data).toMatchObject({ stageName: 'Negotiation', probability: 80, version: 2 });

      expect((await move({ version: 1, stageId: stage.Won.id })).body.error.code).toBe(
        'VERSION_CONFLICT',
      );
      const noReason = await move({ version: 2, stageId: stage.Lost.id });
      expect(noReason.status).toBe(400);
      expect(noReason.body.error.code).toBe('LOST_REASON_REQUIRED');
      expect((await move({ version: 2, stageId: stageB.Won.id })).status).toBe(400);

      const lost = await move({ version: 2, stageId: stage.Lost.id, lostReason: 'Price too high' });
      expect(lost.body.data).toMatchObject({
        status: 'lost',
        lostReason: 'Price too high',
        probability: 0,
        version: 3,
      });
      expect(lost.body.data.closedAt).toBeTruthy();

      const won = await move({ version: 3, stageId: stage.Won.id });
      expect(won.body.data).toMatchObject({ status: 'won', lostReason: null, probability: 100 });
      expect(won.body.data.closedAt).toBeTruthy();

      const reopened = await move({ version: 4, stageId: stage.Qualified.id });
      expect(reopened.body.data).toMatchObject({
        status: 'open',
        closedAt: null,
        lostReason: null,
        probability: 25,
        version: 5,
      });

      const acts = await activities(d.id);
      expect(acts.map((a) => a.type)).toEqual([
        'created',
        'stage_changed',
        'stage_changed',
        'stage_changed',
        'stage_changed',
      ]);
      expect(acts[2].meta).toEqual({
        fromStageId: stage.Negotiation.id,
        fromStageName: 'Negotiation',
        toStageId: stage.Lost.id,
        toStageName: 'Lost',
        lostReason: 'Price too high',
      });
      expect(acts[4].meta).toEqual({
        fromStageId: stage.Won.id,
        fromStageName: 'Won',
        toStageId: stage.Qualified.id,
        toStageName: 'Qualified',
      });
    });
  });

  describe('list and board', () => {
    it('filters, searches literally and pages', async () => {
      const c = await customer('exec2', { name: 'Zeta 100% Imports' });
      const d1 = await deal('exec2', { title: 'Servers_rack', customerId: c.id });
      const d2 = await deal('exec2', { title: 'Servers rack two', customerId: c.id });
      const d3 = await deal('exec2', { title: 'Printers', customerId: cust.exec2.id });
      await acceptedQuotation(d3);
      await api('exec2', 'post', `/deals/${d3.id}/stage`, { version: 1, stageId: stage.Won.id });

      const byTitle = await api('exec2', 'get', `/deals?search=${encodeURIComponent('Servers_')}`);
      expect(byTitle.body.data.map((x) => x.id)).toEqual([d1.id]);
      const byCustomer = await api('exec2', 'get', `/deals?search=${encodeURIComponent('100%')}`);
      expect(byCustomer.body.data.map((x) => x.id)).toEqual([d2.id, d1.id]);
      const paged = await api('exec2', 'get', `/deals?customerId=${c.id}&pageSize=1&page=2`);
      expect(paged.body.page).toEqual({ page: 2, pageSize: 1, total: 2 });
      expect(paged.body.data.map((x) => x.id)).toEqual([d1.id]);

      const openOnly = (await api('exec2', 'get', '/deals?pageSize=100')).body.data.map(
        (x) => x.id,
      );
      expect(openOnly).not.toContain(d3.id);
      const won = await api('exec2', 'get', '/deals?status=won');
      expect(won.body.data.map((x) => x.id)).toEqual([d3.id]);
      const byStage = await api('exec2', 'get', `/deals?status=all&stageId=${stage.Won.id}`);
      expect(byStage.body.data.map((x) => x.id)).toEqual([d3.id]);
      const byOwner = await api('cm', 'get', `/deals?ownerId=${id.exec2}&status=all&pageSize=100`);
      expect(byOwner.body.data.every((x) => x.ownerId === id.exec2)).toBe(true);
    });

    it('shows one column per active stage with counts and totals per currency', async () => {
      // A fresh owner keeps the numbers of this test apart.
      await member('exec3', 'exec3@alpha.test', 'sales_executive');
      const c = await customer('exec3');
      await deal('exec3', { customerId: c.id, value: '0.10' });
      await deal('exec3', { customerId: c.id, value: '0.20' });
      await deal('exec3', { customerId: c.id, value: '5.00', currency: 'USD' });
      await deal('exec3', { customerId: c.id });
      const w = await deal('exec3', { customerId: c.id, value: '1000' });
      await acceptedQuotation(w);
      await api('exec3', 'post', `/deals/${w.id}/stage`, { version: 1, stageId: stage.Won.id });
      const old = await deal('exec3', { customerId: c.id, value: '7' });
      await acceptedQuotation(old);
      await api('exec3', 'post', `/deals/${old.id}/stage`, { version: 1, stageId: stage.Won.id });
      await t
        .ownerDb('deals')
        .where({ id: old.id })
        .update({ closed_at: t.ownerDb.raw(`now() - interval '40 days'`) });

      const res = await api('exec3', 'get', '/deals/board');
      expect(res.status).toBe(200);
      const cols = res.body.data;
      expect(cols.map((col) => col.stage.name)).toEqual(Object.keys(stage));
      const newCol = cols[0];
      expect(newCol.count).toBe(4);
      expect(newCol.deals).toHaveLength(4);
      expect(newCol.totals).toEqual([
        { currency: 'PKR', amount: '0.30' },
        { currency: 'USD', amount: '5.00' },
      ]);
      const wonCol = cols.find((col) => col.stage.kind === 'won');
      expect(wonCol.count).toBe(1);
      expect(wonCol.deals.map((d) => d.id)).toEqual([w.id]);
      expect(wonCol.totals).toEqual([{ currency: 'PKR', amount: '1000.00' }]);

      const searched = await api('exec3', 'get', '/deals/board?search=nothing-like-this');
      expect(searched.body.data.every((col) => col.count === 0)).toBe(true);
    });
  });

  describe('tenant isolation', () => {
    it('company B cannot read or change company A deals or use A customers and stages', async () => {
      const d = await deal('a', { customerId: cust.a.id });
      expect((await api('b', 'get', `/deals/${d.id}`)).status).toBe(404);
      expect((await api('b', 'patch', `/deals/${d.id}`, { version: 1, title: 'X' })).status).toBe(
        404,
      );
      expect(
        (await api('b', 'post', `/deals/${d.id}/stage`, { version: 1, stageId: stageB.Won.id }))
          .status,
      ).toBe(404);
      expect((await api('b', 'patch', `/deals/${d.id}/owner`, { ownerId: id.bOwner })).status).toBe(
        404,
      );
      expect((await api('b', 'get', '/deals?status=all&pageSize=100')).body.data).toEqual([]);
      const board = (await api('b', 'get', '/deals/board')).body.data;
      expect(board.flatMap((c) => c.deals)).toEqual([]);
      expect(board.map((c) => c.stage.id).sort()).toEqual(
        Object.values(stageB)
          .map((s) => s.id)
          .sort(),
      );

      expect((await api('b', 'post', '/deals', { title: 'X', customerId: cust.a.id })).status).toBe(
        404,
      );
      const stageRes = await api('b', 'post', '/deals', {
        title: 'X',
        customerId: cust.b.id,
        stageId: stage.New.id,
      });
      expect(stageRes.status).toBe(400);
      const ownerRes = await api('b', 'post', '/deals', {
        title: 'X',
        customerId: cust.b.id,
        ownerId: id.aOwner,
      });
      expect(ownerRes.status).toBe(400);
      const mine = await deal('b', { customerId: cust.b.id });
      const moveToA = await api('b', 'post', `/deals/${mine.id}/stage`, {
        version: 1,
        stageId: stage.Won.id,
      });
      expect(moveToA.status).toBe(400);
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const d = await deal('exec1', { customerId: cust.exec1.id });
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const add = await api('exec1', 'post', '/deals', { title: 'X', customerId: cust.exec1.id });
        expect(add.status).toBe(403);
        expect(add.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const patch = await api('exec1', 'patch', `/deals/${d.id}`, { version: 1, title: 'Y' });
        expect(patch.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const move = await api('exec1', 'post', `/deals/${d.id}/stage`, {
          version: 1,
          stageId: stage.Won.id,
        });
        expect(move.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const owner = await api('smgr', 'patch', `/deals/${d.id}/owner`, { ownerId: id.smgr });
        expect(owner.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('exec1', 'get', `/deals/${d.id}`)).status).toBe(200);
        expect((await api('exec1', 'get', '/deals/board')).status).toBe(200);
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
      const d = await deal('smgr', { customerId: cust.smgr.id, value: '10' });
      await api('smgr', 'patch', `/deals/${d.id}`, { version: 1, value: '20' });
      await api('smgr', 'patch', `/deals/${d.id}/owner`, { ownerId: id.exec1 });
      await api('smgr', 'post', `/deals/${d.id}/stage`, {
        version: 3,
        stageId: stage.Lost.id,
        lostReason: 'No budget',
      });
      const rows = await t
        .ownerDb('audit_log')
        .where({ entity_type: 'deal', entity_id: d.id })
        .orderBy('created_at');
      expect(rows.map((r) => r.action)).toEqual([
        'deal.created',
        'deal.updated',
        'deal.owner_changed',
        'deal.stage_changed',
      ]);
      expect(rows.every((r) => r.actor_user_id === id.smgr && r.tenant_id === company.a)).toBe(
        true,
      );
      expect(rows[1].old_values).toEqual({ value: '10.00' });
      expect(rows[1].new_values).toEqual({ value: '20' });
      expect(rows[3].new_values).toMatchObject({ status: 'lost', lostReason: 'No budget' });
    });
  });
});
