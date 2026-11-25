// Company settings and document numbering against real Postgres (goal 11).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'lantern-orchid-42-river';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!hasAdminUrl)('company settings (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};

  /** Signs up an owner and finishes the wizard, the way a real company starts. */
  async function newCompany(key, email, phone, legalName) {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ fullName: `${key} Owner`, email, phone, password: PW, acceptTerms: true });
    expect(signup.status).toBe(201);
    const owner = signup.body.accessToken;
    await request(app).put('/api/v1/onboarding/step/1').set(bearer(owner)).send({ legalName });
    await request(app)
      .put('/api/v1/onboarding/step/2')
      .set(bearer(owner))
      .send({ headOfficeAddress: 'Shahrah-e-Faisal', city: 'Karachi' });
    expect((await request(app).post('/api/v1/onboarding/finish').set(bearer(owner))).status).toBe(
      200,
    );
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    token[key] = owner;
  }

  const settingsOf = (who) => request(app).get('/api/v1/settings/company').set(bearer(token[who]));
  const nextNumber = (tenantId, docType = 'invoice') =>
    runInTenantContext({ tenantId }, () =>
      withTenant(t.appDb, (trx) =>
        trx.raw('select next_document_number(?) as n', [docType]).then((r) => r.rows[0].n),
      ),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'settings-int-access-secret-12345',
      JWT_REFRESH_SECRET: 'settings-int-refresh-secret-6789',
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

    // A sales executive in company A (no settings permission).
    const role = await t
      .ownerDb('roles')
      .where({ tenant_id: company.a, template_key: 'sales_executive' })
      .first('id');
    const [exec] = await t
      .ownerDb('users')
      .insert({
        tenant_id: company.a,
        full_name: 'Exec',
        email: 'exec@alpha.test',
        password_hash: await hashPassword(PW),
        email_verified_at: new Date(),
        phone_verified_at: new Date(),
      })
      .returning('id');
    await t
      .ownerDb('user_roles')
      .insert({ tenant_id: company.a, user_id: exec.id, role_id: role.id });
    const code = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ companyCode: code, identifier: 'exec@alpha.test', password: PW });
    expect(login.status).toBe(200);
    token.exec = login.body.accessToken;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('finishing the wizard gives the company its starting roles, levels and departments', async () => {
    const roles = await t.ownerDb('roles').where({ tenant_id: company.b }).pluck('template_key');
    expect(roles).toEqual(
      expect.arrayContaining(['owner', 'company_manager', 'sales_executive', 'auditor']),
    );
    expect(
      await t.ownerDb('hierarchy_levels').where({ tenant_id: company.b }).count({ n: '*' }).first(),
    ).toEqual({ n: '5' });
    expect(await t.ownerDb('departments').where({ tenant_id: company.b }).pluck('name')).toEqual(
      expect.arrayContaining(['Sales', 'Operations', 'Finance']),
    );
    expect(
      await t
        .ownerDb('roles')
        .where({ tenant_id: company.b, is_owner: true })
        .count({ n: '*' })
        .first(),
    ).toEqual({ n: '1' });
  });

  describe('company profile', () => {
    it('shows the settings saved by the wizard, with exact tax rates', async () => {
      const res = await settingsOf('a');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        legalName: 'Alpha Traders Pvt Ltd',
        city: 'Karachi',
        salesTaxRate: '18.00',
        version: 1,
      });
    });

    it('needs the settings permission', async () => {
      expect((await settingsOf('exec')).status).toBe(403);
      const body = { ...(await settingsOf('a')).body.data, city: 'Lahore' };
      expect(
        (await request(app).put('/api/v1/settings/company').set(bearer(token.exec)).send(body))
          .status,
      ).toBe(403);
    });

    it('saves changes, bumps the version, renames the company and audits old and new values', async () => {
      const current = (await settingsOf('a')).body.data;
      const res = await request(app)
        .put('/api/v1/settings/company')
        .set(bearer(token.a))
        .send({
          ...current,
          brandName: 'Alpha IT',
          city: 'Lahore',
          salesTaxRate: '17.5',
          dateFormat: 'YYYY-MM-DD',
        });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ city: 'Lahore', salesTaxRate: '17.50', version: 2 });
      expect((await t.ownerDb('tenants').where({ id: company.a }).first()).name).toBe('Alpha IT');
      const audit = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a, action: 'settings.company_updated' })
        .first();
      expect(audit.old_values).toMatchObject({ city: 'Karachi', salesTaxRate: '18.00' });
      expect(audit.new_values).toMatchObject({ city: 'Lahore', salesTaxRate: '17.50' });
      expect(audit.new_values).not.toHaveProperty('ntn');
    });

    it('refuses an edit based on an old copy', async () => {
      const current = (await settingsOf('a')).body.data;
      const stale = await request(app)
        .put('/api/v1/settings/company')
        .set(bearer(token.a))
        .send({ ...current, version: 1 });
      expect(stale.status).toBe(409);
    });

    it('rejects a rate that is not an exact percentage', async () => {
      const current = (await settingsOf('a')).body.data;
      for (const salesTaxRate of ['18.555', '101', '-1', 'abc']) {
        const res = await request(app)
          .put('/api/v1/settings/company')
          .set(bearer(token.a))
          .send({ ...current, salesTaxRate });
        expect(res.status, salesTaxRate).toBe(400);
      }
    });

    it('keeps each company to its own settings', async () => {
      expect((await settingsOf('b')).body.data.legalName).toBe('Beta Systems Pvt Ltd');
      expect((await settingsOf('b')).body.data.city).toBe('Karachi');
    });
  });

  describe('document numbering', () => {
    it('lists default prefixes with the next number', async () => {
      const res = await request(app).get('/api/v1/settings/numbering').set(bearer(token.a));
      expect(res.status).toBe(200);
      const invoice = res.body.data.find((s) => s.docType === 'invoice');
      expect(invoice.nextNumber).toMatch(/^INV-\d{4}-0001$/);
    });

    it('changes a prefix (settings permission needed) and uses it for the next number', async () => {
      const body = { series: [{ docType: 'invoice', prefix: 'alp', padding: 5 }] };
      expect(
        (await request(app).put('/api/v1/settings/numbering').set(bearer(token.exec)).send(body))
          .status,
      ).toBe(403);
      const res = await request(app)
        .put('/api/v1/settings/numbering')
        .set(bearer(token.a))
        .send(body);
      expect(res.status).toBe(200);
      expect(res.body.data.find((s) => s.docType === 'invoice').nextNumber).toMatch(
        /^ALP-\d{4}-00001$/,
      );
      expect(await nextNumber(company.a)).toMatch(/^ALP-\d{4}-00001$/);
      expect(await nextNumber(company.a)).toMatch(/^ALP-\d{4}-00002$/);
    });

    it('rejects unsafe prefixes', async () => {
      for (const prefix of ['A-B', "X'", 'TOOLONGX', '']) {
        const res = await request(app)
          .put('/api/v1/settings/numbering')
          .set(bearer(token.a))
          .send({ series: [{ docType: 'invoice', prefix, padding: 4 }] });
        expect(res.status, prefix).toBe(400);
      }
    });

    it('gives unique numbers without gaps under parallel saves', async () => {
      const numbers = await Promise.all(
        Array.from({ length: 15 }, () => nextNumber(company.a, 'quotation')),
      );
      const seq = numbers.map((n) => Number(n.split('-').at(-1))).sort((x, y) => x - y);
      expect(seq).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    });

    it('gives the number back when the save is rolled back', async () => {
      await expect(
        runInTenantContext({ tenantId: company.a }, () =>
          withTenant(t.appDb, async (trx) => {
            await trx.raw('select next_document_number(?)', ['delivery_note']);
            throw new Error('save failed');
          }),
        ),
      ).rejects.toThrow('save failed');
      expect(await nextNumber(company.a, 'delivery_note')).toMatch(/-0001$/);
    });

    it('restarts at 1 when a new financial year begins', async () => {
      await t
        .ownerDb('document_number_series')
        .where({ tenant_id: company.a, doc_type: 'invoice' })
        .update({ fiscal_year: 2001, next_number: 57 });
      expect(await nextNumber(company.a)).toMatch(/^ALP-\d{4}-00001$/);
    });

    it("keeps each company's numbers separate", async () => {
      expect(await nextNumber(company.b)).toMatch(/^INV-\d{4}-0001$/);
      const seen = await runInTenantContext({ tenantId: company.b }, () =>
        withTenant(t.appDb, (trx) => trx('document_number_series').pluck('tenant_id')),
      );
      expect(seen.every((id) => id === company.b)).toBe(true);
    });

    it('the counter cannot be moved by hand', async () => {
      await expect(
        runInTenantContext({ tenantId: company.a }, () =>
          withTenant(t.appDb, (trx) => trx('document_number_series').update({ next_number: 1 })),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('document templates', () => {
    const docs = (who, path = '', method = 'get', body) =>
      request(app)[method](`/api/v1/settings/documents${path}`).set(bearer(token[who])).send(body);

    it('starts every document type from a template built from the wizard', async () => {
      const res = await docs('a');
      expect(res.status).toBe(200);
      expect(res.body.data.map((d) => d.docType)).toEqual([
        'quotation',
        'sales_order',
        'invoice',
        'delivery_note',
        'purchase_order',
      ]);
      expect(res.body.data.every((d) => d.isDefault && d.version === 0)).toBe(true);
      expect(res.body.data.find((d) => d.docType === 'invoice').template.headerTitle).toBe(
        'SALES TAX INVOICE',
      );
    });

    it('needs the settings permissions', async () => {
      expect((await docs('exec')).status).toBe(403);
      expect(
        (await docs('exec', '/quotation', 'put', { template: { headerTitle: 'X' }, version: 0 }))
          .status,
      ).toBe(403);
    });

    it('saves a template, refuses unknown fields and old copies, and records the change', async () => {
      const template = {
        headerTitle: 'PRICE QUOTATION',
        terms: 'Valid for 10 days.',
        signatoryName: 'Ali Khan',
        signatoryTitle: 'Sales Manager',
      };
      const saved = await docs('a', '/quotation', 'put', { template, version: 0 });
      expect(saved.status).toBe(200);
      expect(saved.body.data).toMatchObject({
        version: 1,
        isDefault: false,
        template: { headerTitle: 'PRICE QUOTATION', showLogo: true },
      });
      expect(
        (
          await docs('a', '/quotation', 'put', {
            template: { ...template, html: '<b>x</b>' },
            version: 1,
          })
        ).status,
      ).toBe(400);
      expect((await docs('a', '/quotation', 'put', { template, version: 0 })).status).toBe(409);
      expect((await docs('a', '/receipt', 'put', { template, version: 0 })).status).toBe(400);
      const audit = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a, action: 'settings.document_template_updated' })
        .first();
      expect(audit.new_values.template.headerTitle).toBe('PRICE QUOTATION');
    });

    it('previews with company details and exact sample totals', async () => {
      const res = await docs('a', '/quotation/preview', 'post', {});
      expect(res.status).toBe(200);
      const { template, company: c, sample } = res.body.data;
      expect(template.headerTitle).toBe('PRICE QUOTATION');
      expect(c).toMatchObject({
        name: 'Alpha IT',
        legalName: 'Alpha Traders Pvt Ltd',
        city: 'Lahore',
      });
      expect(sample.number).toMatch(/^QT-\d{4}-0001$/);
      // 5 x 285,000 + 1,450,000 + 35,000 = 2,910,000; sales tax at the company rate of 17.50%.
      expect(sample).toMatchObject({
        subtotal: '2910000.00',
        taxRate: '17.50',
        tax: '509250.00',
        total: '3419250.00',
      });
    });

    it('previews a draft without saving it', async () => {
      const res = await docs('a', '/quotation/preview', 'post', {
        template: { headerTitle: 'DRAFT TITLE', showCompanyTaxNumbers: false },
      });
      expect(res.body.data.template.headerTitle).toBe('DRAFT TITLE');
      expect(res.body.data.company.ntn).toBe('');
      expect((await docs('a', '/quotation')).body.data.template.headerTitle).toBe(
        'PRICE QUOTATION',
      );
    });

    it('resets to the starting template, and other companies are untouched', async () => {
      const reset = await docs('a', '/quotation', 'delete', { version: 1 });
      expect(reset.status).toBe(200);
      expect(reset.body.data).toMatchObject({
        isDefault: true,
        version: 0,
        template: { headerTitle: 'QUOTATION' },
      });
      expect((await docs('b', '/quotation')).body.data.isDefault).toBe(true);
    });
  });
});
