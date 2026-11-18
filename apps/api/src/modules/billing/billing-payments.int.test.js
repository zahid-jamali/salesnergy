// @ts-check
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { runInTenantContext, withTenant } from '@salesnergy/db';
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

  // ---- Security fixes (2026-11-18): a company can never approve payments or upgrade itself ---------

  it('has no platform review routes reachable with a company token', async () => {
    for (const [method, path] of [
      ['get', '/api/v1/platform/billing/queue'],
      ['post', '/api/v1/platform/billing/queue/00000000-0000-4000-8000-000000000000/review'],
    ]) {
      const res = await request(app)
        [method](path)
        .set(bearer(ownerToken))
        .send({ action: 'approve' });
      expect(res.status).toBe(404);
    }
  });

  it('a company owner cannot put the platform permission in a company role', async () => {
    const res = await request(app)
      .post('/api/v1/roles')
      .set(bearer(ownerToken))
      .send({ name: 'Sneaky verifier', grants: [{ key: 'platform.payment.verify' }] });
    expect(res.status).toBe(400);
  });

  it('the company database user cannot run platform functions or mark itself paid', async () => {
    const asCompany = (fn) =>
      runInTenantContext({ tenantId: ownerTenantId }, () => withTenant(t.appDb, fn));
    const invoice = await t.ownerDb('billing_invoices').where({ tenant_id: ownerTenantId }).first();
    await expect(
      asCompany((trx) => trx.raw('select * from platform_list_verification_queue()')),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asCompany((trx) =>
        trx.raw('select platform_approve_payment_submission(?, ?)', [invoice.id, invoice.id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asCompany((trx) =>
        trx('billing_invoices').where({ id: invoice.id }).update({ status: 'paid' }),
      ),
    ).rejects.toThrow(/billing staff/);
    await expect(
      asCompany((trx) =>
        trx('tenant_subscriptions')
          .where({ tenant_id: ownerTenantId })
          .update({ status: 'active' }),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('choosing a paid package in the wizard does not activate it before payment', async () => {
    const signup = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Wizard Owner',
      email: 'wizard@greedy.test',
      phone: '0300 5544332',
      password: 'MeadowLantern2026Gold!',
      acceptTerms: true,
    });
    const token = signup.body.accessToken;
    await request(app)
      .put('/api/v1/onboarding/step/1')
      .set(bearer(token))
      .send({ legalName: 'Greedy Traders' });
    await request(app)
      .put('/api/v1/onboarding/step/9')
      .set(bearer(token))
      .send({ packageCode: 'enterprise', billingCycle: 'yearly' });
    await request(app).post('/api/v1/onboarding/finish').set(bearer(token));
    const ent = await request(app).get('/api/v1/billing/entitlements').set(bearer(token));
    expect(ent.body.package.code).toBe('free');
  });

  it('refuses an invoice for a free package and keeps amounts exact', async () => {
    const free = await request(app)
      .post('/api/v1/billing/invoices')
      .set(bearer(ownerToken))
      .send({ packageCode: 'free', billingCycle: 'monthly' });
    expect(free.status).toBe(400);
    const bad = await request(app)
      .post(`/api/v1/billing/invoices/${(await t.ownerDb('billing_invoices').first()).id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: '12.345',
        bankName: 'HBL',
        transactionReference: 'TXN-FLOAT-1',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
      });
    expect(bad.status).toBe(400);
  });

  // ---- Platform approval (goal 9 will expose this behind the platform login) ---------------------
  // Until then the functions run as the database owner, the way the platform side will run them.

  it('approval by Salesnergy marks the invoice paid and activates the package', async () => {
    const queue = (await t.ownerDb.raw('select * from platform_list_verification_queue()')).rows;
    const submission = queue.find((q) => q.transaction_reference === 'TXN-ABC-999888');
    expect(submission).toBeDefined();
    await t.ownerDb.raw('select platform_approve_payment_submission(?, null)', [submission.id]);

    const invRes = await request(app)
      .get(`/api/v1/billing/invoices/${submission.invoice_id}`)
      .set(bearer(ownerToken));
    expect(invRes.body.invoice.status).toBe('paid');
    const entRes = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(entRes.body.package.code).toBe('starter');
    expect(entRes.body.subscription.status).toBe('active');
  });

  it('rejection by Salesnergy puts the invoice back to pending', async () => {
    const inv = await request(app)
      .post('/api/v1/billing/invoices')
      .set(bearer(ownerToken))
      .send({ packageCode: 'growth', billingCycle: 'monthly' });
    const sub = await request(app)
      .post(`/api/v1/billing/invoices/${inv.body.invoice.id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: '15000.00',
        bankName: 'HBL',
        transactionReference: 'TXN-REJECT-12345',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
      });
    expect(sub.status).toBe(201);
    await t.ownerDb.raw('select platform_reject_payment_submission(?, null, ?)', [
      sub.body.submission.id,
      'Payment reference not found on bank statement.',
    ]);
    const refreshed = await request(app)
      .get(`/api/v1/billing/invoices/${inv.body.invoice.id}`)
      .set(bearer(ownerToken));
    expect(refreshed.body.invoice.status).toBe('pending');
  });
});
