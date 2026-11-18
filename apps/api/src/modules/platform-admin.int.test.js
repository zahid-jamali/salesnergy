// @ts-check
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../app.js';
import { createSuperUser } from '../cli/create-superuser.js';
import { loadConfig } from '../lib/config.js';
import { createLogger } from '../lib/logger.js';
import { createMemoryMailer } from '../lib/mailer.js';
import { createMemorySmsProvider } from '../lib/sms.js';
import { twoFactorKey } from './auth/two-factor-key.js';
import { base32Decode, currentStep, generateTotpSecret, hotp } from './auth/totp.js';

const totpCode = (secret) => hotp(base32Decode(secret), currentStep());

describe.skipIf(!hasAdminUrl)('platform admin portal API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let config;
  let superUserToken;
  let superUserId;
  let billingManagerToken;
  let supportManagerToken;
  let companyOwnerToken;
  let testTenantId;

  const bearer = (token) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestDatabase();
    config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      DATABASE_PLATFORM_URL: t.platformUrl,
      JWT_ACCESS_SECRET: 'integration-access-secret-value-123',
      JWT_REFRESH_SECRET: 'integration-refresh-secret-value-456',
      WEB_APP_URL: 'https://app.example.test',
    });
    const logger = createLogger(config);
    const mailer = createMemoryMailer();
    const sms = createMemorySmsProvider();
    app = createApp({
      config,
      logger,
      db: t.appDb,
      platformDb: t.platformDb,
      mailer,
      sms,
    });

    // 1. Create a super user via CLI command
    const superSecret = generateTotpSecret();
    const superCode = totpCode(superSecret);
    const created = await createSuperUser(
      t.ownerDb,
      {
        fullName: 'Lead Platform SuperUser',
        email: 'root@salesnergy.test',
        password: 'SuperAdminSecretKey2026!',
        totpSecret: superSecret,
        totpCode: superCode,
      },
      { secretKey: twoFactorKey(config) },
    );
    superUserId = created.id;

    // Reset last step so the code can be used for initial login in the test
    await t
      .ownerDb('platform_users')
      .where({ id: superUserId })
      .update({ two_factor_last_step: null });

    // Login super user
    const l1 = await request(app)
      .post('/api/v1/platform/auth/login')
      .send({ email: 'root@salesnergy.test', password: 'SuperAdminSecretKey2026!' });
    expect(l1.status).toBe(200);

    const l2 = await request(app)
      .post('/api/v1/platform/auth/login/2fa')
      .send({ challengeToken: l1.body.challengeToken, code: totpCode(superSecret) });
    expect(l2.status).toBe(200);
    superUserToken = l2.body.accessToken;

    // 2. Sign up a tenant and company owner for tests
    const signupRes = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Falcon Manager',
      email: 'manager@falcon.test',
      phone: '0300 7766554',
      password: 'RiverValley2026Blue!',
      acceptTerms: true,
    });
    expect(signupRes.status).toBe(201);
    companyOwnerToken = signupRes.body.accessToken;

    const userRow = await t.ownerDb('users').where({ email: 'manager@falcon.test' }).first();
    testTenantId = userRow.tenant_id;
    await t
      .ownerDb('users')
      .where({ id: userRow.id })
      .update({ email_verified_at: t.ownerDb.fn.now(), phone_verified_at: t.ownerDb.fn.now() });
    await t.ownerDb('tenants').where({ id: userRow.tenant_id }).update({ status: 'active' });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  describe('Slice 3: Platform Managers & Presets', () => {
    let createdManagerId;
    let managerSecret;

    it('super user creates a platform manager with Billing preset', async () => {
      const res = await request(app)
        .post('/api/v1/platform/users')
        .set(bearer(superUserToken))
        .send({
          email: 'billing.mgr@salesnergy.test',
          fullName: 'Bilal Billing',
          password: 'RiverValley2026Blue!',
          presets: ['billing'],
        });

      expect(res.status).toBe(201);
      expect(res.body.user).toBeDefined();
      expect(res.body.user.role).toBe('platform_manager');
      expect(res.body.user.presets).toEqual(['billing']);
      expect(res.body.totpSecret).toBeDefined();
      expect(res.body.recoveryCodes).toHaveLength(10);
      createdManagerId = res.body.user.id;
      managerSecret = res.body.totpSecret;

      // Log in as billing manager to get billingManagerToken
      const l1 = await request(app)
        .post('/api/v1/platform/auth/login')
        .send({ email: 'billing.mgr@salesnergy.test', password: 'RiverValley2026Blue!' });
      expect(l1.status).toBe(200);

      const l2 = await request(app)
        .post('/api/v1/platform/auth/login/2fa')
        .send({ challengeToken: l1.body.challengeToken, code: totpCode(managerSecret) });
      expect(l2.status).toBe(200);
      billingManagerToken = l2.body.accessToken;
      expect(l2.body.user.permissions).toContain('platform.payment.verify');
      expect(l2.body.user.permissions).toContain('platform.tenant.view');
      expect(l2.body.user.permissions).toContain('platform.package.manage');
    });

    it('super user creates a platform manager with Support preset', async () => {
      const res = await request(app)
        .post('/api/v1/platform/users')
        .set(bearer(superUserToken))
        .send({
          email: 'support.mgr@salesnergy.test',
          fullName: 'Saad Support',
          password: 'RiverValley2026Blue!',
          presets: ['support'],
        });

      expect(res.status).toBe(201);
      const supSecret = res.body.totpSecret;

      const l1 = await request(app)
        .post('/api/v1/platform/auth/login')
        .send({ email: 'support.mgr@salesnergy.test', password: 'RiverValley2026Blue!' });
      const l2 = await request(app)
        .post('/api/v1/platform/auth/login/2fa')
        .send({ challengeToken: l1.body.challengeToken, code: totpCode(supSecret) });
      supportManagerToken = l2.body.accessToken;
      expect(l2.body.user.permissions).toContain('platform.tenant.view');
      expect(l2.body.user.permissions).toContain('platform.support.access');
      expect(l2.body.user.permissions).not.toContain('platform.payment.verify');
    });

    it('platform manager cannot create other users (forbidden)', async () => {
      const res = await request(app)
        .post('/api/v1/platform/users')
        .set(bearer(billingManagerToken))
        .send({
          email: 'another@salesnergy.test',
          fullName: 'Another Person',
          password: 'RiverValley2026Blue!',
          presets: ['billing'],
        });
      expect(res.status).toBe(403);
    });

    it('super user lists platform users', async () => {
      const res = await request(app).get('/api/v1/platform/users').set(bearer(superUserToken));
      expect(res.status).toBe(200);
      expect(res.body.users.length).toBeGreaterThanOrEqual(3);
    });

    it('super user updates manager presets and resets 2FA', async () => {
      const patchRes = await request(app)
        .patch(`/api/v1/platform/users/${createdManagerId}`)
        .set(bearer(superUserToken))
        .send({ presets: ['billing', 'product'] });
      expect(patchRes.status).toBe(200);

      const resetRes = await request(app)
        .post(`/api/v1/platform/users/${createdManagerId}/reset-2fa`)
        .set(bearer(superUserToken));
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.totpSecret).toBeDefined();

      // Log in with the new TOTP secret to refresh billingManagerToken
      const l1 = await request(app)
        .post('/api/v1/platform/auth/login')
        .send({ email: 'billing.mgr@salesnergy.test', password: 'RiverValley2026Blue!' });
      expect(l1.status).toBe(200);
      const l2 = await request(app)
        .post('/api/v1/platform/auth/login/2fa')
        .send({ challengeToken: l1.body.challengeToken, code: totpCode(resetRes.body.totpSecret) });
      expect(l2.status).toBe(200);
      billingManagerToken = l2.body.accessToken;
    });

    it('refuses to disable the only super user', async () => {
      const res = await request(app)
        .patch(`/api/v1/platform/users/${superUserId}`)
        .set(bearer(superUserToken))
        .send({ status: 'disabled' });
      expect(res.status).toBe(400);
    });
  });

  describe('Slice 5: Tenants & Packages Management', () => {
    it('billing and support managers can list and view tenants', async () => {
      const res = await request(app)
        .get('/api/v1/platform/tenants')
        .set(bearer(billingManagerToken));
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.tenants)).toBe(true);
      expect(res.body.tenants.length).toBeGreaterThanOrEqual(1);

      const tenantRes = await request(app)
        .get(`/api/v1/platform/tenants/${testTenantId}`)
        .set(bearer(supportManagerToken));
      expect(tenantRes.status).toBe(200);
      expect(tenantRes.body.tenant.id).toBe(testTenantId);
    });

    it('support manager can suspend and reactivate tenant with reason', async () => {
      // Suspend without reason fails
      const noReason = await request(app)
        .patch(`/api/v1/platform/tenants/${testTenantId}/status`)
        .set(bearer(supportManagerToken))
        .send({ status: 'suspended', reason: 'bad' });
      expect(noReason.status).toBe(400);

      // Suspend with valid reason
      const suspRes = await request(app)
        .patch(`/api/v1/platform/tenants/${testTenantId}/status`)
        .set(bearer(supportManagerToken))
        .send({ status: 'suspended', reason: 'Terms of service investigation' });
      expect(suspRes.status).toBe(200);
      expect(suspRes.body.status).toBe('suspended');

      // Reactivate
      const reactRes = await request(app)
        .patch(`/api/v1/platform/tenants/${testTenantId}/status`)
        .set(bearer(supportManagerToken))
        .send({ status: 'active', reason: 'Investigation completed and cleared' });
      expect(reactRes.status).toBe(200);
      expect(reactRes.body.status).toBe('active');
    });

    it('billing manager can update subscription overrides with reason', async () => {
      const res = await request(app)
        .patch(`/api/v1/platform/tenants/${testTenantId}/subscription`)
        .set(bearer(billingManagerToken))
        .send({
          customLimits: { maxUsers: 50, maxStorageGb: 100 },
          customFeatures: ['feature_ai_summary', 'feature_custom_reports'],
          reason: 'Enterprise partner trial concession',
        });
      expect(res.status).toBe(200);
    });

    it('billing manager can create and update packages', async () => {
      const createRes = await request(app)
        .post('/api/v1/platform/packages')
        .set(bearer(billingManagerToken))
        .send({
          code: 'scale-up',
          name: 'Scale Up Plan',
          priceMonthly: 35000,
          priceYearly: 350000,
          limits: { maxUsers: 40 },
          features: { customBranding: true },
        });
      expect(createRes.status).toBe(201);
      expect(createRes.body.package.code).toBe('scale-up');

      const patchRes = await request(app)
        .patch('/api/v1/platform/packages/scale-up')
        .set(bearer(billingManagerToken))
        .send({ name: 'Scale Up Pro', priceMonthly: 40000 });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.package.name).toBe('Scale Up Pro');
    });

    it('support manager cannot create packages (forbidden)', async () => {
      const res = await request(app)
        .post('/api/v1/platform/packages')
        .set(bearer(supportManagerToken))
        .send({ code: 'forbidden-pkg', name: 'Forbidden' });
      expect(res.status).toBe(403);
    });
  });

  describe('Slice 7: Consented Support Access', () => {
    it('support manager cannot access tenant diagnostics without tenant consent', async () => {
      const res = await request(app)
        .get(`/api/v1/platform/support/${testTenantId}/diagnostics`)
        .set(bearer(supportManagerToken));
      expect(res.status).toBe(403);
    });

    it('company owner grants time-limited support access', async () => {
      const grantRes = await request(app)
        .post('/api/v1/company/support/grant')
        .set(bearer(companyOwnerToken))
        .send({
          reason: 'Investigate invoice generation error with platform support',
          durationHours: 24,
        });
      expect(grantRes.status).toBe(201);
      expect(grantRes.body.grant.id).toBeDefined();

      const activeRes = await request(app)
        .get('/api/v1/company/support/grant')
        .set(bearer(companyOwnerToken));
      expect(activeRes.status).toBe(200);
      expect(activeRes.body.grant).toBeDefined();
    });

    it('support manager can now view tenant diagnostics with active consent', async () => {
      const sessionsRes = await request(app)
        .get('/api/v1/platform/support/sessions')
        .set(bearer(supportManagerToken));
      expect(sessionsRes.status).toBe(200);
      expect(sessionsRes.body.sessions.length).toBeGreaterThanOrEqual(1);

      const diagRes = await request(app)
        .get(`/api/v1/platform/support/${testTenantId}/diagnostics`)
        .set(bearer(supportManagerToken));
      expect(diagRes.status).toBe(200);
      expect(diagRes.body.diagnostics.tenant.id).toBe(testTenantId);
      expect(diagRes.body.diagnostics.grant_active).toBe(true);
    });

    it('billing manager cannot access support diagnostics (preset isolation)', async () => {
      const diagRes = await request(app)
        .get(`/api/v1/platform/support/${testTenantId}/diagnostics`)
        .set(bearer(billingManagerToken));
      expect(diagRes.status).toBe(403);
    });

    it('company owner revokes support grant and access is immediately revoked', async () => {
      const activeRes = await request(app)
        .get('/api/v1/company/support/grant')
        .set(bearer(companyOwnerToken));
      const grantId = activeRes.body.grant.id;

      const revokeRes = await request(app)
        .delete(`/api/v1/company/support/grant/${grantId}`)
        .set(bearer(companyOwnerToken));
      expect(revokeRes.status).toBe(200);

      // Now support manager is refused
      const diagRes = await request(app)
        .get(`/api/v1/platform/support/${testTenantId}/diagnostics`)
        .set(bearer(supportManagerToken));
      expect(diagRes.status).toBe(403);
    });
  });
});
