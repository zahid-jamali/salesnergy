// @ts-check
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';

describe.skipIf(!hasAdminUrl)('onboarding API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let ownerToken;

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
    const mailer = createMemoryMailer();
    const sms = createMemorySmsProvider();
    app = createApp({ config, logger: createLogger(config), db: t.appDb, mailer, sms });

    // Sign up a new owner to get a draft tenant
    const res = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Farhan Ali',
      email: 'farhan@apexsystems.test',
      phone: '0300 7654321',
      password: 'RiverTiger99Lamp!',
      acceptTerms: true,
    });
    expect(res.status).toBe(201);
    ownerToken = res.body.accessToken;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('rejects unauthenticated requests to onboarding', async () => {
    const res = await request(app).get('/api/v1/onboarding');
    expect(res.status).toBe(401);
  });

  it('returns initial onboarding state on fresh draft tenant', async () => {
    const res = await request(app).get('/api/v1/onboarding').set(bearer(ownerToken));
    expect(res.status).toBe(200);
    expect(res.body.currentStep).toBe(1);
    expect(res.body.completedSteps).toEqual([]);
    expect(res.body.data).toEqual({});
  });

  it('saves Step 1 (Company basics) and advances current step', async () => {
    const step1Data = {
      legalName: 'Apex Systems (Pvt) Ltd',
      brandName: 'Apex Systems',
      businessType: 'Private Limited (Pvt Ltd)',
      industry: 'IT & System Integration',
      companySize: '11-50',
      ntn: '1234567-8',
      strn: '1700123456789',
      website: 'https://apexsystems.test',
    };

    const res = await request(app)
      .put('/api/v1/onboarding/step/1')
      .set(bearer(ownerToken))
      .send(step1Data);

    expect(res.status).toBe(200);
    expect(res.body.currentStep).toBe(2);
    expect(res.body.completedSteps).toContain(1);
    expect(res.body.data['1']).toMatchObject({
      legalName: 'Apex Systems (Pvt) Ltd',
      brandName: 'Apex Systems',
    });
  });

  it('rejects invalid step data with validation error', async () => {
    const res = await request(app)
      .put('/api/v1/onboarding/step/1')
      .set(bearer(ownerToken))
      .send({ legalName: '' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('saves Step 2 (Contact and addresses)', async () => {
    const step2Data = {
      headOfficeAddress: 'Plot 45-C, Shahrah-e-Faisal',
      city: 'Karachi',
      country: 'Pakistan',
      contactPhone: '+922131234567',
      contactEmail: 'info@apexsystems.test',
    };

    const res = await request(app)
      .put('/api/v1/onboarding/step/2')
      .set(bearer(ownerToken))
      .send(step2Data);

    expect(res.status).toBe(200);
    expect(res.body.currentStep).toBe(3);
    expect(res.body.completedSteps).toEqual(expect.arrayContaining([1, 2]));
  });

  it('saves Step 3 (Regional & tax defaults)', async () => {
    const step3Data = {
      baseCurrency: 'PKR',
      extraCurrencies: ['USD', 'EUR'],
      fiscalYearStartMonth: 7,
      timezone: 'Asia/Karachi',
      dateFormat: 'DD/MM/YYYY',
      salesTaxRate: 18,
      withholdingTaxRate: 4.5,
    };

    const res = await request(app)
      .put('/api/v1/onboarding/step/3')
      .set(bearer(ownerToken))
      .send(step3Data);

    expect(res.status).toBe(200);
    expect(res.body.currentStep).toBe(4);
    expect(res.body.completedSteps).toEqual(expect.arrayContaining([1, 2, 3]));
  });

  it('finishes onboarding, activates tenant, and creates company profile', async () => {
    const finishRes = await request(app).post('/api/v1/onboarding/finish').set(bearer(ownerToken));

    expect(finishRes.status).toBe(200);
    expect(finishRes.body.success).toBe(true);

    // Verify /me endpoint shows active status
    const meRes = await request(app).get('/api/v1/auth/me').set(bearer(ownerToken));
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.tenantStatus).toBe('active');
    expect(meRes.body.user.companyName).toBe('Apex Systems');

    // Verify progress returns step 10 and profile
    const progressRes = await request(app).get('/api/v1/onboarding').set(bearer(ownerToken));
    expect(progressRes.status).toBe(200);
    expect(progressRes.body.currentStep).toBe(10);
    expect(progressRes.body.profile.legal_name).toBe('Apex Systems (Pvt) Ltd');
    expect(progressRes.body.profile.city).toBe('Karachi');
  });
});
