// @ts-check
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';

describe.skipIf(!hasAdminUrl)('bank transfer billing API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let ownerToken;
  let adminToken;
  let ownerTenantId;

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

    // 1. Sign up a new owner for Tenant A
    const signupRes = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Kamran Akmal',
      email: 'kamran@falcontech.test',
      phone: '0300 1122334',
      password: 'RiverValley2026Blue!',
      acceptTerms: true,
    });
    expect(signupRes.status).toBe(201);
    ownerToken = signupRes.body.accessToken;

    const meRes = await request(app).get('/api/v1/auth/me').set(bearer(ownerToken));
    const tenantRow = await t.ownerDb('users').where({ id: meRes.body.user.id }).first();
    ownerTenantId = tenantRow.tenant_id;

    // 2. Complete onboarding for Tenant A
    await request(app)
      .put('/api/v1/onboarding/step/1')
      .set(bearer(ownerToken))
      .send({ legalName: 'Falcon Technologies Pvt Ltd' });
    await request(app).post('/api/v1/onboarding/finish').set(bearer(ownerToken));

    // 3. Create a platform superuser / admin user with platform.payment.verify permission
    // For test purposes, sign up another tenant whose user will hold a role with platform.payment.verify
    const adminSignup = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Platform Auditor',
      email: 'auditor@salesnergy.test',
      phone: '0300 9988776',
      password: 'SafeMasterKey2026!',
      acceptTerms: true,
    });
    expect(adminSignup.status).toBe(201);
    adminToken = adminSignup.body.accessToken;

    const adminMe = await request(app).get('/api/v1/auth/me').set(bearer(adminToken));
    const adminUserRow = await t.ownerDb('users').where({ id: adminMe.body.user.id }).first();

    // Create a custom role with platform.payment.verify and grant to admin user
    const [verifierRole] = await t
      .ownerDb('roles')
      .insert({
        tenant_id: adminUserRow.tenant_id,
        name: 'Platform Billing Verifier',
        description: 'Verify payment submissions',
      })
      .returning('*');

    await t.ownerDb('role_permissions').insert({
      tenant_id: adminUserRow.tenant_id,
      role_id: verifierRole.id,
      permission_key: 'platform.payment.verify',
      effect: 'allow',
      scope: null,
    });

    await t.ownerDb('user_roles').insert({
      tenant_id: adminUserRow.tenant_id,
      user_id: adminUserRow.id,
      role_id: verifierRole.id,
    });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('GET /api/v1/billing/bank-accounts returns platform bank accounts', async () => {
    const res = await request(app).get('/api/v1/billing/bank-accounts').set(bearer(ownerToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.bankAccounts)).toBe(true);
    expect(res.body.bankAccounts.length).toBeGreaterThanOrEqual(2);
    expect(res.body.bankAccounts[0]).toHaveProperty('iban');
    expect(res.body.bankAccounts[0]).toHaveProperty('account_number');
  });

  it('POST /api/v1/billing/invoices creates a new subscription invoice with unique reference', async () => {
    const res = await request(app)
      .post('/api/v1/billing/invoices')
      .set(bearer(ownerToken))
      .send({ packageCode: 'starter', billingCycle: 'monthly' });

    expect(res.status).toBe(201);
    expect(res.body.invoice).toBeDefined();
    expect(res.body.invoice.amount).toBe('5000.00');
    expect(res.body.invoice.status).toBe('pending');
    expect(res.body.invoice.payment_reference).toMatch(/^SN-[A-Z0-9]{6}$/);
    expect(res.body.invoice.invoice_number).toMatch(/^INV-[0-9]{6}-[0-9]{4}$/);
  });

  it('GET /api/v1/billing/invoices lists invoices for the tenant', async () => {
    const res = await request(app).get('/api/v1/billing/invoices').set(bearer(ownerToken));
    expect(res.status).toBe(200);
    expect(res.body.invoices.length).toBeGreaterThanOrEqual(1);
    expect(res.body.invoices[0].tenant_id).toBe(ownerTenantId);
  });

  it('submits bank transfer proof and guards against duplicate transaction references', async () => {
    // Get existing pending invoice
    const invRes = await request(app).get('/api/v1/billing/invoices').set(bearer(ownerToken));
    const invoice = invRes.body.invoices[0];

    // Submit payment proof
    const submitRes = await request(app)
      .post(`/api/v1/billing/invoices/${invoice.id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: 5000,
        bankName: 'Meezan Bank Limited',
        transactionReference: 'TXN-ABC-999888',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
        notes: 'Transferred via Meezan Mobile App',
      });

    expect(submitRes.status).toBe(201);
    expect(submitRes.body.submission).toBeDefined();
    expect(submitRes.body.submission.status).toBe('submitted');

    // Verify invoice status updated to 'submitted'
    const updatedInv = await request(app)
      .get(`/api/v1/billing/invoices/${invoice.id}`)
      .set(bearer(ownerToken));
    expect(updatedInv.body.invoice.status).toBe('submitted');

    // Attempting to submit another payment with identical transaction reference must fail
    const dupRes = await request(app)
      .post(`/api/v1/billing/invoices/${invoice.id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: 5000,
        bankName: 'Meezan Bank Limited',
        transactionReference: 'TXN-ABC-999888',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
      });

    expect(dupRes.status).toBe(400);
    expect(dupRes.body.error.code).toBe('DUPLICATE_TRANSACTION_REFERENCE');
  });

  it('non-privileged user cannot access verification queue or review payments', async () => {
    // Owner doesn't have platform.payment.verify
    const queueRes = await request(app)
      .get('/api/v1/platform/billing/queue')
      .set(bearer(ownerToken));
    expect(queueRes.status).toBe(403);
    expect(queueRes.body.error.code).toBe('FORBIDDEN');
  });

  it('billing verifier can view verification queue and approve payment', async () => {
    // Verifier views queue
    const queueRes = await request(app)
      .get('/api/v1/platform/billing/queue')
      .set(bearer(adminToken));
    expect(queueRes.status).toBe(200);
    expect(Array.isArray(queueRes.body.queue)).toBe(true);
    expect(queueRes.body.queue.length).toBeGreaterThanOrEqual(1);

    const submission = queueRes.body.queue.find(
      (q) => q.transaction_reference === 'TXN-ABC-999888',
    );
    expect(submission).toBeDefined();

    // Verifier approves payment
    const approveRes = await request(app)
      .post(`/api/v1/platform/billing/queue/${submission.id}/review`)
      .set(bearer(adminToken))
      .send({ action: 'approve' });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('approved');

    // Verify invoice is marked paid
    const invRes = await request(app)
      .get(`/api/v1/billing/invoices/${submission.invoice_id}`)
      .set(bearer(ownerToken));
    expect(invRes.body.invoice.status).toBe('paid');
    expect(invRes.body.invoice.paid_at).toBeDefined();

    // Verify tenant subscription is updated to active starter plan
    const entRes = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(entRes.body.package.code).toBe('starter');
    expect(entRes.body.subscription.status).toBe('active');
  });

  it('billing verifier can reject payment with reason, reverting invoice to pending', async () => {
    // 1. Create a second invoice
    const invRes = await request(app)
      .post('/api/v1/billing/invoices')
      .set(bearer(ownerToken))
      .send({ packageCode: 'growth', billingCycle: 'monthly' });
    const invoice2 = invRes.body.invoice;

    // 2. Submit payment proof
    const submitRes = await request(app)
      .post(`/api/v1/billing/invoices/${invoice2.id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: 15000,
        bankName: 'HBL',
        transactionReference: 'TXN-REJECT-12345',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
      });
    const sub2 = submitRes.body.submission;

    // 3. Verifier rejects payment without reason: should fail
    const noReasonRes = await request(app)
      .post(`/api/v1/platform/billing/queue/${sub2.id}/review`)
      .set(bearer(adminToken))
      .send({ action: 'reject' });
    expect(noReasonRes.status).toBe(400);
    expect(noReasonRes.body.error.code).toBe('REASON_REQUIRED');

    // 4. Verifier rejects with valid reason
    const rejectRes = await request(app)
      .post(`/api/v1/platform/billing/queue/${sub2.id}/review`)
      .set(bearer(adminToken))
      .send({
        action: 'reject',
        reason: 'Payment reference not found on bank statement.',
      });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.status).toBe('rejected');

    // 5. Verify invoice status reverted to 'pending'
    const inv2Refreshed = await request(app)
      .get(`/api/v1/billing/invoices/${invoice2.id}`)
      .set(bearer(ownerToken));
    expect(inv2Refreshed.body.invoice.status).toBe('pending');
  });
});
