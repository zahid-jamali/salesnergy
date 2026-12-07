import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './api.js';

/** Builds a fake fetch from a list of [status, body] responses, recording each request. */
function fakeFetch(responses) {
  const calls = [];
  const fn = vi.fn(async (url, init) => {
    calls.push({ url, ...init, headers: { ...init.headers } });
    const [status, body] = responses.shift();
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      blob: async () => body,
    };
  });
  return { fn, calls };
}

const user = { id: 'u1', fullName: 'Ali' };

describe('api client', () => {
  it('keeps the access token in memory after login and sends it as a bearer token', async () => {
    const { fn, calls } = fakeFetch([
      [200, { twoFactorRequired: false, accessToken: 'AT1', user }],
      [200, { user }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });
    await api.me();
    expect(calls[1].headers.authorization).toBe('Bearer AT1');
    expect(calls[1].credentials).toBe('same-origin');
  });

  it('does not keep a token when a 2FA code is still needed', async () => {
    const { fn } = fakeFetch([[200, { twoFactorRequired: true, challengeToken: 'C' }]]);
    const api = createApiClient({ fetch: fn });
    const r = await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });
    expect(r.twoFactorRequired).toBe(true);
    expect(api.hasAccessToken()).toBe(false);
  });

  it('refreshes once on 401 and repeats the request', async () => {
    const { fn, calls } = fakeFetch([
      [401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }],
      [200, { accessToken: 'AT2', user }],
      [200, { user }],
    ]);
    const api = createApiClient({ fetch: fn });
    expect(await api.me()).toEqual({ user });
    expect(calls[1].url).toBe('/api/v1/auth/refresh');
    expect(calls[1].headers['x-requested-with']).toBe('salesnergy');
    expect(calls[2].headers.authorization).toBe('Bearer AT2');
  });

  it('signs out when the refresh is refused', async () => {
    const onSignedOut = vi.fn();
    const { fn } = fakeFetch([
      [401, { error: { code: 'UNAUTHENTICATED' } }],
      [401, { error: { code: 'SESSION_EXPIRED' } }],
    ]);
    const api = createApiClient({ fetch: fn, onSignedOut });
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it('reuses the journal idempotency key when retrying after authentication refresh', async () => {
    const { fn, calls } = fakeFetch([
      [401, {}],
      [200, { accessToken: 'AT2', user }],
      [201, { data: { id: 'posted-journal' } }],
    ]);
    const api = createApiClient({ fetch: fn });
    const body = { date: '2026-12-07', memo: 'Opening balances', lines: [] };
    await api.createJournal(body, 'journal-fixture-key');
    expect(calls[0].headers['Idempotency-Key']).toBe('journal-fixture-key');
    expect(calls[2].headers['Idempotency-Key']).toBe('journal-fixture-key');
    expect(calls[2].body).toBe(calls[0].body);
  });

  it('shares one refresh between parallel requests', async () => {
    const { fn, calls } = fakeFetch([
      [401, {}],
      [401, {}],
      [200, { accessToken: 'AT3', user }],
      [200, { a: 1 }],
      [200, { b: 2 }],
    ]);
    const api = createApiClient({ fetch: fn });
    await Promise.all([api.me(), api.sessions()]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('retries the refresh once when another tab refreshed at the same time', async () => {
    const { fn } = fakeFetch([
      [409, { error: { code: 'REFRESH_RACE' } }],
      [200, { accessToken: 'AT4', user }],
    ]);
    const api = createApiClient({ fetch: fn, wait: async () => {} });
    expect(await api.refresh()).toEqual(user);
    expect(api.hasAccessToken()).toBe(true);
  });

  it('turns server errors into plain messages and network failures into a friendly one', async () => {
    const { fn } = fakeFetch([
      [400, { error: { code: 'WEAK_PASSWORD', message: 'Use at least 10 characters.' } }],
    ]);
    const api = createApiClient({ fetch: fn });
    await expect(api.resetPassword({ token: 't', newPassword: 'x' })).rejects.toMatchObject({
      code: 'WEAK_PASSWORD',
      message: 'Use at least 10 characters.',
    });
    const offline = createApiClient({
      fetch: async () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await expect(offline.me()).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('forgets the access token on logout even if the request fails', async () => {
    const { fn } = fakeFetch([
      [200, { twoFactorRequired: false, accessToken: 'AT5', user }],
      [500, {}],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });
    await api.logout().catch(() => {});
    expect(api.hasAccessToken()).toBe(false);
  });

  it('keeps the access token after signup and calls verification routes', async () => {
    const { fn, calls } = fakeFetch([
      [201, { accessToken: 'AT_SIGNUP', user: { ...user, emailVerified: false } }],
      [200, { user: { ...user, emailVerified: true } }],
      [200, { user: { ...user, emailVerified: true, phoneVerified: true } }],
    ]);
    const api = createApiClient({ fetch: fn });
    const signupRes = await api.signup({
      fullName: 'New User',
      email: 'new@user.test',
      phone: '0300 1234567',
      password: 'SafePassword123!',
      acceptTerms: true,
    });
    expect(signupRes.accessToken).toBe('AT_SIGNUP');
    expect(api.hasAccessToken()).toBe(true);

    const emailRes = await api.verifyEmail({ code: '123456' });
    expect(emailRes.user.emailVerified).toBe(true);
    expect(calls[1].url).toBe('/api/v1/auth/verify/email');
    expect(calls[1].headers.authorization).toBe('Bearer AT_SIGNUP');

    const phoneRes = await api.verifyPhone({ code: '654321' });
    expect(phoneRes.user.phoneVerified).toBe(true);
    expect(calls[2].url).toBe('/api/v1/auth/verify/phone');
    expect(calls[2].headers.authorization).toBe('Bearer AT_SIGNUP');
  });

  it('handles onboarding endpoints (get, save step, finish)', async () => {
    const { fn, calls } = fakeFetch([
      [200, { twoFactorRequired: false, accessToken: 'AT_ONBOARDING', user }],
      [200, { currentStep: 1, maxCompletedStep: 0, steps: {} }],
      [200, { currentStep: 2, maxCompletedStep: 1, steps: { 1: { legalName: 'Acme Corp' } } }],
      [200, { status: 'active', message: 'Company setup complete.' }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });

    const progress = await api.getOnboardingProgress();
    expect(progress.currentStep).toBe(1);
    expect(calls[1].url).toBe('/api/v1/onboarding');
    expect(calls[1].headers.authorization).toBe('Bearer AT_ONBOARDING');

    const stepRes = await api.saveOnboardingStep(1, { legalName: 'Acme Corp' });
    expect(stepRes.currentStep).toBe(2);
    expect(calls[2].url).toBe('/api/v1/onboarding/step/1');
    expect(calls[2].method).toBe('PUT');

    const finishRes = await api.finishOnboarding();
    expect(finishRes.status).toBe('active');
    expect(calls[3].url).toBe('/api/v1/onboarding/finish');
    expect(calls[3].method).toBe('POST');
  });

  it('handles packages and entitlements endpoints', async () => {
    const { fn, calls } = fakeFetch([
      [200, { packages: [{ code: 'free' }] }],
      [200, { twoFactorRequired: false, accessToken: 'AT_ENT', user }],
      [200, { package: { code: 'starter' }, limits: { maxUsers: 5 } }],
      [200, { subscription: { status: 'active' } }],
    ]);
    const api = createApiClient({ fetch: fn });

    const pkgsRes = await api.getPackages();
    expect(pkgsRes.packages).toEqual([{ code: 'free' }]);
    expect(calls[0].url).toBe('/api/v1/packages');

    await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });

    const entRes = await api.getEntitlements();
    expect(entRes.package.code).toBe('starter');
    expect(calls[2].url).toBe('/api/v1/billing/entitlements');
    expect(calls[2].headers.authorization).toBe('Bearer AT_ENT');

    const subRes = await api.getSubscription();
    expect(subRes.subscription.status).toBe('active');
    expect(calls[3].url).toBe('/api/v1/billing/subscription');
  });

  it('handles bank transfer billing endpoints (bank accounts, invoices, payment proof)', async () => {
    const { fn, calls } = fakeFetch([
      [200, { twoFactorRequired: false, accessToken: 'AT_BILLING', user }],
      [200, { bankAccounts: [{ id: 'b1', bankName: 'Meezan Bank' }] }],
      [201, { invoice: { id: 'inv1', invoiceNumber: 'SN-000001' } }],
      [200, { invoices: [{ id: 'inv1' }] }],
      [200, { invoice: { id: 'inv1' } }],
      [201, { submission: { id: 'sub1', status: 'pending' } }],
      [200, { submissions: [{ id: 'sub1' }] }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.login({ companyCode: 'AAAA', identifier: 'a@b.c', password: 'x' });

    const bankRes = await api.getPlatformBankAccounts();
    expect(bankRes.bankAccounts).toHaveLength(1);
    expect(calls[1].url).toBe('/api/v1/billing/bank-accounts');
    expect(calls[1].headers.authorization).toBe('Bearer AT_BILLING');

    const invCreateRes = await api.createInvoice({ packageCode: 'growth', billingCycle: 'yearly' });
    expect(invCreateRes.invoice.invoiceNumber).toBe('SN-000001');
    expect(calls[2].url).toBe('/api/v1/billing/invoices');
    expect(calls[2].method).toBe('POST');

    const invsRes = await api.getInvoices();
    expect(invsRes.invoices).toHaveLength(1);
    expect(calls[3].url).toBe('/api/v1/billing/invoices');

    const invRes = await api.getInvoice('inv1');
    expect(invRes.invoice.id).toBe('inv1');
    expect(calls[4].url).toBe('/api/v1/billing/invoices/inv1');

    const proofRes = await api.submitPaymentProof('inv1', {
      bankAccountId: 'b1',
      transactionReference: 'TX12345',
      paymentDate: '2026-11-17',
      amount: 120000,
    });
    expect(proofRes.submission.status).toBe('pending');
    expect(calls[5].url).toBe('/api/v1/billing/invoices/inv1/payments');
    expect(calls[5].method).toBe('POST');

    const subsRes = await api.getPaymentSubmissions();
    expect(subsRes.submissions).toHaveLength(1);
    expect(calls[6].url).toBe('/api/v1/billing/payments');
  });
});

describe('settings api', () => {
  it('calls company settings and numbering endpoints', async () => {
    const { fn, calls } = fakeFetch([
      [200, { data: { company: { legalName: 'Apex' } } }],
      [200, { data: { company: { legalName: 'Apex Ltd' } } }],
      [200, { data: { series: [] } }],
      [200, { data: { series: [{ docType: 'invoice', prefix: 'INV', padding: 4 }] } }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.getCompanySettings();
    expect(calls[0].url).toBe('/api/v1/settings/company');
    expect(calls[0].method).toBe('GET');

    await api.updateCompanySettings({ legalName: 'Apex Ltd', version: 1 });
    expect(calls[1].url).toBe('/api/v1/settings/company');
    expect(calls[1].method).toBe('PUT');

    await api.getNumberSeries();
    expect(calls[2].url).toBe('/api/v1/settings/numbering');

    await api.updateNumberSeries([{ docType: 'invoice', prefix: 'INV', padding: 4 }]);
    expect(calls[3].url).toBe('/api/v1/settings/numbering');
    expect(calls[3].method).toBe('PUT');
  });

  it('calls document templates and ui config endpoints', async () => {
    const { fn, calls } = fakeFetch([
      [200, { data: { templates: [] } }],
      [200, { data: { template: { headerTitle: 'INV' }, version: 1 } }],
      [200, { data: { template: { headerTitle: 'INVOICE' }, version: 2 } }],
      [200, { data: { template: null, version: 3 } }],
      [200, { data: { company: null, version: 1 } }],
      [200, { data: { company: { textSize: 'large' }, version: 2 } }],
      [200, { data: { company: null, version: 3 } }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.getDocumentTemplates();
    expect(calls[0].url).toBe('/api/v1/settings/documents');

    await api.getDocumentTemplate('invoice');
    expect(calls[1].url).toBe('/api/v1/settings/documents/invoice');

    await api.saveDocumentTemplate('invoice', { headerTitle: 'INVOICE' }, 1);
    expect(calls[2].url).toBe('/api/v1/settings/documents/invoice');
    expect(calls[2].method).toBe('PUT');

    await api.resetDocumentTemplate('invoice', 2);
    expect(calls[3].url).toBe('/api/v1/settings/documents/invoice');
    expect(calls[3].method).toBe('DELETE');

    await api.getCompanyUiConfig();
    expect(calls[4].url).toBe('/api/v1/ui-config');

    await api.saveCompanyUiConfig({ textSize: 'large' }, 1);
    expect(calls[5].url).toBe('/api/v1/ui-config/company');
    expect(calls[5].method).toBe('PUT');

    await api.resetCompanyUiConfig(2);
    expect(calls[6].url).toBe('/api/v1/ui-config/company');
    expect(calls[6].method).toBe('DELETE');
  });

  it('manages team users, roles, position, and seat usage (goal 12)', async () => {
    const { fn, calls } = fakeFetch([
      [200, { data: { usedSeats: 2, maxUsers: 5, availableSeats: 3 } }],
      [200, { data: [{ id: 'u1', fullName: 'Ali' }] }],
      [200, { data: { id: 'u2', fullName: 'Bilal' } }],
      [201, { data: { id: 'u3', fullName: 'Hamza' } }],
      [200, { data: { id: 'u3', fullName: 'Hamza Tariq' } }],
      [200, { data: { id: 'u3', status: 'disabled' } }],
      [200, { data: { id: 'u3', roleIds: ['r1'] } }],
      [200, { data: { id: 'u3', levelId: 'l1' } }],
      [200, { data: [{ id: 'r1', name: 'Manager' }] }],
      [200, { data: { levels: [], departments: [] } }],
    ]);
    const api = createApiClient({ fetch: fn });

    await api.getSeatUsage();
    expect(calls[0].url).toBe('/api/v1/users/seats');

    await api.getUsers();
    expect(calls[1].url).toBe('/api/v1/users');

    await api.getUser('u2');
    expect(calls[2].url).toBe('/api/v1/users/u2');

    await api.inviteUser({ fullName: 'Hamza', email: 'hamza@example.test' });
    expect(calls[3].url).toBe('/api/v1/users');
    expect(calls[3].method).toBe('POST');
    expect(JSON.parse(calls[3].body)).not.toHaveProperty('password');

    await api.updateUser('u3', { fullName: 'Hamza Tariq' });
    expect(calls[4].url).toBe('/api/v1/users/u3');
    expect(calls[4].method).toBe('PATCH');

    await api.setUserStatus('u3', 'disabled');
    expect(calls[5].url).toBe('/api/v1/users/u3/status');
    expect(calls[5].method).toBe('PATCH');

    await api.setUserRoles('u3', ['r1']);
    expect(calls[6].url).toBe('/api/v1/users/u3/roles');
    expect(calls[6].method).toBe('PUT');

    await api.setUserPosition('u3', { levelId: 'l1' });
    expect(calls[7].url).toBe('/api/v1/users/u3/position');
    expect(calls[7].method).toBe('PATCH');

    await api.getRoles();
    expect(calls[8].url).toBe('/api/v1/roles');

    await api.getHierarchy();
    expect(calls[9].url).toBe('/api/v1/hierarchy');
  });

  it('sends, re-sends and cancels invitations, and accepts one without a login', async () => {
    const { fn, calls } = fakeFetch([
      [204, null],
      [204, null],
      [200, { data: { companyCode: 'AB12', email: 'sara@example.test' } }],
    ]);
    const api = createApiClient({ fetch: fn });
    await api.resendInvitation('u3');
    expect(calls[0]).toMatchObject({ url: '/api/v1/users/u3/invitation', method: 'POST' });
    await api.cancelInvitation('u3');
    expect(calls[1]).toMatchObject({ url: '/api/v1/users/u3/invitation', method: 'DELETE' });
    const res = await api.acceptInvitation({ token: 't'.repeat(20), password: 'x' });
    expect(calls[2]).toMatchObject({ url: '/api/v1/invitations/accept', method: 'POST' });
    expect(calls[2].headers.authorization).toBeUndefined();
    expect(res.data.companyCode).toBe('AB12');
  });
});

describe('file upload', () => {
  it('sends multipart with the token and the record it belongs to', async () => {
    const { fn, calls } = fakeFetch([[201, { file: { id: 'f1' } }]]);
    const api = createApiClient({ fetch: fn });
    const res = await api.uploadFile(new File(['hello'], 'quote.pdf'), {
      module: 'deal',
      recordId: 'd1',
    });
    expect(res.file.id).toBe('f1');
    expect(calls[0]).toMatchObject({ url: '/api/v1/files/upload', method: 'POST' });
    expect(calls[0].body.get('module')).toBe('deal');
    expect(calls[0].body.get('file').name).toBe('quote.pdf');
    expect(calls[0].headers['content-type']).toBeUndefined();
  });
});

describe('private files', () => {
  it('downloads with the access token and refreshes once when it expired', async () => {
    const { fn, calls } = fakeFetch([
      [401, {}],
      [200, { accessToken: 'AT9', user }],
      [200, 'LOGO-BYTES'],
    ]);
    const api = createApiClient({ fetch: fn });
    expect(await api.fileBlob('f1')).toBe('LOGO-BYTES');
    expect(calls[0].url).toBe('/api/v1/files/f1/download');
    expect(calls[2].headers.authorization).toBe('Bearer AT9');
  });
});
