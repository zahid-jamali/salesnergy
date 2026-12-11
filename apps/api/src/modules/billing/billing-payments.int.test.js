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
import { createSuperUser } from '../../cli/create-superuser.js';
import { base32Decode, currentStep, generateTotpSecret, hotp } from '../auth/totp.js';
import { twoFactorKey } from '../auth/two-factor-key.js';
import { rateKey } from '../auth/rate-limit.js';

describe.skipIf(!hasAdminUrl)('bank transfer billing API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let ownerToken;
  let ownerTenantId;
  let platformToken;
  const PLATFORM_PW = 'harbour-violet-63-stone';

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
    app = createApp({ config, logger, db: t.appDb, mailer, sms, platformDb: t.platformDb });

    // A Salesnergy super user with 2FA, signed in through the platform API.
    const totpSecret = generateTotpSecret();
    const totpNow = () => hotp(base32Decode(totpSecret), currentStep());
    const secretKey = twoFactorKey({ JWT_ACCESS_SECRET: 'integration-access-secret-value-123' });
    await createSuperUser(
      t.ownerDb,
      {
        fullName: 'Billing Boss',
        email: 'boss@salesnergy.test',
        password: PLATFORM_PW,
        totpSecret,
        totpCode: totpNow(),
      },
      { secretKey },
    );
    await t.ownerDb('platform_users').update({ two_factor_last_step: null });
    const step1 = await request(app)
      .post('/api/v1/platform/auth/login')
      .send({ email: 'boss@salesnergy.test', password: PLATFORM_PW });
    const step2 = await request(app)
      .post('/api/v1/platform/auth/login/2fa')
      .send({ challengeToken: step1.body.challengeToken, code: totpNow() });
    expect(step2.status).toBe(200);
    platformToken = step2.body.accessToken;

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

  it('publishes only active public packages and reflects price changes without a tenant session', async () => {
    await t.ownerDb('packages').insert([
      {
        code: 'website-current',
        name: 'Website fixture',
        price_monthly: '1250.35',
        price_yearly: '12500.15',
        limits: { maxUsers: 4, internalLimit: 999 },
        features: { sales: true, internalFlag: true },
      },
      { code: 'website-private', name: 'Private fixture', visibility: 'private' },
      { code: 'website-draft', name: 'Draft fixture', status: 'draft' },
      { code: 'website-archived', name: 'Archived fixture', status: 'archived' },
    ]);
    const publicPlan = async () => {
      const { body, headers } = await request(app).get('/api/v1/public/pricing').expect(200);
      expect(headers['cache-control']).toBe('no-store');
      expect(body.currency).toBe('PKR');
      expect(body.plans.map((plan) => plan.code)).not.toContain('website-private');
      expect(body.plans.map((plan) => plan.code)).not.toContain('website-draft');
      expect(body.plans.map((plan) => plan.code)).not.toContain('website-archived');
      return body.plans.find((plan) => plan.code === 'website-current');
    };
    expect(await publicPlan()).toEqual({
      code: 'website-current',
      name: 'Website fixture',
      description: '',
      monthly: '1250.35',
      yearly: '12500.15',
      trialDays: 0,
      maxUsers: 4,
      storageGb: null,
      features: ['sales'],
    });
    await t
      .ownerDb('packages')
      .where({ code: 'website-current' })
      .update({ price_monthly: '1350.65' });
    expect((await publicPlan()).monthly).toBe('1350.65');
  });

  it('rate limits public pricing through the trusted proxy IP', async () => {
    const ip = '192.0.2.20';
    await t.ownerDb('auth_rate_limits').insert({
      key: rateKey('pricing:ip', ip),
      window_start: new Date(),
      hits: 600,
      blocked_until: new Date(Date.now() + 60_000),
    });
    const trustProxy = app.get('trust proxy');
    app.set('trust proxy', 1);
    try {
      const response = await request(app)
        .get('/api/v1/public/pricing')
        .set('X-Forwarded-For', ip)
        .expect(429);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(response.body.error.code).toBe('RATE_LIMITED');
    } finally {
      app.set('trust proxy', trustProxy);
    }
  });

  it('GET /api/v1/billing/bank-accounts hides retired samples and returns configured accounts', async () => {
    const path = '/api/v1/billing/bank-accounts';
    const before = await request(app).get(path).set(bearer(ownerToken)).expect(200);
    expect(before.body.bankAccounts).toEqual([]);
    await t.ownerDb('platform_bank_accounts').insert({
      bank_name: 'Test bank',
      account_title: 'Test payee',
      account_number: '123456789',
      iban: 'PK10TEST1234567890123456',
    });
    const res = await request(app).get('/api/v1/billing/bank-accounts').set(bearer(ownerToken));
    expect(res.status).toBe(200);
    expect(res.body.bankAccounts).toHaveLength(1);
    expect(res.body.bankAccounts[0]).toMatchObject({
      bank_name: 'Test bank',
      account_number: '123456789',
    });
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

  it('refuses a company token on the platform review routes', async () => {
    for (const [method, path] of [
      ['get', '/api/v1/platform/billing/queue'],
      ['post', '/api/v1/platform/billing/queue/00000000-0000-4000-8000-000000000000/review'],
    ]) {
      const res = await request(app)
        [method](path)
        .set(bearer(ownerToken))
        .send({ decision: 'approve' });
      expect(res.status).toBe(401);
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
        trx.raw('select platform_review_payment(?, ?, ?, null)', [
          invoice.id,
          invoice.id,
          'approve',
        ]),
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

  // ---- Payment review by Salesnergy billing staff, through the platform API ----------------------

  const platform = () => ({ authorization: `Bearer ${platformToken}` });

  it('the review queue needs a platform login with payment permission', async () => {
    expect((await request(app).get('/api/v1/platform/billing/queue')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/platform/billing/queue').set(bearer(ownerToken))).status,
    ).toBe(401);
  });

  it('shows the waiting payment with exact amounts and approves it', async () => {
    const queue = await request(app).get('/api/v1/platform/billing/queue').set(platform());
    expect(queue.status).toBe(200);
    const item = queue.body.data.find((q) => q.transactionReference === 'TXN-ABC-999888');
    expect(item).toMatchObject({
      companyName: 'Falcon Technologies Pvt Ltd',
      amount: '5000.00',
      invoiceAmount: '5000.00',
      warnings: [],
    });

    const ok = await request(app)
      .post(`/api/v1/platform/billing/queue/${item.id}/review`)
      .set(platform())
      .send({ decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('approved');

    const again = await request(app)
      .post(`/api/v1/platform/billing/queue/${item.id}/review`)
      .set(platform())
      .send({ decision: 'reject', reason: 'Changed my mind' });
    expect(again.status).toBe(409);

    const invRes = await request(app)
      .get(`/api/v1/billing/invoices/${item.invoiceId}`)
      .set(bearer(ownerToken));
    expect(invRes.body.invoice.status).toBe('paid');
    const entRes = await request(app).get('/api/v1/billing/entitlements').set(bearer(ownerToken));
    expect(entRes.body.package.code).toBe('starter');
    expect(entRes.body.subscription.status).toBe('active');

    const audit = await t
      .ownerDb('platform_audit_log')
      .where({ entity_id: item.id })
      .pluck('action');
    expect(audit).toContain('platform.payment_approve');
  });

  it('warns about a wrong amount, needs a reason to reject, and puts the invoice back to pending', async () => {
    const inv = await request(app)
      .post('/api/v1/billing/invoices')
      .set(bearer(ownerToken))
      .send({ packageCode: 'growth', billingCycle: 'monthly' });
    const sub = await request(app)
      .post(`/api/v1/billing/invoices/${inv.body.invoice.id}/payments`)
      .set(bearer(ownerToken))
      .send({
        amount: '1500.00',
        bankName: 'HBL',
        transactionReference: 'TXN-REJECT-12345',
        paymentDate: '2026-11-17',
        payerName: 'Kamran Akmal',
      });
    expect(sub.status).toBe(201);
    const id = sub.body.submission.id;

    const queue = await request(app).get('/api/v1/platform/billing/queue').set(platform());
    expect(queue.body.data.find((q) => q.id === id).warnings).toEqual([
      'The amount paid is different from the invoice amount.',
    ]);

    const noReason = await request(app)
      .post(`/api/v1/platform/billing/queue/${id}/review`)
      .set(platform())
      .send({ decision: 'reject' });
    expect(noReason.status).toBe(400);

    const rejected = await request(app)
      .post(`/api/v1/platform/billing/queue/${id}/review`)
      .set(platform())
      .send({ decision: 'reject', reason: 'Amount does not match the invoice.' });
    expect(rejected.body.data.status).toBe('rejected');

    const refreshed = await request(app)
      .get(`/api/v1/billing/invoices/${inv.body.invoice.id}`)
      .set(bearer(ownerToken));
    expect(refreshed.body.invoice.status).toBe('pending');
  });

  describe('review safety rules (security review fixes)', () => {
    const submit = (invoiceId, ref, amount) =>
      request(app)
        .post(`/api/v1/billing/invoices/${invoiceId}/payments`)
        .set(bearer(ownerToken))
        .send({
          amount,
          bankName: 'HBL',
          transactionReference: ref,
          paymentDate: '2026-11-18',
          payerName: 'Kamran Akmal',
        });
    const review = (id, body) =>
      request(app).post(`/api/v1/platform/billing/queue/${id}/review`).set(platform()).send(body);

    it('allows one waiting proof per invoice and resending a refused reference', async () => {
      const inv = await request(app)
        .post('/api/v1/billing/invoices')
        .set(bearer(ownerToken))
        .send({ packageCode: 'growth', billingCycle: 'monthly' });
      const id = inv.body.invoice.id;
      const first = await submit(id, 'TXN-RESEND-1', inv.body.invoice.amount);
      expect(first.status).toBe(201);
      const second = await submit(id, 'TXN-RESEND-2', inv.body.invoice.amount);
      expect(second.status).toBe(409);

      const more = await review(first.body.submission.id, {
        decision: 'need_more_info',
        reason: 'Please attach the bank slip.',
      });
      expect(more.body.data.status).toBe('need_more_info');
      // The company sees the decision in its own activity log.
      const companyLog = await t
        .ownerDb('audit_log')
        .where({ entity_id: first.body.submission.id })
        .pluck('action');
      expect(companyLog).toContain('billing.payment_need_more_info');
      // The same real bank reference can be sent again.
      const again = await submit(id, 'TXN-RESEND-1', inv.body.invoice.amount);
      expect(again.status).toBe(201);
    });

    it('asks to confirm warnings before approving a wrong amount', async () => {
      const inv = await request(app)
        .post('/api/v1/billing/invoices')
        .set(bearer(ownerToken))
        .send({ packageCode: 'enterprise', billingCycle: 'monthly' });
      const sub = await submit(inv.body.invoice.id, 'TXN-SHORT-1', '10.00');
      const plain = await review(sub.body.submission.id, { decision: 'approve' });
      expect(plain.status).toBe(409);
      expect(plain.body.error.code).toBe('WARNINGS_NOT_ACKNOWLEDGED');
      const refused = await t
        .ownerDb('platform_audit_log')
        .where({ entity_id: sub.body.submission.id })
        .pluck('action');
      expect(refused).toContain('platform.payment_review_refused');
      await review(sub.body.submission.id, { decision: 'reject', reason: 'Amount far too low.' });
    });

    it('never approves a cancelled invoice or an older invoice after a newer one is paid', async () => {
      const inv = await request(app)
        .post('/api/v1/billing/invoices')
        .set(bearer(ownerToken))
        .send({ packageCode: 'growth', billingCycle: 'yearly' });
      const sub = await submit(inv.body.invoice.id, 'TXN-CANCEL-1', inv.body.invoice.amount);
      await t
        .ownerDb('billing_invoices')
        .where({ id: inv.body.invoice.id })
        .update({ status: 'cancelled' });
      const res = await review(sub.body.submission.id, { decision: 'approve' });
      expect(res.status).toBe(409);
      await t
        .ownerDb('billing_invoices')
        .where({ id: inv.body.invoice.id })
        .update({ status: 'submitted' });

      // Make another invoice of this company newer and paid: the older one can no longer be approved.
      await t
        .ownerDb('billing_invoices')
        .where({ status: 'paid', tenant_id: ownerTenantId })
        .update({ created_at: t.ownerDb.raw("now() + interval '1 hour'") });
      expect((await review(sub.body.submission.id, { decision: 'approve' })).status).toBe(409);
    });

    it('serializes equivalent transfer references across different invoices', async () => {
      const makeInvoice = () =>
        request(app)
          .post('/api/v1/billing/invoices')
          .set(bearer(ownerToken))
          .send({ packageCode: 'starter', billingCycle: 'monthly' })
          .expect(201);
      const first = await makeInvoice();
      const second = await makeInvoice();
      const results = await Promise.all([
        submit(first.body.invoice.id, 'TXN-CONCURRENT-25', '5000.00'),
        submit(second.body.invoice.id, 'txn-concurrent-25', '5000.00'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
      expect(results.find((r) => r.status === 400).body.error.code).toBe(
        'DUPLICATE_TRANSACTION_REFERENCE',
      );
    });

    it('rejects legacy client-supplied proof paths', async () => {
      const res = await request(app)
        .post('/api/v1/billing/invoices')
        .set(bearer(ownerToken))
        .send({ packageCode: 'starter', billingCycle: 'monthly' })
        .expect(201);
      await request(app)
        .post(`/api/v1/billing/invoices/${res.body.invoice.id}/payments`)
        .set(bearer(ownerToken))
        .send({
          amount: '5000.00',
          bankName: 'Demo Bank',
          transactionReference: 'TXN-PROOF-25',
          paymentDate: '2026-12-07',
          payerName: 'Example Payer',
          proofFilePath: 'unmanaged.txt',
        })
        .expect(400);
    });

    it('gave the approved company a full paid period starting now', async () => {
      const sub = await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: ownerTenantId })
        .first();
      const days = (new Date(sub.current_period_ends_at) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(27);
      expect(days).toBeLessThan(32);
    });
  });
});
