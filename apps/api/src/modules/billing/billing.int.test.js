// @ts-check
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { createEntitlementsService } from './service.js';
import { createRequireFeature } from '../../middleware/require-feature.js';
import { authenticate } from '../../middleware/authenticate.js';
import { errorHandler } from '../../middleware/error-handler.js';
import { createTokenService } from '../auth/tokens.js';
import { createAuthService } from '../auth/service.js';

describe.skipIf(!hasAdminUrl)('billing & entitlements API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let testApp;
  let ownerToken;
  let tenantId;
  let entitlementsService;

  const bearer = (token) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'integration-access-secret-value-123',
      JWT_REFRESH_SECRET: 'integration-refresh-secret-value-456',
      WEB_APP_URL: 'https://app.example.test',
    });
    const logger = createLogger(config);
    const mailer = createMemoryMailer();
    const sms = createMemorySmsProvider();
    app = createApp({ config, logger, db: t.appDb, mailer, sms });

    entitlementsService = createEntitlementsService({ db: t.appDb });
    const tokens = createTokenService(config);
    const authService = createAuthService({ db: t.appDb, config, logger, mailer, sms, tokens });
    const requireAuth = authenticate({ tokens, authService });
    const requireFeature = createRequireFeature(entitlementsService);

    // Mount dedicated test app for testing requireFeature middleware
    testApp = express();
    testApp.use(express.json());
    testApp.get('/test-sales', requireAuth, requireFeature('sales'), (_req, res) => {
      res.json({ ok: true, module: 'sales' });
    });
    testApp.get('/test-finance', requireAuth, requireFeature('finance'), (_req, res) => {
      res.json({ ok: true, module: 'finance' });
    });
    testApp.post('/test-sales', requireAuth, requireFeature('sales'), (_req, res) => {
      res.json({ ok: true, module: 'sales' });
    });
    testApp.use(errorHandler(logger));

    // 1. Sign up a new owner
    const signupRes = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Tariq Mehmood',
      email: 'tariq@nexussolutions.test',
      phone: '0300 9876543',
      password: 'TigerStorm2026Light!',
      acceptTerms: true,
    });
    expect(signupRes.status).toBe(201);
    ownerToken = signupRes.body.accessToken;

    const meRes = await request(app).get('/api/v1/auth/me').set(bearer(ownerToken));
    const tenantRow = await t.ownerDb('users').where({ id: meRes.body.user.id }).first();
    tenantId = tenantRow.tenant_id;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('GET /api/v1/packages returns public packages without auth', async () => {
    const res = await request(app).get('/api/v1/packages');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.packages)).toBe(true);
    expect(res.body.packages.length).toBeGreaterThanOrEqual(4);
    const codes = res.body.packages.map((p) => p.code);
    expect(codes).toEqual(['free', 'starter', 'growth', 'enterprise']);
  });

  it('GET /api/v1/billing/entitlements rejects unauthenticated calls', async () => {
    const res = await request(app).get('/api/v1/billing/entitlements');
    expect(res.status).toBe(401);
  });

  it('GET /api/v1/billing/entitlements returns default free plan before onboarding activation', async () => {
    const res = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(res.status).toBe(200);
    expect(res.body.package.code).toBe('free');
    expect(res.body.limits.maxUsers).toBe(2);
    expect(res.body.features.sales).toBe(true);
    expect(res.body.features.finance).toBe(false);
    expect(res.body.usage.activeUsers).toBe(1); // 1 owner user
    expect(res.body.usage.remainingUsers).toBe(1);
  });

  it('onboarding activation links chosen package (starter)', async () => {
    // Save Step 1
    await request(app)
      .put('/api/v1/onboarding/step/1')
      .set(bearer(ownerToken))
      .send({ legalName: 'Nexus Solutions Pvt Ltd' });

    // Save Step 9 (package selection: starter)
    await request(app)
      .put('/api/v1/onboarding/step/9')
      .set(bearer(ownerToken))
      .send({ packageCode: 'starter', billingCycle: 'monthly' });

    // Finish onboarding
    const finishRes = await request(app).post('/api/v1/onboarding/finish').set(bearer(ownerToken));
    expect(finishRes.status).toBe(200);

    // The company stays on Free until Salesnergy approves a payment (packages-and-billing.md, rule 7).
    const before = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(before.body.package.code).toBe('free');
    const onboarding = await t.ownerDb('company_profiles').first('settings');
    expect(onboarding.settings.requestedPackage).toMatchObject({ packageCode: 'starter' });

    // Salesnergy approves the payment (platform side, goal 9): the starter package becomes active.
    const starter = await t.ownerDb('packages').where({ code: 'starter' }).first('id');
    await t.ownerDb('tenant_subscriptions').update({ package_id: starter.id, status: 'active' });

    const entRes = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(entRes.status).toBe(200);
    expect(entRes.body.package.code).toBe('starter');
    expect(entRes.body.limits.maxUsers).toBe(5);
    expect(entRes.body.features.sales).toBe(true);
    expect(entRes.body.features.operations).toBe(true);
    expect(entRes.body.features.finance).toBe(false);
    expect(entRes.body.subscription.status).toBe('active');
  });

  it('requireFeature allows enabled feature and blocks disabled feature', async () => {
    // Sales is enabled on Starter
    const salesRes = await request(testApp).get('/test-sales').set(bearer(ownerToken));
    expect(salesRes.status).toBe(200);
    expect(salesRes.body.module).toBe('sales');

    // Finance is NOT enabled on Starter
    const financeRes = await request(testApp).get('/test-finance').set(bearer(ownerToken));
    expect(financeRes.status).toBe(403);
    expect(financeRes.body.error.code).toBe('FEATURE_NOT_IN_PACKAGE');
  });

  it('per-tenant custom feature override grants access', async () => {
    // Platform superuser gives tenant custom feature override for finance
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: tenantId })
      .update({
        custom_features: JSON.stringify({ finance: true }),
        override_reason: 'Promotional trial granted by Salesnergy admin',
      });

    // Now finance route should pass!
    const financeRes = await request(testApp).get('/test-finance').set(bearer(ownerToken));
    expect(financeRes.status).toBe(200);
    expect(financeRes.body.module).toBe('finance');

    // Check entitlements reflects the override and reason
    const entRes = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(entRes.body.features.finance).toBe(true);
    expect(entRes.body.subscription.overrideReason).toBe(
      'Promotional trial granted by Salesnergy admin',
    );
  });

  it('canAddUser checks user seat limit correctly', async () => {
    // Currently on Starter (maxUsers: 5) with 1 active user
    const canAdd1 = await entitlementsService.canAddUser(tenantId);
    expect(canAdd1).toBe(true);

    // Override custom_limits to maxUsers: 1
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: tenantId })
      .update({
        custom_limits: JSON.stringify({ maxUsers: 1 }),
      });

    // Now with 1 user, canAddUser should throw USER_LIMIT_REACHED
    await expect(entitlementsService.canAddUser(tenantId)).rejects.toMatchObject({
      code: 'USER_LIMIT_REACHED',
      status: 403,
    });
  });

  it('checkLimit enforces storage and row limits', async () => {
    // Check limit on starter (storageGb: 5)
    await expect(entitlementsService.checkLimit(tenantId, 'storageGb', 4, 2)).rejects.toMatchObject(
      {
        code: 'PACKAGE_LIMIT_REACHED',
        status: 403,
      },
    );
  });

  it('suspended subscription is read-only: reads work, changes get the read-only notice', async () => {
    // Set tenant subscription status to 'suspended'
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: tenantId })
      .update({ status: 'suspended' });

    expect((await request(testApp).get('/test-sales').set(bearer(ownerToken))).status).toBe(200);
    const salesRes = await request(testApp).post('/test-sales').set(bearer(ownerToken));
    expect(salesRes.status).toBe(403);
    expect(salesRes.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
  });
});
