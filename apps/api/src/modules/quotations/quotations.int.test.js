// Quotations (goal 15) over HTTP against real Postgres: numbering, multi-brand sections and exact totals,
// cost field permission, locking and editability, package feature, approval rules, the full status flow
// with optional sections, revisions, expiry, Won needing an accepted quotation, data scope, tenant
// isolation, suspension, audit and the company quotation settings.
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
const todayKarachi = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const plusDays = (ymd, days) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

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

describe.skipIf(!hasAdminUrl)('quotations (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  const prod = {};
  const brand = {};
  let codeA;
  let wonStage;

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
  const cust = {};
  async function customer(who) {
    n += 1;
    const res = await api(who, 'post', '/customers', {
      name: `Quote Customer ${n} Karachi`,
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

  async function quote(who, dealId, extra = {}) {
    const res = await api(who, 'post', '/quotations', { dealId, ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  }

  /** A new quotation on a new deal of `owner`, made by `who`. */
  const freshQuote = async (who, owner = who) => quote(who, (await deal(owner)).id);

  const save = (who, q, body = {}) =>
    api(who, 'put', `/quotations/${q.id}/versions/${q.latestVersion}`, {
      lockVersion: q.current.lockVersion,
      currency: q.current.currency,
      exchangeRates: {},
      validUntil: q.current.validUntil,
      sections: [S('Items', 'included', [L()])],
      ...body,
    });

  async function saved(who, q, body) {
    const res = await save(who, q, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
  }

  const act = async (who, q, action, body, status = 200) => {
    const res = await api(who, 'post', `/quotations/${q.id}/${action}`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body.data;
  };

  async function setSettings(patch) {
    const cur = (await api('a', 'get', '/quotation-settings')).body.data;
    const res = await api('a', 'put', '/quotation-settings', {
      validityDays: cur.validityDays,
      discountApprovalPercent: cur.discountApprovalPercent,
      minMarginPercent: cur.minMarginPercent,
      lowMarginAction: cur.lowMarginAction,
      version: cur.version,
      ...patch,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
  }
  const resetSettings = () =>
    setSettings({
      validityDays: 15,
      discountApprovalPercent: '10',
      minMarginPercent: null,
      lowMarginAction: 'approval',
    });

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'quotes-int-access-secret-123',
      JWT_REFRESH_SECRET: 'quotes-int-refresh-secret-321',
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
    // Company A has a package with several brands per quotation; B stays on the free package.
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.a })
      .update({ custom_limits: { maxUsers: 10 }, custom_features: { multiBrandQuotations: true } });
    await member('cm', 'cm@alpha.test', 'company_manager');
    await member('smgr', 'smgr@alpha.test', 'sales_manager');
    await member('exec1', 'exec1@alpha.test', 'sales_executive', { reports_to: id.smgr });
    await member('exec2', 'exec2@alpha.test', 'sales_executive');
    await member('auditor', 'auditor@alpha.test', 'auditor');
    for (const who of ['exec1', 'exec2', 'smgr', 'cm', 'a', 'b']) cust[who] = await customer(who);
    wonStage = await t
      .ownerDb('pipeline_stages')
      .where({ tenant_id: company.a, kind: 'won' })
      .first();

    for (const [key, tenant, name] of [
      ['hp', 'a', 'HP'],
      ['dell', 'a', 'Dell'],
      ['bBrand', 'b', 'Lenovo'],
    ]) {
      const [row] = await t
        .ownerDb('brands')
        .insert({ tenant_id: company[tenant], name })
        .returning('id');
      brand[key] = row.id;
    }
    for (const [key, tenant, extra] of [
      [
        'laptop',
        'a',
        { brand_id: brand.hp, sale_price: '1000', cost_price: '800', currency: 'PKR' },
      ],
      [
        'server',
        'a',
        { brand_id: brand.dell, sale_price: '60', cost_price: '50', currency: 'USD' },
      ],
      [
        'bLaptop',
        'b',
        { brand_id: brand.bBrand, sale_price: '10', cost_price: '5', currency: 'PKR' },
      ],
    ]) {
      const [row] = await t
        .ownerDb('products')
        .insert({ tenant_id: company[tenant], name: `Product ${key}`, ...extra })
        .returning('id');
      prod[key] = row.id;
    }
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('create', () => {
    it('numbers quotations in sequence and starts a draft V1 from the deal', async () => {
      const d = await deal('exec1', 'Laptops for HQ');
      const q1 = await quote('smgr', d.id);
      const q2 = await quote('exec1', d.id, { currency: 'USD' });
      expect(q1.number).toMatch(/^QT-\d{4}-\d{4}$/);
      const seq = (q) => Number(q.number.split('-')[2]);
      expect(seq(q2)).toBe(seq(q1) + 1);
      expect(q1).toMatchObject({
        dealId: d.id,
        dealTitle: 'Laptops for HQ',
        customerId: cust.exec1.id,
        ownerId: id.exec1,
        ownerName: 'exec1',
        latestVersion: 1,
        status: 'draft',
        currency: 'PKR',
        grandTotal: '0.00',
        validUntil: plusDays(todayKarachi(), 15),
        versions: [{ versionNo: 1, status: 'draft', grandTotal: '0.00' }],
      });
      expect(q1.current).toMatchObject({
        versionNo: 1,
        status: 'draft',
        lockVersion: 1,
        sections: [{ title: 'Items', mode: 'included', lines: [] }],
      });
      expect(q1.current.terms).toMatch(/valid/i);
      expect(q2.currency).toBe('USD');
      const row = await t.ownerDb('quotations').where({ id: q1.id }).first();
      expect(row.created_by).toBe(id.smgr);
    });

    it('needs a visible, open deal', async () => {
      const d = await deal('exec1');
      const other = await api('exec2', 'post', '/quotations', { dealId: d.id });
      expect(other.status).toBe(404);
      const unknown = await api('exec1', 'post', '/quotations', {
        dealId: '00000000-0000-4000-8000-000000000000',
      });
      expect(unknown.status).toBe(404);
      await t
        .ownerDb('deals')
        .where({ id: d.id })
        .update({ status: 'lost', lost_reason: 'Budget cut', closed_at: new Date() });
      const closed = await api('exec1', 'post', '/quotations', { dealId: d.id });
      expect(closed.status).toBe(409);
      expect(closed.body.error.code).toBe('DEAL_CLOSED');
      expect((await api('auditor', 'post', '/quotations', { dealId: d.id })).status).toBe(403);
    });
  });

  describe('saving and totals', () => {
    it('keeps optional sections out of the grand total and sums the included ones', async () => {
      const q = await freshQuote('smgr');
      const opt = await saved('smgr', q, {
        sections: [
          S('HP Solution', 'optional', [L({ quantity: '3' })], { brandId: brand.hp }),
          S('Dell Solution', 'optional', [L({ quantity: '4' })], { brandId: brand.dell }),
        ],
        // Totals from the browser are ignored.
        totals: { grandTotal: '999.00' },
      });
      expect(opt.grandTotal).toBe('0.00');
      expect(opt.current.totals).toMatchObject({ subtotal: '0.00', grandTotal: '0.00' });
      expect(
        opt.current.sections.map((s) => [s.title, s.brandName, s.mode, s.totals.total]),
      ).toEqual([
        ['HP Solution', 'HP', 'optional', '300.00'],
        ['Dell Solution', 'Dell', 'optional', '400.00'],
      ]);
      expect(opt.current.lockVersion).toBe(2);

      const mixed = await saved('smgr', opt, {
        sections: [
          S('Base', 'included', [L({ quantity: '2', unitPrice: '1000.00' })]),
          S('HP Solution', 'included', [L({ quantity: '3' })], { brandId: brand.hp }),
          S('Dell Solution', 'optional', [L({ quantity: '4' })], { brandId: brand.dell }),
        ],
      });
      expect(mixed.current.totals).toMatchObject({ subtotal: '2300.00', grandTotal: '2300.00' });
      const selected = await save('smgr', mixed, {
        sections: [S('HP Solution', 'selected', [L()])],
      });
      expect(selected.status).toBe(400);
      const stored = await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q.id, version_no: 1 })
        .first();
      expect(stored.grand_total).toBe('2300.00');
      expect(await t.ownerDb('quotation_sections').where({ version_id: stored.id })).toHaveLength(
        3,
      );
    });

    it('converts foreign lines with the saved rate and rounds half up at each step', async () => {
      const q = await freshQuote('smgr');
      const r = await saved('smgr', q, {
        exchangeRates: { USD: '280.50' },
        sections: [
          S('Items', 'included', [
            L({ quantity: '2', unitPrice: '10.00', currency: 'USD' }),
            L({ quantity: '0.333', unitPrice: '10.00', discountPercent: '12.5', taxRate: '17' }),
          ]),
        ],
      });
      const [usd, odd] = r.current.sections[0].lines;
      expect(usd.amounts).toEqual({
        gross: '5610.00',
        discount: '0.00',
        net: '5610.00',
        tax: '0.00',
        total: '5610.00',
      });
      expect(odd).toMatchObject({ quantity: '0.333', discountPercent: '12.50', taxRate: '17.00' });
      expect(odd.amounts).toEqual({
        gross: '3.33',
        discount: '0.42',
        net: '2.91',
        tax: '0.49',
        total: '3.40',
      });
      expect(r.current.totals).toMatchObject({
        subtotal: '5613.33',
        discount: '0.42',
        tax: '0.49',
        grandTotal: '5613.40',
      });
      expect(r.current.exchangeRates).toEqual({ USD: '280.50' });

      const missing = await save('smgr', r, {
        sections: [S('Items', 'included', [L({ currency: 'EUR' })])],
      });
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('EXCHANGE_RATE_MISSING');
    });

    it('hides cost from people without the cost permission and fills it from the product', async () => {
      const q = await freshQuote('exec1');
      const withCost = await save('exec1', q, {
        sections: [S('Items', 'included', [L({ costPrice: '1.00' })])],
      });
      expect(withCost.status).toBe(403);

      const r = await saved('exec1', q, {
        sections: [
          S('Items', 'included', [
            L({ productId: prod.laptop, unitPrice: '1000.00', costPrice: null }),
            // The USD product cost cannot be converted without a USD rate.
            L({ productId: prod.server }),
          ]),
        ],
      });
      const line = r.current.sections[0].lines[0];
      expect(line).not.toHaveProperty('costPrice');
      expect(r.current.totals).not.toHaveProperty('cost');
      expect(r.current.totals).not.toHaveProperty('margin');
      expect(r.current.sections[0].totals).not.toHaveProperty('cost');
      const lines = await t
        .ownerDb('quotation_lines')
        .where({ id: line.id })
        .first('cost_price', 'cost_amount');
      expect(lines).toEqual({ cost_price: '800.00', cost_amount: '800.00' });

      const asManager = (await api('smgr', 'get', `/quotations/${q.id}`)).body.data;
      expect(asManager.current.sections[0].lines.map((l) => l.costPrice)).toEqual(['800.00', null]);
      expect(asManager.current.totals).toMatchObject({ cost: '800.00', margin: '20.00' });

      // With the permission, the cost sent is kept.
      const own = await saved('smgr', asManager, {
        sections: [S('Items', 'included', [L({ productId: prod.laptop, costPrice: '50.00' })])],
      });
      expect(own.current.sections[0].lines[0].costPrice).toBe('50.00');
      expect(own.current.totals.margin).toBe('50.00');

      // The executive's next save keeps that cost while the product stays the same, and converts a
      // USD product cost with the saved rate.
      const ex = (await api('exec1', 'get', `/quotations/${q.id}`)).body.data;
      await saved('exec1', ex, {
        exchangeRates: { USD: '280.50' },
        sections: [
          S('Items', 'included', [L({ productId: prod.laptop }), L({ productId: prod.server })]),
        ],
      });
      const costs = (await api('smgr', 'get', `/quotations/${q.id}`)).body.data;
      expect(costs.current.sections[0].lines.map((l) => l.costPrice)).toEqual([
        '50.00',
        '14025.00',
      ]);
      const swapped = await saved('exec1', costs, {
        exchangeRates: { USD: '280.50' },
        sections: [
          S('Items', 'included', [L({ productId: prod.server }), L({ productId: prod.laptop })]),
        ],
      });
      const after = (await api('smgr', 'get', `/quotations/${swapped.id}`)).body.data;
      expect(after.current.sections[0].lines.map((l) => l.costPrice)).toEqual([
        '14025.00',
        '800.00',
      ]);
    });

    it('checks the valid-until date, huge amounts and the database guard', async () => {
      const q = await freshQuote('exec1');
      const day = todayKarachi();
      for (const [validUntil, code] of [
        [null, 'VALIDATION_FAILED'],
        [plusDays(day, -1), 'INVALID_VALID_UNTIL'],
        [plusDays(day, 366), 'INVALID_VALID_UNTIL'],
      ]) {
        const res = await save('exec1', q, { validUntil });
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        if (code !== 'VALIDATION_FAILED') expect(res.body.error.code).toBe(code);
      }
      const huge = await save('exec1', q, {
        sections: [
          S('Items', 'included', [L({ quantity: '999999999999', unitPrice: '9999999999999999' })]),
        ],
      });
      expect(huge.status).toBe(400);
      expect(huge.body.error.code).toBe('AMOUNT_TOO_LARGE');
      const ok = await saved('exec1', q, { validUntil: plusDays(day, 365) });
      expect(ok.validUntil).toBe(plusDays(day, 365));

      // A draft whose date passed cannot be submitted.
      await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q.id })
        .update({ valid_until: plusDays(day, -1) });
      const late = await api('exec1', 'post', `/quotations/${q.id}/submit`);
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('QUOTATION_EXPIRED');
      await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q.id })
        .update({ valid_until: day });
      await act('exec1', q, 'submit');

      // Even the table owner cannot change the content of a version that is not a draft.
      const v = await t.ownerDb('quotation_versions').where({ quotation_id: q.id }).first();
      const section = await t.ownerDb('quotation_sections').where({ version_id: v.id }).first();
      await expect(
        t.ownerDb('quotation_lines').where({ section_id: section.id }).del(),
      ).rejects.toThrow(/not a draft/);
      await expect(
        t.ownerDb('quotation_sections').where({ id: section.id }).update({ title: 'X' }),
      ).rejects.toThrow(/not a draft/);
    });

    it('refuses changes when the deal is closed', async () => {
      const d = await deal('exec1');
      const q = await quote('exec1', d.id);
      const q2 = await quote('exec1', d.id);
      await saved('exec1', q2);
      await act('exec1', q2, 'submit');
      await t
        .ownerDb('deals')
        .where({ id: d.id })
        .update({ status: 'lost', lost_reason: 'Budget cut', closed_at: new Date() });
      for (const res of [
        await save('exec1', q),
        await api('exec1', 'post', `/quotations/${q.id}/submit`),
        await api('exec1', 'post', `/quotations/${q2.id}/send`),
      ]) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('DEAL_CLOSED');
      }
      await t
        .ownerDb('deals')
        .where({ id: d.id })
        .update({ status: 'open', lost_reason: null, closed_at: null });
      await act('exec1', q2, 'send');
      await t
        .ownerDb('deals')
        .where({ id: d.id })
        .update({ status: 'lost', lost_reason: 'Budget cut', closed_at: new Date() });
      const accept = await api('exec1', 'post', `/quotations/${q2.id}/accept`, {});
      expect(accept.body.error.code).toBe('DEAL_CLOSED');
    });

    it('refuses stale saves, unknown versions and bad input', async () => {
      const q = await freshQuote('exec1');
      await saved('exec1', q);
      const stale = await save('exec1', q);
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const later = await api('exec1', 'put', `/quotations/${q.id}/versions/2`, {
        lockVersion: 2,
        currency: 'PKR',
        validUntil: todayKarachi(),
        sections: [S('Items', 'included', [])],
      });
      expect(later.status).toBe(404);
      const noSections = await save(
        'exec1',
        { ...q, current: { ...q.current, lockVersion: 2 } },
        {
          sections: [],
        },
      );
      expect(noSections.status).toBe(400);
      const floatQty = await save(
        'exec1',
        { ...q, current: { ...q.current, lockVersion: 2 } },
        {
          sections: [S('Items', 'included', [L({ quantity: 2 })])],
        },
      );
      expect(floatQty.status).toBe(400);
    });

    it('allows only one included section without the multi-brand package feature', async () => {
      const d = await deal('b');
      const q = await quote('b', d.id);
      const two = await save('b', q, {
        sections: [S('A', 'included', [L()]), S('B', 'included', [L()])],
      });
      expect(two.status).toBe(400);
      expect(two.body.error.code).toBe('MULTI_BRAND_NOT_IN_PACKAGE');
      const optional = await save('b', q, { sections: [S('A', 'optional', [L()])] });
      expect(optional.body.error.code).toBe('MULTI_BRAND_NOT_IN_PACKAGE');
      const one = await save('b', q, {
        sections: [S('A', 'included', [L({ productId: prod.bLaptop })], { brandId: brand.bBrand })],
      });
      expect(one.status).toBe(200);
    });
  });

  describe('approval', () => {
    it('needs approval above the discount limit; approver rules apply', async () => {
      const q = await freshQuote('exec1');
      await saved('exec1', q, {
        sections: [S('Items', 'included', [L({ discountPercent: '15' })])],
      });
      const sub = await act('exec1', q, 'submit');
      expect(sub.status).toBe('pending_approval');
      expect(sub.current.approval.needed).toBe(true);
      expect(sub.current.approval.reasons[0]).toMatch(/Discount above the 10% limit/);

      const notEditable = await save('exec1', sub);
      expect(notEditable.status).toBe(409);
      expect(notEditable.body.error.code).toBe('NOT_EDITABLE');
      await act('exec1', q, 'approve', {}, 403);
      await act('exec2', q, 'submit', {}, 404);

      const ok = await act('smgr', q, 'approve', { note: 'Fine for this customer' });
      expect(ok.status).toBe('approved');
      expect(ok.current.approval).toMatchObject({
        decidedBy: id.smgr,
        decidedByName: 'smgr',
        note: 'Fine for this customer',
      });
      await act('smgr', q, 'approve', {}, 409);
    });

    it('lets an approver return a quotation to draft, never approve their own, only in scope', async () => {
      const mine = await freshQuote('smgr');
      await saved('smgr', mine, {
        sections: [S('Items', 'included', [L({ discountPercent: '50' })])],
      });
      await act('smgr', mine, 'submit');
      const own = await api('smgr', 'post', `/quotations/${mine.id}/approve`, {});
      expect(own.status).toBe(403);
      // Made by the manager on the executive's deal: still the manager's own work.
      const forExec = await freshQuote('smgr', 'exec1');
      await saved('smgr', forExec, {
        sections: [S('Items', 'included', [L({ discountPercent: '50' })])],
      });
      await act('smgr', forExec, 'submit');
      await act('smgr', forExec, 'approve', {}, 403);
      expect((await act('cm', mine, 'approve', {})).status).toBe('approved');

      const other = await freshQuote('exec2');
      await saved('exec2', other, {
        sections: [S('Items', 'included', [L({ discountPercent: '50' })])],
      });
      await act('exec2', other, 'submit');
      await act('smgr', other, 'approve', {}, 404);

      await act('cm', other, 'return', { reason: 'x' }, 400);
      const back = await act('cm', other, 'return', { reason: 'Discount is too high' });
      expect(back.status).toBe('draft');
      expect(back.current.approval.note).toBe('Discount is too high');
      expect((await save('exec2', back)).status).toBe(200);
    });

    it('refuses approval by a manager who edited and submitted the draft', async () => {
      const q = await freshQuote('exec1');
      await saved('smgr', q, {
        sections: [S('Items', 'included', [L({ discountPercent: '50' })])],
      });
      await act('smgr', q, 'submit');
      const own = await api('smgr', 'post', `/quotations/${q.id}/approve`, {});
      expect(own.status).toBe(403);
      expect(
        (await api('smgr', 'post', `/quotations/${q.id}/return`, { reason: 'No way' })).status,
      ).toBe(403);
      const v = await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q.id })
        .first('submitted_by', 'last_saved_by');
      expect(v).toEqual({ submitted_by: id.smgr, last_saved_by: id.smgr });
      expect((await act('cm', q, 'approve', {})).status).toBe('approved');
    });

    it('checks the minimum margin: approval, hidden numbers, or blocked', async () => {
      await setSettings({ minMarginPercent: '20', lowMarginAction: 'approval' });
      try {
        const q = await freshQuote('exec1');
        await saved('exec1', q, {
          sections: [S('Items', 'included', [L({ productId: prod.laptop, unitPrice: '900.00' })])],
        });
        const sub = await act('exec1', q, 'submit');
        expect(sub.status).toBe('pending_approval');
        expect(sub.current.approval.reasons).toEqual(['Margin is below the company minimum.']);
        const seen = (await api('smgr', 'get', `/quotations/${q.id}`)).body.data;
        expect(seen.current.approval.reasons[0]).toMatch(/11\.11%/);

        const noCost = await freshQuote('exec1');
        await saved('exec1', noCost, {
          sections: [S('Items', 'included', [L({ productId: prod.laptop }), L()])],
        });
        const sub2 = await act('exec1', noCost, 'submit');
        expect(sub2.status).toBe('pending_approval');
        expect(sub2.current.approval.reasons).toContain(
          'Some lines have no cost price, so the margin cannot be checked.',
        );

        await setSettings({ lowMarginAction: 'block' });
        const q2 = await freshQuote('exec1');
        await saved('exec1', q2, {
          sections: [S('Items', 'included', [L({ productId: prod.laptop, unitPrice: '900.00' })])],
        });
        const blocked = await api('exec1', 'post', `/quotations/${q2.id}/submit`);
        expect(blocked.status).toBe(409);
        expect(blocked.body.error.code).toBe('MARGIN_TOO_LOW');
        expect(blocked.body.error.message).not.toMatch(/\d/);
      } finally {
        await resetSettings();
      }
    });

    it('refuses to submit an empty draft', async () => {
      const q = await freshQuote('exec1');
      const res = await api('exec1', 'post', `/quotations/${q.id}/submit`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('EMPTY_QUOTATION');
    });
  });

  describe('status flow', () => {
    it('submits, sends and accepts with optional choices; then it is final and the deal can be won', async () => {
      const d = await deal('exec1');
      const q = await quote('exec1', d.id);
      const s = await saved('exec1', q, {
        sections: [
          S('Base', 'included', [L({ unitPrice: '1000.00' })]),
          S('HP', 'optional', [L({ quantity: '3' })], { brandId: brand.hp }),
          S('Dell', 'optional', [L({ quantity: '4' })], { brandId: brand.dell }),
        ],
      });
      const [base, hp, dell] = s.current.sections;
      await act('exec1', q, 'send', {}, 409);
      await act('exec1', q, 'accept', {}, 409);
      expect((await act('exec1', q, 'submit')).status).toBe('approved');
      expect((await act('exec1', q, 'send')).status).toBe('sent');

      const win = (version) =>
        api('exec1', 'post', `/deals/${d.id}/stage`, { version, stageId: wonStage.id });
      const early = await win(d.version);
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('FINAL_QUOTATION_REQUIRED');

      await act('exec1', q, 'accept', { selectedSectionIds: [base.id] }, 400);
      const acc = await act('exec1', q, 'accept', { selectedSectionIds: [hp.id] });
      expect(acc.status).toBe('accepted');
      expect(acc.grandTotal).toBe('1300.00');
      expect(acc.current.sections.map((x) => [x.id, x.mode])).toEqual([
        [base.id, 'included'],
        [hp.id, 'selected'],
        [dell.id, 'declined'],
      ]);
      expect(acc.current.decidedAt).toBeTruthy();

      expect((await save('exec1', acc)).body.error.code).toBe('NOT_EDITABLE');
      await act('exec1', q, 'revise', {}, 409);
      await act('exec1', q, 'accept', {}, 409);
      await act('exec1', q, 'reject', { reason: 'Too late' }, 409);

      const won = await win(d.version);
      expect(won.status, JSON.stringify(won.body)).toBe(200);
      expect(won.body.data.status).toBe('won');

      const actions = (
        await t
          .ownerDb('audit_log')
          .where({ tenant_id: company.a, entity_type: 'quotation', entity_id: q.id })
          .orderBy('created_at')
      ).map((r) => r.action);
      expect(actions).toEqual([
        'quotation.created',
        'quotation.saved',
        'quotation.submitted',
        'quotation.sent',
        'quotation.accepted',
      ]);
    });

    it('records a rejection and revises into a new draft, keeping old versions readable', async () => {
      const q = await freshQuote('exec1');
      await saved('exec1', q, {
        notes: 'First offer',
        sections: [
          S('Base', 'included', [L({ unitPrice: '1000.00' })]),
          S('HP', 'optional', [L({ quantity: '3' })], { brandId: brand.hp }),
        ],
      });
      await act('exec1', q, 'submit');
      await act('exec1', q, 'send');
      await act('exec1', q, 'reject', {}, 400);
      const rej = await act('exec1', q, 'reject', { reason: 'Price too high' });
      expect(rej.status).toBe('rejected');
      expect(rej.current.decisionReason).toBe('Price too high');

      const v2 = await act('exec1', q, 'revise');
      expect(v2.latestVersion).toBe(2);
      expect(v2.status).toBe('draft');
      expect(v2.versions.map((v) => [v.versionNo, v.status])).toEqual([
        [1, 'revised'],
        [2, 'draft'],
      ]);
      expect(v2.current).toMatchObject({ versionNo: 2, notes: 'First offer', lockVersion: 1 });
      expect(v2.current.validUntil).toBe(plusDays(todayKarachi(), 15));
      expect(v2.current.sections.map((s) => s.mode)).toEqual(['included', 'optional']);
      expect(v2.grandTotal).toBe('1000.00');
      expect(v2.current.sections[1].lines[0].amounts.total).toBe('300.00');

      const old = await api('exec1', 'get', `/quotations/${q.id}/versions/1`);
      expect(old.status).toBe(200);
      expect(old.body.data).toMatchObject({
        versionNo: 1,
        status: 'revised',
        notes: 'First offer',
      });
      expect(old.body.data.totals.grandTotal).toBe('1000.00');
      const editOld = await api('exec1', 'put', `/quotations/${q.id}/versions/1`, {
        lockVersion: 5,
        currency: 'PKR',
        validUntil: todayKarachi(),
        sections: [S('Items', 'included', [L()])],
      });
      expect(editOld.body.error.code).toBe('NOT_EDITABLE');
      expect((await save('exec1', v2)).status).toBe(200);
      await act('exec1', q, 'revise', {}, 409);
      expect((await api('exec1', 'get', `/quotations/${q.id}/versions/9`)).status).toBe(404);
    });

    it('shows approved or sent quotations past their date as expired; they cannot be sent or accepted', async () => {
      const q = await freshQuote('exec1');
      await saved('exec1', q);
      await act('exec1', q, 'submit');
      const past = plusDays(todayKarachi(), -1);
      await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q.id })
        .update({ valid_until: past });
      const shown = (await api('exec1', 'get', `/quotations/${q.id}`)).body.data;
      expect(shown.status).toBe('expired');
      expect(shown.current.status).toBe('expired');
      const list = await api('exec1', 'get', '/quotations?status=expired&pageSize=100');
      expect(list.body.data.map((x) => x.id)).toContain(q.id);
      const approvedList = await api('exec1', 'get', '/quotations?status=approved&pageSize=100');
      expect(approvedList.body.data.map((x) => x.id)).not.toContain(q.id);
      const send = await api('exec1', 'post', `/quotations/${q.id}/send`);
      expect(send.body.error.code).toBe('QUOTATION_EXPIRED');

      const q2 = await freshQuote('exec1');
      await saved('exec1', q2);
      await act('exec1', q2, 'submit');
      await act('exec1', q2, 'send');
      await t
        .ownerDb('quotation_versions')
        .where({ quotation_id: q2.id })
        .update({ valid_until: past });
      const accept = await api('exec1', 'post', `/quotations/${q2.id}/accept`, {});
      expect(accept.status).toBe(409);
      expect(accept.body.error.code).toBe('QUOTATION_EXPIRED');
      expect((await act('exec1', q2, 'revise')).status).toBe('draft');
    });
  });

  describe('list and scope', () => {
    it('shows executives their own quotations and managers their team', async () => {
      const mine = await freshQuote('exec1');
      const other = await freshQuote('exec2');
      const ids = async (who, qs = '') =>
        (await api(who, 'get', `/quotations?pageSize=100${qs}`)).body.data.map((x) => x.id);
      expect(await ids('exec1')).toContain(mine.id);
      expect(await ids('exec1')).not.toContain(other.id);
      expect(await ids('smgr')).toContain(mine.id);
      expect(await ids('smgr')).not.toContain(other.id);
      expect(await ids('cm')).toEqual(expect.arrayContaining([mine.id, other.id]));
      expect((await api('exec2', 'get', `/quotations/${mine.id}`)).status).toBe(404);
      expect((await api('smgr', 'get', `/quotations/${other.id}`)).status).toBe(404);
      expect((await save('exec2', mine)).status).toBe(404);
      // The auditor sees everything but cannot change anything, and never sees cost.
      const seen = await api('auditor', 'get', `/quotations/${mine.id}`);
      expect(seen.status).toBe(200);
      expect((await save('auditor', mine)).status).toBe(403);
      // The manager may change the team's quotations.
      expect((await save('smgr', mine)).status).toBe(200);
    });

    it('searches number, deal title and customer name literally, filters and pages', async () => {
      const d = await deal('exec2', 'Firewall_upgrade 100%');
      const q1 = await quote('exec2', d.id);
      const q2 = await quote('exec2', d.id);
      const list = (qs) => api('exec2', 'get', `/quotations?${qs}`);
      const byTitle = await list(`search=${encodeURIComponent('Firewall_upgrade 100%')}`);
      expect(byTitle.body.data.map((x) => x.id)).toEqual([q2.id, q1.id]);
      expect((await list(`search=${encodeURIComponent('Firewall%upgrade')}`)).body.data).toEqual(
        [],
      );
      const byNumber = await list(`search=${q1.number}`);
      expect(byNumber.body.data.map((x) => x.id)).toEqual([q1.id]);
      const byCustomer = await list(`search=${encodeURIComponent(cust.exec2.name)}`);
      expect(byCustomer.body.data.map((x) => x.id)).toEqual(expect.arrayContaining([q1.id, q2.id]));
      const paged = await list(`dealId=${d.id}&pageSize=1&page=2`);
      expect(paged.body.page).toEqual({ page: 2, pageSize: 1, total: 2 });
      expect(paged.body.data.map((x) => x.id)).toEqual([q1.id]);
      expect(paged.body.data[0]).toMatchObject({
        number: q1.number,
        dealTitle: 'Firewall_upgrade 100%',
        customerName: cust.exec2.name,
        status: 'draft',
      });
      expect(paged.body.data[0]).not.toHaveProperty('current');
      const drafts = await list(`status=draft&customerId=${cust.exec2.id}&pageSize=100`);
      expect(drafts.body.data.map((x) => x.id)).toEqual(expect.arrayContaining([q1.id, q2.id]));
      expect((await list('status=accepted&pageSize=100')).body.data).toEqual([]);
    });
  });

  describe('print', () => {
    it('gives the print page company, template and the quotation without any cost', async () => {
      await setSettings({ minMarginPercent: '30' });
      try {
        const q = await freshQuote('exec1');
        await saved('exec1', q, {
          sections: [
            S('Items', 'included', [L({ productId: prod.laptop, discountPercent: '20' })]),
          ],
        });
        await act('exec1', q, 'submit');
        const pending = await api('exec1', 'get', `/quotations/${q.id}/print`);
        expect(pending.status).toBe(409);
        expect(pending.body.error.code).toBe('NOT_PRINTABLE');
        await act('smgr', q, 'approve', {});
        for (const who of ['exec1', 'smgr']) {
          const res = await api(who, 'get', `/quotations/${q.id}/print`);
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          const { company, template, quotation } = res.body.data;
          expect(company).toMatchObject({ legalName: 'Alpha Traders Pvt Ltd', currency: 'PKR' });
          expect(template).toHaveProperty('terms');
          expect(quotation).toMatchObject({ id: q.id, number: q.number });
          expect(quotation.current.sections[0].lines).toHaveLength(1);
          const text = JSON.stringify(res.body);
          for (const key of ['costPrice', '"cost"', 'margin', 'lowestMargin', 'Margin']) {
            expect(text).not.toContain(key);
          }
          expect(quotation.current.approval.reasons).toEqual([
            expect.stringMatching(/^Discount above/),
          ]);
          expect(quotation.current.status).toBe('approved');
        }
        const v1 = await api('exec1', 'get', `/quotations/${q.id}/print?v=1`);
        expect(v1.body.data.quotation.current.versionNo).toBe(1);
        expect((await api('exec1', 'get', `/quotations/${q.id}/print?v=7`)).status).toBe(404);
        const other = await freshQuote('exec2');
        expect((await api('exec1', 'get', `/quotations/${other.id}/print`)).status).toBe(404);
        expect((await api('b', 'get', `/quotations/${q.id}/print`)).status).toBe(404);
      } finally {
        await resetSettings();
      }
    });
  });

  describe('tenant isolation', () => {
    it('company B cannot read or change company A quotations or use A deals, products or brands', async () => {
      const q = await freshQuote('exec1');
      expect((await api('b', 'get', `/quotations/${q.id}`)).status).toBe(404);
      expect((await api('b', 'get', `/quotations/${q.id}/versions/1`)).status).toBe(404);
      expect((await save('b', q)).status).toBe(404);
      for (const action of ['submit', 'approve', 'send', 'accept', 'revise']) {
        expect((await api('b', 'post', `/quotations/${q.id}/${action}`, {})).status).toBe(404);
      }
      expect(
        (await api('b', 'post', `/quotations/${q.id}/reject`, { reason: 'Nope' })).status,
      ).toBe(404);
      const listed = await api('b', 'get', '/quotations?pageSize=100');
      expect(listed.body.data.map((x) => x.id)).not.toContain(q.id);
      expect((await api('b', 'post', '/quotations', { dealId: q.dealId })).status).toBe(404);

      const mine = await freshQuote('b');
      const withProduct = await save('b', mine, {
        sections: [S('A', 'included', [L({ productId: prod.laptop })])],
      });
      expect(withProduct.status).toBe(404);
      const withBrand = await save('b', mine, {
        sections: [S('A', 'included', [L()], { brandId: brand.hp })],
      });
      expect(withBrand.status).toBe(404);
      // Company A cannot see B's quotation either.
      expect((await api('cm', 'get', `/quotations/${mine.id}`)).status).toBe(404);
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const q = await freshQuote('exec1');
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const add = await api('exec1', 'post', '/quotations', { dealId: q.dealId });
        expect(add.status).toBe(403);
        expect(add.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await save('exec1', q)).body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const submit = await api('exec1', 'post', `/quotations/${q.id}/submit`);
        expect(submit.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const settings = await api('a', 'put', '/quotation-settings', {
          version: 1,
          validityDays: 10,
          discountApprovalPercent: '5',
          lowMarginAction: 'approval',
        });
        expect(settings.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('exec1', 'get', `/quotations/${q.id}`)).status).toBe(200);
        expect((await api('exec1', 'get', '/quotations')).status).toBe(200);
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });
  });

  describe('quotation settings', () => {
    it('reads and changes the company rules with a version check, audited', async () => {
      const got = await api('a', 'get', '/quotation-settings');
      expect(got.status).toBe(200);
      expect(got.body.data).toMatchObject({
        validityDays: 15,
        discountApprovalPercent: '10.00',
        minMarginPercent: null,
        lowMarginAction: 'approval',
      });
      expect((await api('exec1', 'get', '/quotation-settings')).status).toBe(403);
      expect(
        (
          await api('smgr', 'put', '/quotation-settings', {
            ...got.body.data,
          })
        ).status,
      ).toBe(403);

      const stale = await api('a', 'put', '/quotation-settings', {
        version: got.body.data.version + 5,
        validityDays: 30,
        discountApprovalPercent: '5',
        lowMarginAction: 'block',
      });
      expect(stale.status).toBe(409);
      const bad = await api('a', 'put', '/quotation-settings', {
        version: got.body.data.version,
        validityDays: 0,
        discountApprovalPercent: '5',
        lowMarginAction: 'block',
      });
      expect(bad.status).toBe(400);

      try {
        const changed = await setSettings({ validityDays: 30, minMarginPercent: '12.5' });
        expect(changed).toMatchObject({
          validityDays: 30,
          minMarginPercent: '12.50',
          version: got.body.data.version + 1,
        });
        const q = await freshQuote('exec1');
        expect(q.validUntil).toBe(plusDays(todayKarachi(), 30));
        const audit = await t
          .ownerDb('audit_log')
          .where({ tenant_id: company.a, action: 'quotation_settings.updated' })
          .orderBy('created_at', 'desc')
          .first();
        expect(audit.old_values).toMatchObject({ validityDays: 15 });
        expect(audit.new_values).toMatchObject({ validityDays: 30, minMarginPercent: '12.50' });
      } finally {
        await resetSettings();
      }
    });

    it('falls back to the defaults when the row is missing', async () => {
      await t.ownerDb('quotation_settings').where({ tenant_id: company.b }).del();
      const got = await api('b', 'get', '/quotation-settings');
      expect(got.body.data).toMatchObject({ validityDays: 15, version: 1 });
      const d = await deal('b');
      expect((await quote('b', d.id)).validUntil).toBe(plusDays(todayKarachi(), 15));
      const put = await api('b', 'put', '/quotation-settings', {
        version: 1,
        validityDays: 7,
        discountApprovalPercent: '20',
        lowMarginAction: 'approval',
      });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      expect(put.body.data).toMatchObject({ validityDays: 7, version: 2 });
    });
  });
});
