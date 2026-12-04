// Company UI settings against real Postgres (goal 11).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe.skipIf(!hasAdminUrl)('company UI settings (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const role = {};
  const ownerId = {};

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
    expect(
      (await request(app).post('/api/v1/onboarding/finish').set(bearer(token[key]))).status,
    ).toBe(200);
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    ownerId[key] = user.id;
  }

  const me = (who) => request(app).get('/api/v1/ui-config/me').set(bearer(token[who]));
  const list = () => request(app).get('/api/v1/ui-config').set(bearer(token.a));
  const fileRow = (tenantKey, mime) => ({
    tenant_id: company[tenantKey],
    user_id: ownerId[tenantKey],
    storage_key: `${company[tenantKey]}/2026/11/${Math.random().toString(16).slice(2)}`,
    original_name: 'logo',
    mime_type: mime,
    extension: mime.split('/')[1],
    size_bytes: 1024,
    sha256: 'a'.repeat(64),
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'uiconfig-int-access-secret-1234',
      JWT_REFRESH_SECRET: 'uiconfig-int-refresh-secret-567',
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

    role.exec = (
      await t
        .ownerDb('roles')
        .where({ tenant_id: company.a, template_key: 'sales_executive' })
        .first('id')
    ).id;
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
      .insert({ tenant_id: company.a, user_id: exec.id, role_id: role.exec });
    const code = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ companyCode: code, identifier: 'exec@alpha.test', password: PW });
    token.exec = login.body.accessToken;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('everyone starts with the default look and words', async () => {
    const res = await me('exec');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      textSize: 'normal',
      density: 'comfortable',
      hiddenModules: [],
    });
    expect(res.body.data.labels.deal).toBe('Deal');
  });

  it('only people with the UI permission change company settings', async () => {
    expect((await request(app).get('/api/v1/ui-config').set(bearer(token.exec))).status).toBe(403);
    const res = await request(app)
      .put('/api/v1/ui-config/company')
      .set(bearer(token.exec))
      .send({ config: { textSize: 'large' }, version: 0 });
    expect(res.status).toBe(403);
  });

  it('the owner renames words, sets a large text size and hides a module for everyone', async () => {
    const res = await request(app)
      .put('/api/v1/ui-config/company')
      .set(bearer(token.a))
      .send({
        config: { textSize: 'large', labels: { deal: 'Opportunity' }, hiddenModules: ['chat'] },
        version: 0,
      });
    expect(res.status).toBe(200);
    expect(res.body.data.company.version).toBe(1);
    const view = (await me('exec')).body.data;
    expect(view).toMatchObject({ textSize: 'large', hiddenModules: ['chat'] });
    expect(view.labels.deal).toBe('Opportunity');
  });

  it('hides a module for one role only', async () => {
    const res = await request(app)
      .put(`/api/v1/ui-config/roles/${role.exec}`)
      .set(bearer(token.a))
      .send({ config: { hiddenModules: ['finance'] }, version: 0 });
    expect(res.status).toBe(200);
    expect((await me('exec')).body.data.hiddenModules).toEqual(['finance', 'chat']);
    expect((await me('a')).body.data.hiddenModules).toEqual(['chat']);
  });

  it('lets a user pick their own text size without changing anyone else', async () => {
    const res = await request(app)
      .put('/api/v1/ui-config/me')
      .set(bearer(token.exec))
      .send({ textSize: 'normal', density: 'compact' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ textSize: 'normal', density: 'compact' });
    expect((await me('a')).body.data).toMatchObject({ textSize: 'large', density: 'comfortable' });
    // A user cannot sneak company settings in through their own choices.
    const sneaky = await request(app)
      .put('/api/v1/ui-config/me')
      .set(bearer(token.exec))
      .send({ hiddenModules: [] });
    expect(sneaky.status).toBe(400);
  });

  it('refuses HTML, CSS, unknown keys and an edit based on an old copy', async () => {
    const put = (config, version = 1) =>
      request(app).put('/api/v1/ui-config/company').set(bearer(token.a)).send({ config, version });
    expect((await put({ labels: { deal: '<b>Deal</b>' } })).status).toBe(400);
    expect((await put({ css: 'body{}' })).status).toBe(400);
    expect((await put({ textSize: 'normal' }, 0)).status).toBe(409);
  });

  it('accepts only an image of this company as the logo', async () => {
    const [pdf] = await t
      .ownerDb('tenant_files')
      .insert(fileRow('a', 'application/pdf'))
      .returning('id');
    const [other] = await t
      .ownerDb('tenant_files')
      .insert(fileRow('b', 'image/png'))
      .returning('id');
    const [png] = await t.ownerDb('tenant_files').insert(fileRow('a', 'image/png')).returning('id');
    const [chatImage] = await t
      .ownerDb('tenant_files')
      .insert({ ...fileRow('a', 'image/png'), module: 'chat_attachment', visibility: 'private' })
      .returning('id');
    const put = (logoFileId) =>
      request(app)
        .put('/api/v1/ui-config/company')
        .set(bearer(token.a))
        .send({
          config: {
            textSize: 'large',
            labels: { deal: 'Opportunity' },
            hiddenModules: ['chat'],
            logoFileId,
          },
          version: 1,
        });
    expect((await put(pdf.id)).status).toBe(400);
    expect((await put(other.id)).status).toBe(404);
    expect((await put(chatImage.id)).status).toBe(404);
    expect((await put(png.id)).status).toBe(200);
    expect((await me('exec')).body.data.logoFileId).toBe(png.id);
  });

  it('keeps each company to its own settings', async () => {
    const view = (await me('b')).body.data;
    expect(view).toMatchObject({ textSize: 'normal', hiddenModules: [], logoFileId: null });
    expect(view.labels.deal).toBe('Deal');
  });

  it('resets to the default and records every change', async () => {
    const current = (await list()).body.data.company.version;
    const res = await request(app)
      .delete('/api/v1/ui-config/company')
      .set(bearer(token.a))
      .send({ version: current });
    expect(res.status).toBe(200);
    expect(res.body.data.company).toEqual({ config: {}, version: 0 });
    expect((await me('a')).body.data.labels.deal).toBe('Deal');
    const actions = await t.ownerDb('audit_log').where({ tenant_id: company.a }).pluck('action');
    expect(actions).toEqual(
      expect.arrayContaining([
        'ui_config.company_updated',
        'ui_config.role_updated',
        'ui_config.user_updated',
        'ui_config.company_reset',
      ]),
    );
  });
});
