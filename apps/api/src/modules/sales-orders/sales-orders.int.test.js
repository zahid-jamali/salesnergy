// Sales orders (goal 16) over HTTP against real Postgres: made from an accepted quotation (included and
// selected lines only, exact totals), numbering, one order per quotation, team path snapshot, draft
// edits with version checks, confirm in the same and a foreign currency, cancel, cost permission, data
// scope, tenant isolation, suspension and audit.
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

/** A line with simple defaults. */
const L = (o = {}) => ({
  description: 'Item',
  quantity: '1',
  unitPrice: '100.00',
  currency: 'PKR',
  ...o,
});
/** A section. */
const S = (title, mode, lines, extra = {}) => ({ title, mode, lines, ...extra });

describe.skipIf(!hasAdminUrl)('sales orders (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  const prod = {};
  const brand = {};
  const cust = {};
  let codeA;
  let n = 0;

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

  async function customer(who) {
    n += 1;
    const res = await api(who, 'post', '/customers', {
      name: `Order Customer ${n} Karachi`,
      allowDuplicate: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  async function deal(who, title = `Deal ${(n += 1)}`) {
    const res = await api(who, 'post', '/deals', { title, customerId: cust[who].id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  const act = async (who, q, action, body, status = 200) => {
    const res = await api(who, 'post', `/quotations/${q.id}/${action}`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body.data;
  };

  /**
   * A quotation the customer accepted: an included section plus optional HP and Dell sections, of
   * which the customer chose HP. In another currency every line uses that currency.
   */
  async function acceptedQuote(who, { currency = 'PKR', title } = {}) {
    const d = await deal(who, title);
    const made = await api(who, 'post', '/quotations', { dealId: d.id, currency });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const q = made.body.data;
    const c = { currency };
    const save = await api(who, 'put', `/quotations/${q.id}/versions/${q.latestVersion}`, {
      lockVersion: q.current.lockVersion,
      currency,
      exchangeRates: {},
      validUntil: q.current.validUntil,
      sections: [
        S('Services', 'included', [
          L({ ...c, description: 'Installation', quantity: '2', unitPrice: '150.00' }),
          L({ ...c, description: 'Cabling', unitPrice: '99.99', taxRate: '18' }),
        ]),
        S(
          'HP option',
          'optional',
          [
            L({
              ...c,
              productId: currency === 'PKR' ? prod.laptop : undefined,
              description: 'HP laptop',
              quantity: '3',
              unitPrice: '1000.00',
              discountPercent: '5',
              taxRate: '18',
            }),
          ],
          { brandId: brand.hp },
        ),
        S(
          'Dell option',
          'optional',
          [L({ ...c, description: 'Dell server', unitPrice: '5000.00' })],
          { brandId: brand.dell },
        ),
      ],
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const hpSection = save.body.data.current.sections.find((s) => s.title === 'HP option');
    await act(who, q, 'submit');
    await act(who, q, 'send');
    return act(who, q, 'accept', { selectedSectionIds: [hpSection.id] });
  }

  async function order(who, quotationId) {
    const res = await api(who, 'post', '/sales-orders', { quotationId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  /** A draft order owned by `who` made from a new accepted quotation. */
  const freshOrder = async (who, opts) => order(who, (await acceptedQuote(who, opts)).id);

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'orders-int-access-secret-123',
      JWT_REFRESH_SECRET: 'orders-int-refresh-secret-321',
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
      .update({ custom_limits: { maxUsers: 10 }, custom_features: { multiBrandQuotations: true } });
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.b })
      .update({ custom_features: { multiBrandQuotations: true } });
    await member('cm', 'cm@alpha.test', 'company_manager');
    await member('dir', 'dir@alpha.test', 'sales_director');
    await member('smgr', 'smgr@alpha.test', 'sales_manager', { reports_to: id.dir });
    await member('exec1', 'exec1@alpha.test', 'sales_executive', { reports_to: id.smgr });
    await member('exec2', 'exec2@alpha.test', 'sales_executive');
    await member('auditor', 'auditor@alpha.test', 'auditor');
    for (const who of ['exec1', 'exec2', 'smgr', 'cm', 'a', 'b']) cust[who] = await customer(who);

    for (const [key, tenant, name] of [
      ['hp', 'a', 'HP'],
      ['dell', 'a', 'Dell'],
    ]) {
      const [row] = await t
        .ownerDb('brands')
        .insert({ tenant_id: company[tenant], name })
        .returning('id');
      brand[key] = row.id;
    }
    const [laptop] = await t
      .ownerDb('products')
      .insert({
        tenant_id: company.a,
        name: 'HP ProBook',
        brand_id: brand.hp,
        sale_price: '1000',
        cost_price: '800',
        currency: 'PKR',
      })
      .returning('id');
    prod.laptop = laptop.id;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('create', () => {
    it('copies the included and selected lines with brand names and the accepted totals', async () => {
      const q = await acceptedQuote('exec1', { title: 'Laptops for HQ' });
      const o = await order('exec1', q.id);
      const full = (await api('cm', 'get', `/quotations/${q.id}`)).body.data.current;

      expect(o.number).toMatch(/^SO-\d{4}-\d{4}$/);
      expect(o).toMatchObject({
        status: 'draft',
        quotationId: q.id,
        quotationNumber: q.number,
        dealId: q.dealId,
        dealTitle: 'Laptops for HQ',
        customerId: cust.exec1.id,
        customerName: cust.exec1.name,
        ownerId: id.exec1,
        ownerName: 'exec1',
        currency: 'PKR',
        baseCurrency: 'PKR',
        baseRate: null,
        baseNetTotal: null,
        confirmedAt: null,
        version: 1,
      });
      // The executive has no cost permission: totals without cost and margin.
      expect(o.totals).toEqual({
        subtotal: full.totals.subtotal,
        discount: full.totals.discount,
        net: full.totals.net,
        tax: full.totals.tax,
        grandTotal: full.totals.grandTotal,
      });
      expect(o.lines.map((l) => [l.position, l.sectionTitle, l.brandName, l.description])).toEqual([
        [1, 'Services', null, 'Installation'],
        [2, 'Services', null, 'Cabling'],
        [3, 'HP option', 'HP', 'HP laptop'],
      ]);
      expect(o.lines[2]).toMatchObject({
        brandId: brand.hp,
        productId: prod.laptop,
        quantity: '3.000',
        unit: expect.any(String),
        unitPrice: '1000.00',
        currency: 'PKR',
        discountPercent: '5.00',
        taxRate: '18.00',
        amounts: full.sections[1].lines[0].amounts,
      });
      expect(o.lines[2]).not.toHaveProperty('cost');

      // With the cost permission the cost and margin of the accepted version show.
      const seen = (await api('cm', 'get', `/sales-orders/${o.id}`)).body.data;
      expect(seen.totals).toMatchObject({ cost: full.totals.cost, margin: full.totals.margin });
      expect(seen.lines[2].cost).toBe('2400.00');
    });

    it('numbers orders in sequence and allows one order per quotation', async () => {
      const q1 = await acceptedQuote('exec1');
      const q2 = await acceptedQuote('exec1');
      const o1 = await order('exec1', q1.id);
      const o2 = await order('exec1', q2.id);
      const seq = (o) => Number(o.number.split('-')[2]);
      expect(seq(o2)).toBe(seq(o1) + 1);

      const again = await api('smgr', 'post', '/sales-orders', { quotationId: q1.id });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('ORDER_EXISTS');
    });

    it('refuses a quotation the customer has not accepted', async () => {
      const d = await deal('exec1');
      const q = (await api('exec1', 'post', '/quotations', { dealId: d.id })).body.data;
      const res = await api('exec1', 'post', '/sales-orders', { quotationId: q.id });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('QUOTATION_NOT_ACCEPTED');
      expect((await api('exec1', 'post', '/sales-orders', {})).status).toBe(400);
    });

    it('saves the team path and later reporting changes do not rewrite it', async () => {
      const o = await freshOrder('exec1');
      expect(o.teamPath).toEqual([id.exec1, id.smgr, id.dir]);
      expect((await freshOrder('exec2')).teamPath).toEqual([id.exec2]);

      await t.ownerDb('users').where({ id: id.exec1 }).update({ reports_to: null });
      try {
        const again = (await api('cm', 'get', `/sales-orders/${o.id}`)).body.data;
        expect(again.teamPath).toEqual([id.exec1, id.smgr, id.dir]);
        expect((await freshOrder('exec1')).teamPath).toEqual([id.exec1]);
      } finally {
        await t.ownerDb('users').where({ id: id.exec1 }).update({ reports_to: id.smgr });
      }
    });
  });

  describe('draft edits', () => {
    it('changes the draft with a version check', async () => {
      const o = await freshOrder('exec1');
      const res = await api('exec1', 'patch', `/sales-orders/${o.id}`, {
        version: 1,
        customerReference: ' PO-778 ',
        expectedDeliveryDate: '2027-01-15',
        deliveryAddress: 'Plot 4, Korangi, Karachi',
        notes: 'Deliver after 10am',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({
        customerReference: 'PO-778',
        expectedDeliveryDate: '2027-01-15',
        deliveryAddress: 'Plot 4, Korangi, Karachi',
        notes: 'Deliver after 10am',
        version: 2,
      });
      const stale = await api('exec1', 'patch', `/sales-orders/${o.id}`, {
        version: 1,
        notes: 'Old',
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const cleared = await api('exec1', 'patch', `/sales-orders/${o.id}`, {
        version: 2,
        notes: null,
      });
      expect(cleared.body.data).toMatchObject({ notes: null, customerReference: 'PO-778' });
    });
  });

  describe('confirm and cancel', () => {
    it('confirms in the base currency with rate 1, then refuses edits', async () => {
      const o = await freshOrder('exec1');
      const res = await api('exec1', 'post', `/sales-orders/${o.id}/confirm`, { version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'confirmed',
        baseRate: '1.000000',
        baseNetTotal: o.totals.net,
        version: 2,
      });
      expect(res.body.data.confirmedAt).toBeTruthy();

      const edit = await api('exec1', 'patch', `/sales-orders/${o.id}`, {
        version: 2,
        notes: 'Late',
      });
      expect(edit.status).toBe(409);
      expect(edit.body.error.code).toBe('NOT_EDITABLE');
      const twice = await api('exec1', 'post', `/sales-orders/${o.id}/confirm`, { version: 2 });
      expect(twice.status).toBe(409);
    });

    it('needs a text exchange rate for another currency and rounds half-up exactly', async () => {
      const o = await freshOrder('exec1', { currency: 'USD' });
      expect(o.currency).toBe('USD');
      // Net: 2 x 150 + 99.99 + 3 x 1000 less 5% = 3249.99
      expect(o.totals.net).toBe('3249.99');
      const path = `/sales-orders/${o.id}/confirm`;
      const missing = await api('exec1', 'post', path, { version: 1 });
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('BASE_RATE_REQUIRED');
      expect((await api('exec1', 'post', path, { version: 1, baseRate: 280 })).status).toBe(400);
      expect((await api('exec1', 'post', path, { version: 1, baseRate: '0' })).status).toBe(400);

      // The owner does not set the rate for their own order; their manager confirms it.
      const own = await api('exec1', 'post', path, { version: 1, baseRate: '280.123456' });
      expect(own.status).toBe(403);
      const ok = await api('smgr', 'post', path, { version: 1, baseRate: '280.123456' });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      // 3249.99 x 280.123456 = 910398.42... = 910398.4307... -> 910398.43 (exact numeric)
      expect(ok.body.data).toMatchObject({
        status: 'confirmed',
        baseCurrency: 'PKR',
        baseRate: '280.123456',
        baseNetTotal: '910398.43',
      });

      const half = await freshOrder('exec1', { currency: 'USD' });
      const r = await api('smgr', 'post', `/sales-orders/${half.id}/confirm`, {
        version: 1,
        baseRate: '0.5',
      });
      // 3249.99 x 0.5 = 1624.995 -> 1625.00 (half-up)
      expect(r.body.data.baseNetTotal).toBe('1625.00');
    });

    it('cancels a draft or confirmed order with a reason, and nothing after that', async () => {
      const o = await freshOrder('exec1');
      const path = `/sales-orders/${o.id}/cancel`;
      expect((await api('exec1', 'post', path, { version: 1 })).status).toBe(400);
      expect((await api('exec1', 'post', path, { version: 1, reason: 'x' })).status).toBe(400);
      const res = await api('exec1', 'post', path, { version: 1, reason: 'Customer withdrew' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Customer withdrew',
        version: 2,
      });
      expect(res.body.data.cancelledAt).toBeTruthy();
      const again = await api('exec1', 'post', path, { version: 2, reason: 'Again' });
      expect(again.status).toBe(409);
      expect(
        (await api('exec1', 'post', `/sales-orders/${o.id}/confirm`, { version: 2 })).status,
      ).toBe(409);

      const c = await freshOrder('exec1');
      await api('exec1', 'post', `/sales-orders/${c.id}/confirm`, { version: 1 });
      const stale = await api('exec1', 'post', `/sales-orders/${c.id}/cancel`, {
        version: 1,
        reason: 'Wrong',
      });
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const done = await api('exec1', 'post', `/sales-orders/${c.id}/cancel`, {
        version: 2,
        reason: 'Stock not available',
      });
      expect(done.status).toBe(200);
      expect(done.body.data.status).toBe('cancelled');
    });
  });

  describe('list', () => {
    it('searches, filters and pages, newest first, without lines', async () => {
      const q = await acceptedQuote('exec2', { title: 'Zebra_Printers 100%' });
      const o = await order('exec2', q.id);
      const byTitle = await api('exec2', 'get', '/sales-orders?search=zebra_printers%20100%25');
      expect(byTitle.status).toBe(200);
      expect(byTitle.body.data.map((r) => r.id)).toEqual([o.id]);
      expect(byTitle.body.data[0]).not.toHaveProperty('lines');
      expect(byTitle.body.data[0].totals).not.toHaveProperty('cost');
      // Wildcards are literal: "1_0" would match "100" as a pattern.
      expect((await api('exec2', 'get', '/sales-orders?search=1_0')).body.data).toEqual([]);
      const byQuote = await api('exec2', 'get', `/sales-orders?search=${q.number}`);
      expect(byQuote.body.data.map((r) => r.id)).toEqual([o.id]);
      const byNumber = await api('cm', 'get', `/sales-orders?search=${o.number}`);
      expect(byNumber.body.data.map((r) => r.id)).toEqual([o.id]);

      const second = await freshOrder('exec2');
      const all = await api('exec2', 'get', '/sales-orders?pageSize=1');
      expect(all.body.data.map((r) => r.id)).toEqual([second.id]);
      expect(all.body.page).toMatchObject({ page: 1, pageSize: 1 });
      expect(all.body.page.total).toBeGreaterThanOrEqual(2);

      await api('exec2', 'post', `/sales-orders/${second.id}/confirm`, { version: 1 });
      const confirmed = await api('exec2', 'get', '/sales-orders?status=confirmed');
      expect(confirmed.body.data.map((r) => r.id)).toEqual([second.id]);
      const byDeal = await api('cm', 'get', `/sales-orders?dealId=${q.dealId}`);
      expect(byDeal.body.data.map((r) => r.id)).toEqual([o.id]);
      const byCustomer = await api('cm', 'get', `/sales-orders?customerId=${cust.exec2.id}`);
      const customerIds = byCustomer.body.data.map((r) => r.id);
      expect(customerIds).toEqual(expect.arrayContaining([o.id, second.id]));
      expect(byCustomer.body.data.every((r) => r.customerId === cust.exec2.id)).toBe(true);
      const byOwner = await api('cm', 'get', `/sales-orders?ownerId=${id.exec2}`);
      expect(byOwner.body.data.every((r) => r.ownerId === id.exec2)).toBe(true);
      expect((await api('cm', 'get', '/sales-orders?status=nope')).status).toBe(400);
    });
  });

  describe('data scope', () => {
    it('executives see their own, managers their team, others get 404', async () => {
      const mine = await freshOrder('exec1');
      const other = await freshOrder('exec2');

      expect((await api('exec1', 'get', `/sales-orders/${mine.id}`)).status).toBe(200);
      expect((await api('exec1', 'get', `/sales-orders/${other.id}`)).status).toBe(404);
      expect((await api('smgr', 'get', `/sales-orders/${mine.id}`)).status).toBe(200);
      expect((await api('smgr', 'get', `/sales-orders/${other.id}`)).status).toBe(404);
      expect((await api('dir', 'get', `/sales-orders/${mine.id}`)).status).toBe(200);
      const patch = await api('exec2', 'patch', `/sales-orders/${mine.id}`, {
        version: 1,
        notes: 'x',
      });
      expect(patch.status).toBe(404);
      const conf = await api('smgr', 'post', `/sales-orders/${other.id}/confirm`, { version: 1 });
      expect(conf.status).toBe(404);

      const list = await api('exec1', 'get', '/sales-orders?pageSize=100');
      expect(list.body.data.every((r) => r.ownerId === id.exec1)).toBe(true);
      const team = await api('smgr', 'get', '/sales-orders?pageSize=100');
      expect(team.body.data.some((r) => r.id === other.id)).toBe(false);
      expect(team.body.data.some((r) => r.id === mine.id)).toBe(true);

      // The manager may change the team's orders; the auditor sees all but changes nothing.
      const byMgr = await api('smgr', 'patch', `/sales-orders/${mine.id}`, {
        version: 1,
        notes: 'Checked by manager',
      });
      expect(byMgr.status).toBe(200);
      expect((await api('auditor', 'get', `/sales-orders/${other.id}`)).status).toBe(200);
      const seen = (await api('auditor', 'get', `/sales-orders/${other.id}`)).body.data;
      expect(seen.totals.cost).toBe('2400.00');
      expect(
        (await api('auditor', 'post', `/sales-orders/${other.id}/confirm`, { version: 1 })).status,
      ).toBe(403);

      // An order can only be made from a quotation the user can see and manage.
      const q = await acceptedQuote('exec2');
      expect((await api('exec1', 'post', '/sales-orders', { quotationId: q.id })).status).toBe(404);
      expect((await api('smgr', 'post', '/sales-orders', { quotationId: q.id })).status).toBe(404);
      expect((await api('auditor', 'post', '/sales-orders', { quotationId: q.id })).status).toBe(
        403,
      );
    });
  });

  describe('tenant isolation', () => {
    it('company B cannot read or use company A orders or quotations', async () => {
      const q = await acceptedQuote('exec1');
      const o = await order('exec1', q.id);
      expect((await api('b', 'get', `/sales-orders/${o.id}`)).status).toBe(404);
      expect(
        (await api('b', 'patch', `/sales-orders/${o.id}`, { version: 1, notes: 'x' })).status,
      ).toBe(404);
      expect((await api('b', 'post', `/sales-orders/${o.id}/confirm`, { version: 1 })).status).toBe(
        404,
      );
      expect(
        (await api('b', 'post', `/sales-orders/${o.id}/cancel`, { version: 1, reason: 'Nope' }))
          .status,
      ).toBe(404);
      expect((await api('b', 'get', '/sales-orders?pageSize=100')).body.data).toEqual([]);
      const q2 = await acceptedQuote('exec1');
      expect((await api('b', 'post', '/sales-orders', { quotationId: q2.id })).status).toBe(404);
      const row = await t.ownerDb('sales_orders').where({ id: o.id }).first();
      expect(row).toMatchObject({ status: 'draft', version: 1, tenant_id: company.a });
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const o = await freshOrder('exec1');
      const q = await acceptedQuote('exec1');
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const code = (res) => res.body.error?.code;
        expect(code(await api('exec1', 'post', '/sales-orders', { quotationId: q.id }))).toBe(
          'SUBSCRIPTION_SUSPENDED',
        );
        const patch = await api('exec1', 'patch', `/sales-orders/${o.id}`, {
          version: 1,
          notes: 'x',
        });
        expect(patch.status).toBe(403);
        expect(code(patch)).toBe('SUBSCRIPTION_SUSPENDED');
        expect(
          code(await api('exec1', 'post', `/sales-orders/${o.id}/confirm`, { version: 1 })),
        ).toBe('SUBSCRIPTION_SUSPENDED');
        expect(
          code(
            await api('exec1', 'post', `/sales-orders/${o.id}/cancel`, {
              version: 1,
              reason: 'Stop',
            }),
          ),
        ).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('exec1', 'get', `/sales-orders/${o.id}`)).status).toBe(200);
        expect((await api('exec1', 'get', '/sales-orders')).status).toBe(200);
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });
  });

  describe('audit', () => {
    it('records every change of an order', async () => {
      const o = await freshOrder('exec1');
      await api('exec1', 'patch', `/sales-orders/${o.id}`, { version: 1, notes: 'Hi' });
      await api('exec1', 'post', `/sales-orders/${o.id}/confirm`, { version: 2 });
      await api('exec1', 'post', `/sales-orders/${o.id}/cancel`, {
        version: 3,
        reason: 'Customer changed mind',
      });
      const rows = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a, entity_type: 'sales_order', entity_id: o.id })
        .orderBy('created_at');
      expect(rows.map((r) => r.action)).toEqual([
        'sales_order.created',
        'sales_order.updated',
        'sales_order.confirmed',
        'sales_order.cancelled',
      ]);
      expect(rows.every((r) => r.actor_user_id === id.exec1)).toBe(true);
      expect(rows[2].new_values).toMatchObject({ number: o.number, baseRate: '1.000000' });
    });
  });
});
