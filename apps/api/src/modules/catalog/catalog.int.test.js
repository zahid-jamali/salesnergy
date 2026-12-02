// Brands and products (goal 13) over HTTP against real Postgres: CRUD, cost field permission, SKU and
// brand rules, exact money, version conflicts, archive, search, tenant isolation and suspension.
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

describe.skipIf(!hasAdminUrl)('brands and products (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  let codeA;

  const api = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(bearer(token[who])).send(body);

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
  }

  /** Adds an active member of company A with a template role (test setup only). */
  async function member(key, templateKey) {
    const email = `${key}@alpha.test`;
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
      })
      .returning('id');
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: r.id });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ companyCode: codeA, identifier: email, password: PW });
    expect(login.status).toBe(200);
    token[key] = login.body.accessToken;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'catalog-int-access-secret-12345',
      JWT_REFRESH_SECRET: 'catalog-int-refresh-secret-54321',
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
    await member('cm', 'company_manager');
    await member('smgr', 'sales_manager');
    await member('exec', 'sales_executive');
    await member('ops', 'operations_manager');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  const audits = (action) =>
    t.ownerDb('audit_log').where({ tenant_id: company.a, action }).orderBy('created_at');

  describe('brands', () => {
    let hp;

    it('creates, lists with product count, renames and deactivates a brand', async () => {
      const res = await api('cm', 'post', '/brands', { name: '  HP  ' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ name: 'HP', isActive: true, productCount: 0 });
      hp = res.body.data.id;

      const list = await api('exec', 'get', '/brands');
      expect(list.status).toBe(200);
      expect(list.body.data).toEqual([{ id: hp, name: 'HP', isActive: true, productCount: 0 }]);

      const upd = await api('ops', 'patch', `/brands/${hp}`, { name: 'HP Inc', isActive: false });
      expect(upd.status).toBe(200);
      expect(upd.body.data).toMatchObject({ name: 'HP Inc', isActive: false });
      await api('ops', 'patch', `/brands/${hp}`, { isActive: true });
      expect((await audits('brand.created')).length).toBe(1);
      expect((await audits('brand.updated')).length).toBe(2);
    });

    it('refuses a duplicate name, ignoring case and spaces', async () => {
      const res = await api('cm', 'post', '/brands', { name: 'hp inc ' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('BRAND_EXISTS');
      const other = (await api('cm', 'post', '/brands', { name: 'Dell' })).body.data.id;
      const ren = await api('cm', 'patch', `/brands/${other}`, { name: 'HP INC' });
      expect(ren.status).toBe(409);
      expect(ren.body.error.code).toBe('BRAND_EXISTS');
    });

    it('deletes an unused brand but not one with products', async () => {
      const tmp = (await api('cm', 'post', '/brands', { name: 'Temp Brand' })).body.data.id;
      const del = await api('cm', 'delete', `/brands/${tmp}`);
      expect(del.status).toBe(204);
      expect((await audits('brand.deleted')).length).toBe(1);
      expect((await api('cm', 'delete', `/brands/${tmp}`)).status).toBe(404);

      await api('cm', 'post', '/products', { name: 'HP Probook 450', salePrice: '1', brandId: hp });
      const inUse = await api('cm', 'delete', `/brands/${hp}`);
      expect(inUse.status).toBe(409);
      expect(inUse.body.error.code).toBe('BRAND_IN_USE');
      const list = await api('cm', 'get', '/brands');
      expect(list.body.data.find((b) => b.id === hp).productCount).toBe(1);
    });

    it('view-only users cannot write brands', async () => {
      expect((await api('exec', 'post', '/brands', { name: 'Lenovo' })).status).toBe(403);
      expect((await api('smgr', 'patch', `/brands/${hp}`, { name: 'X' })).status).toBe(403);
      expect((await api('exec', 'delete', `/brands/${hp}`)).status).toBe(403);
    });
  });

  describe('products', () => {
    let brand;
    let product;

    beforeAll(async () => {
      brand = (await api('cm', 'post', '/brands', { name: 'Cisco' })).body.data.id;
    });

    it('creates a product with exact money, brand name and cost for permitted users', async () => {
      const res = await api('cm', 'post', '/products', {
        sku: 'C9200-24T',
        name: 'Catalyst 9200 Switch',
        description: '24 port',
        brandId: brand,
        unit: 'pcs',
        salePrice: '9999999999999999.99',
        costPrice: '0.10',
        taxRate: '18',
      });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        sku: 'C9200-24T',
        brandId: brand,
        brandName: 'Cisco',
        salePrice: '9999999999999999.99',
        costPrice: '0.10',
        currency: 'PKR',
        taxRate: '18.00',
        isActive: true,
        version: 1,
      });
      product = res.body.data.id;
      const got = await api('ops', 'get', `/products/${product}`);
      expect(got.body.data.salePrice).toBe('9999999999999999.99');
      expect(got.body.data.costPrice).toBe('0.10');

      const audit = (await audits('product.created')).at(-1);
      expect(audit.new_values.salePrice).toBe('9999999999999999.99');
      expect(JSON.stringify(audit.new_values)).not.toContain('0.10');
      expect(audit.new_values).not.toHaveProperty('costPrice');
    });

    it('accepts "1,500" as 1500.00 and rejects bad amounts', async () => {
      const ok = await api('cm', 'post', '/products', { name: 'Patch cord', salePrice: '1,500' });
      expect(ok.status).toBe(201);
      expect(ok.body.data.salePrice).toBe('1500.00');
      expect(ok.body.data.costPrice).toBeNull();
      for (const salePrice of ['12.345', '-5', 'abc', '']) {
        const bad = await api('cm', 'post', '/products', { name: 'Bad', salePrice });
        expect(bad.status, salePrice).toBe(400);
      }
      const badCost = await api('cm', 'post', '/products', {
        name: 'Bad',
        salePrice: '1',
        costPrice: '-1',
      });
      expect(badCost.status).toBe(400);
      // A JSON number has already lost precision, so money must come as text.
      const numeric = await api('cm', 'post', '/products', { name: 'Num', salePrice: 1500.5 });
      expect(numeric.status).toBe(400);
    });

    it('hides cost from users without the cost permission and refuses it when sent', async () => {
      const got = await api('exec', 'get', `/products/${product}`);
      expect(got.status).toBe(200);
      expect(got.body.data.salePrice).toBe('9999999999999999.99');
      expect(got.body.data).not.toHaveProperty('costPrice');
      const list = await api('exec', 'get', '/products');
      expect(list.body.data.every((p) => !('costPrice' in p))).toBe(true);
      const smgr = await api('smgr', 'get', `/products/${product}`);
      expect(smgr.body.data.costPrice).toBe('0.10');
      // Even a malformed cost gets 403 (not a validation message) without the permission.
      const clerk = await api('exec', 'post', '/products', {
        name: 'X',
        salePrice: '1',
        costPrice: 'bad',
      });
      expect(clerk.status).toBe(403);
    });

    it('view-only users cannot create or change products', async () => {
      expect((await api('exec', 'post', '/products', { name: 'X', salePrice: '1' })).status).toBe(
        403,
      );
      const res = await api('smgr', 'patch', `/products/${product}`, { version: 1, name: 'X' });
      expect(res.status).toBe(403);
    });

    it('refuses a duplicate SKU, ignoring case', async () => {
      const res = await api('cm', 'post', '/products', {
        sku: 'c9200-24t ',
        name: 'Copy',
        salePrice: '1',
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SKU_TAKEN');
      const other = (
        await api('cm', 'post', '/products', { sku: 'OTHER-1', name: 'Other', salePrice: '1' })
      ).body.data;
      const upd = await api('cm', 'patch', `/products/${other.id}`, {
        version: other.version,
        sku: 'C9200-24T',
      });
      expect(upd.status).toBe(409);
      expect(upd.body.error.code).toBe('SKU_TAKEN');
    });

    it('updates with version check and bumps the version', async () => {
      const res = await api('ops', 'patch', `/products/${product}`, {
        version: 1,
        name: 'Catalyst 9200 24T',
        salePrice: '125000.5',
        costPrice: '100000',
      });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        name: 'Catalyst 9200 24T',
        salePrice: '125000.50',
        costPrice: '100000.00',
        version: 2,
      });
      expect(res.body.data.updatedAt).not.toBe(res.body.data.createdAt);
      const stale = await api('cm', 'patch', `/products/${product}`, { version: 1, unit: 'box' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const [audit] = await audits('product.updated');
      expect(audit.old_values).toMatchObject({ name: 'Catalyst 9200 Switch' });
      expect(audit.new_values).toMatchObject({ salePrice: '125000.50', costPriceChanged: true });
      expect(JSON.stringify(audit.new_values)).not.toContain('100000');
    });

    it('can clear the cost price with permission', async () => {
      const cur = (await api('cm', 'get', `/products/${product}`)).body.data;
      const res = await api('cm', 'patch', `/products/${product}`, {
        version: cur.version,
        costPrice: null,
      });
      expect(res.status).toBe(200);
      expect(res.body.data.costPrice).toBeNull();
      // Restore a cost for the next tests.
      await api('cm', 'patch', `/products/${product}`, {
        version: res.body.data.version,
        costPrice: '100000',
      });
    });

    it('refuses cost price (even null) from a manager without the cost permission', async () => {
      // A company role with manage but no cost permission.
      const role = await t
        .ownerDb('roles')
        .insert({ tenant_id: company.a, name: 'Catalog Clerk' })
        .returning('id');
      await t.ownerDb('role_permissions').insert(
        ['catalog.product.view', 'catalog.product.manage'].map((key) => ({
          tenant_id: company.a,
          role_id: role[0].id,
          permission_key: key,
          effect: 'allow',
          scope: null,
        })),
      );
      const email = 'clerk@alpha.test';
      const [u] = await t
        .ownerDb('users')
        .insert({
          tenant_id: company.a,
          full_name: 'Clerk',
          email,
          password_hash: await hashPassword(PW),
          email_verified_at: new Date(),
          phone_verified_at: new Date(),
        })
        .returning('id');
      await t
        .ownerDb('user_roles')
        .insert({ tenant_id: company.a, user_id: u.id, role_id: role[0].id });
      token.clerk = (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ companyCode: codeA, identifier: email, password: PW })
      ).body.accessToken;

      for (const costPrice of ['5', null]) {
        const res = await api('clerk', 'post', '/products', {
          name: 'Clerk item',
          salePrice: '1',
          costPrice,
        });
        expect(res.status).toBe(403);
      }
      const ok = await api('clerk', 'post', '/products', { name: 'Clerk item', salePrice: '1' });
      expect(ok.status).toBe(201);
      expect(ok.body.data).not.toHaveProperty('costPrice');

      const cur = (await api('clerk', 'get', `/products/${product}`)).body.data;
      expect(cur).not.toHaveProperty('costPrice');
      const patchCost = await api('clerk', 'patch', `/products/${product}`, {
        version: cur.version,
        costPrice: null,
      });
      expect(patchCost.status).toBe(403);
      // Changing other fields keeps the hidden cost untouched.
      const patch = await api('clerk', 'patch', `/products/${product}`, {
        version: cur.version,
        unit: 'unit',
      });
      expect(patch.status).toBe(200);
      const after = await api('cm', 'get', `/products/${product}`);
      expect(after.body.data.costPrice).toBe('100000.00');
    });

    it('needs an existing brand of the same company', async () => {
      const res = await api('cm', 'post', '/products', {
        name: 'Ghost',
        salePrice: '1',
        brandId: '00000000-0000-4000-8000-000000000000',
      });
      expect(res.status).toBe(404);
    });

    it('archives and restores, with status filter', async () => {
      const cur = (await api('cm', 'get', `/products/${product}`)).body.data;
      const arch = await api('cm', 'patch', `/products/${product}`, {
        version: cur.version,
        isActive: false,
      });
      expect(arch.status).toBe(200);
      expect(arch.body.data.isActive).toBe(false);
      const active = await api('cm', 'get', '/products?status=active');
      expect(active.body.data.some((p) => p.id === product)).toBe(false);
      const inactive = await api('cm', 'get', '/products?status=inactive');
      expect(inactive.body.data.map((p) => p.id)).toEqual([product]);
      const all = await api('cm', 'get', '/products?status=all');
      expect(all.body.data.some((p) => p.id === product)).toBe(true);

      const rest = await api('cm', 'patch', `/products/${product}`, {
        version: arch.body.data.version,
        isActive: true,
      });
      expect(rest.body.data.isActive).toBe(true);
      expect((await audits('product.archived')).length).toBe(1);
      expect((await audits('product.restored')).length).toBe(1);
    });

    it('searches name, SKU and brand, escapes wildcards, filters brand and pages', async () => {
      const byName = await api('exec', 'get', '/products?search=catalyst');
      expect(byName.body.data.map((p) => p.id)).toEqual([product]);
      const bySku = await api('exec', 'get', '/products?search=9200-24');
      expect(bySku.body.data.map((p) => p.id)).toEqual([product]);
      const byBrand = await api('exec', 'get', '/products?search=cisc');
      expect(byBrand.body.data.map((p) => p.id)).toEqual([product]);
      const wild = await api('exec', 'get', '/products?search=%25');
      expect(wild.body.data).toEqual([]);
      const under = await api('exec', 'get', '/products?search=_');
      expect(under.body.data).toEqual([]);
      const byBrandId = await api('exec', 'get', `/products?brandId=${brand}`);
      expect(byBrandId.body.data.map((p) => p.id)).toEqual([product]);

      const page1 = await api('exec', 'get', '/products?pageSize=2&page=1');
      expect(page1.body.page.pageSize).toBe(2);
      expect(page1.body.data.length).toBe(2);
      const total = page1.body.page.total;
      expect(total).toBeGreaterThan(2);
      const names = page1.body.data.map((p) => p.name.toLowerCase());
      expect([...names].sort()).toEqual(names);
      expect((await api('exec', 'get', '/products?pageSize=101')).status).toBe(400);
    });

    it('keeps companies apart', async () => {
      expect((await api('b', 'get', `/products/${product}`)).status).toBe(404);
      expect(
        (await api('b', 'patch', `/products/${product}`, { version: 1, name: 'X' })).status,
      ).toBe(404);
      expect((await api('b', 'get', '/products?status=all')).body.data).toEqual([]);
      expect((await api('b', 'get', '/brands')).body.data).toEqual([]);
      expect((await api('b', 'patch', `/brands/${brand}`, { name: 'X' })).status).toBe(404);
      expect((await api('b', 'delete', `/brands/${brand}`)).status).toBe(404);
      const useForeign = await api('b', 'post', '/products', {
        name: 'Stolen',
        salePrice: '1',
        brandId: brand,
      });
      expect(useForeign.status).toBe(404);
      // Company B may use the same brand name and SKU as company A.
      expect((await api('b', 'post', '/brands', { name: 'Cisco' })).status).toBe(201);
      const sameSku = await api('b', 'post', '/products', {
        sku: 'C9200-24T',
        name: 'B switch',
        salePrice: '1',
      });
      expect(sameSku.status).toBe(201);
      const a = await api('cm', 'get', `/products/${product}`);
      expect(a.body.data.name).toBe('Catalyst 9200 24T');
    });

    it('a suspended company can read but not write', async () => {
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.b })
        .update({ status: 'suspended' });
      try {
        expect((await api('b', 'get', '/products')).status).toBe(200);
        expect((await api('b', 'get', '/brands')).status).toBe(200);
        for (const res of [
          await api('b', 'post', '/brands', { name: 'Juniper' }),
          await api('b', 'post', '/products', { name: 'X', salePrice: '1' }),
        ]) {
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        }
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.b })
          .update({ status: 'active' });
      }
    });
  });
});
