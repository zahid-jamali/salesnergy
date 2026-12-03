// Sales targets (goal 16) over HTTP against real Postgres: who may set targets, period rules, splits and
// warnings, achievement from the sales order team path snapshot (Pakistan dates, exact sums), progress,
// leaderboard, visibility, versions, delete, tenant isolation, suspension and audit.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { targetProgress } from '@salesnergy/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'lantern-orchid-42-river';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

// Periods used by different tests so they do not disturb each other.
const SPLIT = { periodStart: '2027-01-01', periodEnd: '2027-06-30' };
const ORDERS = { periodStart: '2026-10-01', periodEnd: '2026-12-31' };
const PAST = { periodStart: '2025-01-01', periodEnd: '2025-03-31' };
const qs = (p) => `periodStart=${p.periodStart}&periodEnd=${p.periodEnd}`;

describe.skipIf(!hasAdminUrl)('sales targets (real Postgres)', () => {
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

  /** Adds a member of company A directly (test setup only). */
  async function member(key, email, roleId, extra = {}, { signIn = true } = {}) {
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
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: roleId });
    id[key] = u.id;
    if (signIn) token[key] = (await login(email, PW)).body.accessToken;
  }

  const roleOf = async (templateKey) =>
    (
      await t
        .ownerDb('roles')
        .where({ tenant_id: company.a, template_key: templateKey })
        .first('id')
    ).id;

  // ---- Sales orders made directly (the sales orders module is tested on its own) ------------------
  let n = 0;
  let customerId;
  let dealId;
  async function order({ owner, teamPath, status = 'confirmed', confirmedAt, base, tenant }) {
    n += 1;
    const tenantId = tenant ?? company.a;
    const [q] = await t
      .ownerDb('quotations')
      .insert({
        tenant_id: tenantId,
        number: `QT-T-${n}`,
        deal_id: dealId[tenantId],
        customer_id: customerId[tenantId],
        owner_id: owner,
      })
      .returning('id');
    const [v] = await t
      .ownerDb('quotation_versions')
      .insert({
        tenant_id: tenantId,
        quotation_id: q.id,
        version_no: 1,
        status: 'accepted',
        currency: 'PKR',
      })
      .returning('id');
    await t.ownerDb('sales_orders').insert({
      tenant_id: tenantId,
      number: `SO-T-${n}`,
      quotation_id: q.id,
      quotation_version_id: v.id,
      deal_id: dealId[tenantId],
      customer_id: customerId[tenantId],
      owner_id: owner,
      owner_name: 'Owner',
      team_path: teamPath,
      status,
      currency: 'PKR',
      subtotal: base ?? '0',
      discount_total: '0',
      net_total: base ?? '0',
      tax_total: '0',
      grand_total: base ?? '0',
      base_currency: 'PKR',
      base_rate: status === 'draft' ? null : '1',
      base_net_total: status === 'draft' ? null : base,
      confirmed_at: confirmedAt ?? null,
      cancelled_at: status === 'cancelled' ? new Date() : null,
      cancel_reason: status === 'cancelled' ? 'Customer changed mind' : null,
    });
  }

  async function setupSales(tenantId, ownerId) {
    const [c] = await t
      .ownerDb('customers')
      .insert({ tenant_id: tenantId, owner_id: ownerId, name: 'Target Customer', name_key: 'tc' })
      .returning('id');
    const stage = await t
      .ownerDb('pipeline_stages')
      .where({ tenant_id: tenantId })
      .orderBy('position')
      .first('id');
    const [d] = await t
      .ownerDb('deals')
      .insert({
        tenant_id: tenantId,
        title: 'Target Deal',
        customer_id: c.id,
        owner_id: ownerId,
        stage_id: stage.id,
      })
      .returning('id');
    customerId[tenantId] = c.id;
    dealId[tenantId] = d.id;
  }

  const setTarget = (who, userId, period, amount, extra = {}) =>
    api(who, 'put', '/targets', {
      userId,
      periodKind: extra.periodKind ?? 'custom',
      ...period,
      amount,
      ...extra,
    });
  const board = async (who, period) => {
    const res = await api(who, 'get', `/targets?${qs(period)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
  };
  const row = (data, userId) => data.people.find((p) => p.userId === userId);

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'targets-int-access-secret-123',
      JWT_REFRESH_SECRET: 'targets-int-refresh-secret-321',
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
      .update({ custom_limits: { maxUsers: 20 } });
    await member('cm', 'cm@alpha.test', await roleOf('company_manager'));
    await member('director', 'director@alpha.test', await roleOf('sales_director'));
    await member('mgr', 'mgr@alpha.test', await roleOf('sales_manager'), {
      reports_to: id.director,
    });
    const execRole = await roleOf('sales_executive');
    await member('exec1', 'exec1@alpha.test', execRole, { reports_to: id.mgr });
    await member('exec2', 'exec2@alpha.test', execRole, { reports_to: id.mgr });
    await member(
      'gone',
      'gone@alpha.test',
      execRole,
      { reports_to: id.mgr, status: 'disabled' },
      { signIn: false },
    );
    await member('finance', 'finance@alpha.test', await roleOf('finance_manager'));
    // Sees every target but manages only their own team (nobody reports to them).
    const [lead] = await t
      .ownerDb('roles')
      .insert({ tenant_id: company.a, name: 'Target lead' })
      .returning('id');
    await t.ownerDb('role_permissions').insert([
      {
        tenant_id: company.a,
        role_id: lead.id,
        permission_key: 'sales.target.view',
        effect: 'allow',
        scope: 'all',
      },
      {
        tenant_id: company.a,
        role_id: lead.id,
        permission_key: 'sales.target.manage',
        effect: 'allow',
        scope: 'team',
      },
    ]);
    await member('lead', 'lead@alpha.test', lead.id);
    customerId = {};
    dealId = {};
    await setupSales(company.a, id.aOwner);
    await setupSales(company.b, id.bOwner);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('setting targets', () => {
    it('lets the director set the manager target and the manager split it to the executives', async () => {
      const m = await setTarget('director', id.mgr, SPLIT, '1,000,000', {
        periodKind: '6m',
        notes: 'H1',
      });
      expect(m.status, JSON.stringify(m.body)).toBe(200);
      expect(m.body.data).toMatchObject({
        userId: id.mgr,
        amount: '1000000.00',
        currency: 'PKR',
        periodKind: '6m',
        ...SPLIT,
        notes: 'H1',
        version: 1,
        setBy: id.director,
        setByName: 'director',
      });
      expect((await setTarget('mgr', id.exec1, SPLIT, '600000', { periodKind: '6m' })).status).toBe(
        200,
      );
      expect((await setTarget('mgr', id.exec2, SPLIT, '300000', { periodKind: '6m' })).status).toBe(
        200,
      );

      let data = await board('director', SPLIT);
      expect(data.currency).toBe('PKR');
      expect(data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row(data, id.mgr).splitWarning).toEqual({
        reportsTotal: '900000.00',
        difference: '-100000.00',
      });
      expect(row(data, id.exec1).splitWarning).toBeNull();
      // The director has no target of their own: it counts as 0 against the manager's.
      expect(row(data, id.director).target).toBeNull();
      expect(row(data, id.director).splitWarning).toEqual({
        reportsTotal: '1000000.00',
        difference: '1000000.00',
      });
      expect(row(data, id.director).progress).toBeNull();
      expect(row(data, id.mgr).target).toMatchObject({ id: m.body.data.id, version: 1 });

      // Over-split: the reports' total is above the manager's target.
      await setTarget('mgr', id.exec2, SPLIT, '500000', { periodKind: '6m', version: 1 });
      data = await board('mgr', SPLIT);
      expect(row(data, id.mgr).splitWarning).toEqual({
        reportsTotal: '1100000.00',
        difference: '100000.00',
      });

      const fix = await setTarget('mgr', id.exec2, SPLIT, '400000', {
        periodKind: '6m',
        version: 2,
      });
      expect(fix.status).toBe(200);
      expect(fix.body.data.version).toBe(3);
      data = await board('mgr', SPLIT);
      expect(row(data, id.mgr).splitWarning).toBeNull();
      expect(row(data, id.mgr).reportsToId).toBe(id.director);
      expect(row(data, id.exec2).target).toMatchObject({ amount: '400000.00', setByName: 'mgr' });
    });

    it('does not let an executive set targets', async () => {
      const res = await setTarget('exec1', id.exec2, SPLIT, '1');
      expect(res.status).toBe(403);
      expect((await setTarget('exec1', id.exec1, SPLIT, '1')).status).toBe(403);
    });

    it('stops people setting their own target unless their access is company-wide', async () => {
      const own = await setTarget('mgr', id.mgr, SPLIT, '5');
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe('FORBIDDEN');
      expect((await setTarget('director', id.director, SPLIT, '5')).status).toBe(403);
      expect((await setTarget('cm', id.cm, SPLIT, '5000')).status).toBe(200);
      expect((await setTarget('a', id.aOwner, SPLIT, '9000')).status).toBe(200);
      expect((await setTarget('cm', id.director, SPLIT, '2000000')).status).toBe(200);
      expect((await setTarget('a', id.lead, SPLIT, '10')).status).toBe(200);
    });

    it('answers 404 outside the view scope and 403 when visible but outside the manage scope', async () => {
      const hidden = await setTarget('mgr', id.cm, SPLIT, '5');
      expect(hidden.status).toBe(404);
      const outside = await setTarget('lead', id.exec1, SPLIT, '5');
      expect(outside.status).toBe(403);
      // A person that does not exist looks the same as a hidden one.
      expect(
        (await setTarget('cm', '00000000-0000-4000-8000-000000000000', SPLIT, '5')).status,
      ).toBe(404);
    });

    it('only sets targets for active people', async () => {
      const res = await setTarget('mgr', id.gone, SPLIT, '5');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PERSON');
      const data = await board('mgr', SPLIT);
      expect(row(data, id.gone)).toBeUndefined();
    });

    it('checks the period', async () => {
      const bad = [
        { periodKind: '3m', periodStart: '2027-01-02', periodEnd: '2027-04-01' },
        { periodKind: '3m', periodStart: '2027-01-01', periodEnd: '2027-03-30' },
        { periodKind: '12m', periodStart: '2027-01-01', periodEnd: '2027-06-30' },
        { periodKind: 'custom', periodStart: '2027-03-01', periodEnd: '2027-02-01' },
        { periodKind: 'custom', periodStart: '2027-01-01', periodEnd: '2028-06-01' },
      ];
      for (const p of bad) {
        const res = await api('cm', 'put', '/targets', { userId: id.exec1, amount: '1', ...p });
        expect(res.status, JSON.stringify(p)).toBe(400);
      }
      const ok = await api('cm', 'put', '/targets', {
        userId: id.exec1,
        amount: '1',
        periodKind: '3m',
        periodStart: '2027-01-01',
        periodEnd: '2027-03-31',
      });
      expect(ok.status).toBe(200);
      for (const amount of ['-5', '1.234', 'abc', 5]) {
        const res = await setTarget('cm', id.exec1, SPLIT, amount);
        expect(res.status, String(amount)).toBe(400);
      }
      expect(
        (await api('cm', 'get', '/targets?periodStart=2027-02-01&periodEnd=2027-01-01')).status,
      ).toBe(400);
      expect((await api('cm', 'get', '/targets')).status).toBe(400);
    });

    it('refuses a stale version', async () => {
      const period = { periodStart: '2027-07-01', periodEnd: '2027-07-31' };
      expect((await setTarget('mgr', id.exec1, period, '100')).status).toBe(200);
      expect((await setTarget('mgr', id.exec1, period, '200', { version: 1 })).status).toBe(200);
      const stale = await setTarget('mgr', id.exec1, period, '300', { version: 1 });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      // Without a version the latest wins.
      const last = await setTarget('mgr', id.exec1, period, '300');
      expect(last.body.data).toMatchObject({ amount: '300.00', version: 3 });
      // Editing a target that no longer exists.
      const other = { periodStart: '2027-08-01', periodEnd: '2027-08-31' };
      expect((await setTarget('mgr', id.exec1, other, '1', { version: 2 })).status).toBe(409);
    });
  });

  describe('achievement', () => {
    it('credits counted orders to everyone on the team path by Pakistan confirmation date', async () => {
      const path1 = [id.exec1, id.mgr, id.director];
      const path2 = [id.exec2, id.mgr, id.director];
      // 1 October 00:30 in Pakistan: inside.
      await order({
        owner: id.exec1,
        teamPath: path1,
        confirmedAt: '2026-09-30T19:30:00Z',
        base: '1000.10',
      });
      await order({
        owner: id.exec1,
        teamPath: path1,
        status: 'delivered',
        confirmedAt: '2026-11-15T10:00:00Z',
        base: '0.20',
      });
      await order({ owner: id.exec1, teamPath: path1, status: 'draft', base: '999' });
      await order({
        owner: id.exec1,
        teamPath: path1,
        status: 'cancelled',
        confirmedAt: '2026-11-01T10:00:00Z',
        base: '500.00',
      });
      // 1 January 00:30 and 30 September 23:30 in Pakistan: outside.
      await order({
        owner: id.exec1,
        teamPath: path1,
        confirmedAt: '2026-12-31T19:30:00Z',
        base: '700',
      });
      await order({
        owner: id.exec1,
        teamPath: path1,
        confirmedAt: '2026-09-30T18:30:00Z',
        base: '800',
      });
      await order({
        owner: id.exec2,
        teamPath: path2,
        confirmedAt: '2026-11-10T10:00:00Z',
        base: '2000.00',
      });

      // exec2 moves to report to the director; old credit stays with the manager.
      await t.ownerDb('users').where({ id: id.exec2 }).update({ reports_to: id.director });
      try {
        await order({
          owner: id.exec2,
          teamPath: [id.exec2, id.director],
          confirmedAt: '2026-11-20T10:00:00Z',
          base: '50.00',
        });
        const data = await board('cm', ORDERS);
        expect(row(data, id.exec1).achieved).toBe('1000.30');
        expect(row(data, id.exec2).achieved).toBe('2050.00');
        expect(row(data, id.mgr).achieved).toBe('3000.30');
        expect(row(data, id.director).achieved).toBe('3050.30');
        expect(row(data, id.cm).achieved).toBe('0.00');
      } finally {
        await t.ownerDb('users').where({ id: id.exec2 }).update({ reports_to: id.mgr });
      }
    });

    it('sums exactly', async () => {
      const period = { periodStart: '2026-06-01', periodEnd: '2026-06-30' };
      for (const base of ['0.10', '0.20', '9999999999999.99', '0.01']) {
        await order({
          owner: id.exec1,
          teamPath: [id.exec1],
          confirmedAt: '2026-06-10T10:00:00Z',
          base,
        });
      }
      const data = await board('cm', period);
      expect(row(data, id.exec1).achieved).toBe('10000000000000.30');
    });

    it('reports progress against the target', async () => {
      await order({
        owner: id.exec1,
        teamPath: [id.exec1, id.mgr],
        confirmedAt: '2025-02-10T10:00:00Z',
        base: '333.33',
      });
      expect((await setTarget('mgr', id.exec1, PAST, '1000', { periodKind: '3m' })).status).toBe(
        200,
      );
      const data = await board('mgr', PAST);
      const r = row(data, id.exec1);
      expect(r.achieved).toBe('333.33');
      expect(r.progress).toEqual(
        targetProgress({ target: '1000.00', achieved: '333.33', ...PAST, today: data.today }),
      );
      // The period is over, so the whole target was expected.
      expect(r.progress).toMatchObject({
        percent: '33.33',
        expected: '1000.00',
        onPace: false,
        shortfall: '666.67',
        totalDays: 90,
        elapsedDays: 90,
      });
    });
  });

  describe('leaderboard', () => {
    it('ranks people with a target by percent, then achieved', async () => {
      // Achieved in ORDERS: exec1 1000.30, exec2 2050.00, mgr 3000.30, director 3050.30.
      await setTarget('cm', id.exec1, ORDERS, '2000', { periodKind: '3m' });
      await setTarget('cm', id.exec2, ORDERS, '2050', { periodKind: '3m' });
      await setTarget('cm', id.mgr, ORDERS, '0', { periodKind: '3m' });
      await setTarget('cm', id.director, ORDERS, '10000', { periodKind: '3m' });
      const res = await api('cm', 'get', `/targets/leaderboard?${qs(ORDERS)}`);
      expect(res.status).toBe(200);
      expect(res.body.data.currency).toBe('PKR');
      expect(
        res.body.data.people.map((p) => [p.rank, p.fullName, p.target, p.achieved, p.percent]),
      ).toEqual([
        [1, 'exec2', '2050.00', '2050.00', '100.00'],
        [2, 'exec1', '2000.00', '1000.30', '50.02'],
        [3, 'director', '10000.00', '3050.30', '30.50'],
        [4, 'mgr', '0.00', '3000.30', null],
      ]);
      const mine = await api('exec1', 'get', `/targets/leaderboard?${qs(ORDERS)}`);
      expect(mine.body.data.people.map((p) => p.userId)).toEqual([id.exec1]);
    });
  });

  describe('visibility', () => {
    it('shows an executive only their own row and a manager their team', async () => {
      const own = await board('exec1', SPLIT);
      expect(own.people.map((p) => p.userId)).toEqual([id.exec1]);
      const team = await board('mgr', SPLIT);
      expect(team.people.map((p) => p.userId).sort()).toEqual([id.mgr, id.exec1, id.exec2].sort());
      const all = await board('finance', SPLIT);
      expect(all.people.map((p) => p.userId)).toEqual(
        expect.arrayContaining([id.cm, id.director, id.mgr, id.exec1, id.exec2, id.aOwner]),
      );
      expect(all.people.map((p) => p.userId)).not.toContain(id.gone);
      expect((await api('finance', 'put', '/targets', {})).status).toBe(403);
    });
  });

  describe('delete', () => {
    it('removes a target inside the manage scope', async () => {
      const period = { periodStart: '2027-09-01', periodEnd: '2027-09-30' };
      const made = (await setTarget('mgr', id.exec2, period, '77')).body.data;
      expect((await api('exec2', 'delete', `/targets/${made.id}`)).status).toBe(403);
      expect((await api('lead', 'delete', `/targets/${made.id}`)).status).toBe(403);
      expect((await api('b', 'delete', `/targets/${made.id}`)).status).toBe(404);
      const del = await api('mgr', 'delete', `/targets/${made.id}`);
      expect(del.status).toBe(204);
      expect(row(await board('mgr', period), id.exec2).target).toBeNull();
      expect((await api('mgr', 'delete', `/targets/${made.id}`)).status).toBe(404);
      expect((await api('mgr', 'delete', '/targets/not-an-id')).status).toBe(400);

      // A manager cannot remove their own target either.
      const mine = (await setTarget('director', id.mgr, period, '5')).body.data;
      expect((await api('mgr', 'delete', `/targets/${mine.id}`)).status).toBe(403);
      // And cannot see their director's.
      const boss = (await setTarget('cm', id.director, period, '5')).body.data;
      expect((await api('mgr', 'delete', `/targets/${boss.id}`)).status).toBe(404);
    });
  });

  describe('tenant isolation', () => {
    it('keeps each company to its own people and targets', async () => {
      const data = await board('b', SPLIT);
      expect(data.people.map((p) => p.userId)).toEqual([id.bOwner]);
      const lb = await api('b', 'get', `/targets/leaderboard?${qs(ORDERS)}`);
      expect(lb.body.data.people).toEqual([]);
      expect((await setTarget('b', id.exec1, SPLIT, '5')).status).toBe(404);
      // B's own orders never count for A, and A's never for B.
      await order({
        owner: id.bOwner,
        teamPath: [id.bOwner],
        confirmedAt: '2026-11-10T10:00:00Z',
        base: '123.45',
        tenant: company.b,
      });
      expect(row(await board('b', ORDERS), id.bOwner).achieved).toBe('123.45');
      expect(row(await board('cm', ORDERS), id.exec1).achieved).toBe('1000.30');
      expect(
        await t.ownerDb('sales_targets').where({ tenant_id: company.b }).count({ n: '*' }).first(),
      ).toEqual({ n: '0' });
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const period = { periodStart: '2027-10-01', periodEnd: '2027-10-31' };
      const made = (await setTarget('mgr', id.exec1, period, '10')).body.data;
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const put = await setTarget('mgr', id.exec1, period, '20');
        expect(put.status).toBe(403);
        expect(put.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const del = await api('mgr', 'delete', `/targets/${made.id}`);
        expect(del.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('mgr', 'get', `/targets?${qs(period)}`)).status).toBe(200);
        expect((await api('mgr', 'get', `/targets/leaderboard?${qs(period)}`)).status).toBe(200);
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });
  });

  describe('audit', () => {
    it('records every change with the old and new amount', async () => {
      const period = { periodStart: '2027-11-01', periodEnd: '2027-11-30' };
      const made = (await setTarget('mgr', id.exec1, period, '100')).body.data;
      await setTarget('mgr', id.exec1, period, '150.50');
      await api('mgr', 'delete', `/targets/${made.id}`);
      const rows = await t
        .ownerDb('audit_log')
        .where({ entity_type: 'sales_target', entity_id: made.id })
        .orderBy('created_at');
      expect(rows.map((r) => r.action)).toEqual(['target.set', 'target.set', 'target.deleted']);
      expect(rows.every((r) => r.actor_user_id === id.mgr && r.tenant_id === company.a)).toBe(true);
      expect(rows[0].old_values).toBeNull();
      expect(rows[0].new_values).toMatchObject({ userId: id.exec1, amount: '100.00' });
      expect(rows[1].old_values).toEqual({ amount: '100.00' });
      expect(rows[1].new_values).toMatchObject({ amount: '150.50' });
      expect(rows[2].old_values).toMatchObject({ userId: id.exec1, amount: '150.50' });
    });
  });
});
