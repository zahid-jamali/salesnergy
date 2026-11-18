import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './api.js';

describe('ApiError', () => {
  it('formats error status, message and code', () => {
    const err = new ApiError(404, { code: 'NOT_FOUND', message: 'Item not found' });
    expect(err.name).toBe('ApiError');
    expect(err.status).toBe(404);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toBe('Item not found');
  });

  it('provides sensible defaults for empty details', () => {
    const err = new ApiError(500);
    expect(err.code).toBe('UNKNOWN');
    expect(err.message).toBe('Something went wrong. Please try again.');
  });
});

describe('createApiClient', () => {
  function makeMockFetch(handlers) {
    return vi.fn(async (url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      const method = init?.method ?? 'GET';
      const handler = handlers.find((h) => h.match(u, method, init));
      if (!handler) {
        throw new Error(`Unhandled mock request: ${method} ${u}`);
      }
      return handler.respond(u, init);
    });
  }

  it('login with 2FA required returns twoFactorRequired and challengeToken without setting accessToken', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/auth/login') && m === 'POST',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            step: 'code',
            challengeToken: 'chal_abc123',
            expiresIn: 300,
          }),
        }),
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    const res = await api.login({ email: 'admin@salesnergy.com', password: 'SecretPassword123' });

    expect(res.twoFactorRequired).toBe(true);
    expect(res.challengeToken).toBe('chal_abc123');
    expect(api.hasAccessToken()).toBe(false);
  });

  it('completeTwoFactor stores accessToken and returns user', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/auth/login/2fa') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          expect(body.challengeToken).toBe('chal_abc123');
          expect(body.code).toBe('123456');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              accessToken: 'plat_access_token_xyz',
              user: { id: 'usr_1', email: 'admin@salesnergy.com', role: 'super_user' },
            }),
          };
        },
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    const res = await api.completeTwoFactor({ challengeToken: 'chal_abc123', code: '123456' });

    expect(res.accessToken).toBe('plat_access_token_xyz');
    expect(res.user.role).toBe('super_user');
    expect(api.hasAccessToken()).toBe(true);
  });

  it('authed request automatically refreshes token on 401 and retries', async () => {
    let callCount = 0;
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/auth/me') && m === 'GET',
        respond: (_u, init) => {
          callCount++;
          if (callCount === 1) {
            return {
              ok: false,
              status: 401,
              json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Token expired' } }),
            };
          }
          expect(init.headers.authorization).toBe('Bearer plat_refreshed_token');
          return {
            ok: true,
            status: 200,
            json: async () => ({ user: { id: 'usr_1', fullName: 'Super Admin' } }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/auth/refresh') && m === 'POST',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            accessToken: 'plat_refreshed_token',
            user: { id: 'usr_1', fullName: 'Super Admin' },
          }),
        }),
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('old_token');

    const me = await api.me();
    expect(me.user.fullName).toBe('Super Admin');
    expect(callCount).toBe(2);
    expect(api.getAccessToken()).toBe('plat_refreshed_token');
  });

  it('authed request calls onSignedOut when refresh fails', async () => {
    const onSignedOut = vi.fn();
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/auth/me') && m === 'GET',
        respond: () => ({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Token expired' } }),
        }),
      },
      {
        match: (url, m) => url.endsWith('/auth/refresh') && m === 'POST',
        respond: () => ({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'SESSION_EXPIRED', message: 'Expired' } }),
        }),
      },
    ]);

    const api = createApiClient({ fetch: mockFetch, onSignedOut });
    api.setAccessToken('old_token');

    await expect(api.me()).rejects.toThrow();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(api.hasAccessToken()).toBe(false);
  });

  it('logout clears accessToken and sends CSRF header', async () => {
    let logoutCalledWithHeader = false;
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/auth/logout') && m === 'POST',
        respond: (_u, init) => {
          if (init.headers['x-requested-with'] === 'salesnergy') {
            logoutCalledWithHeader = true;
          }
          return { ok: true, status: 204 };
        },
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('valid_token');

    await api.logout();
    expect(logoutCalledWithHeader).toBe(true);
    expect(api.hasAccessToken()).toBe(false);
  });

  it('billing methods: getPaymentQueue and reviewPayment', async () => {
    const queueData = [
      {
        id: 'sub_123',
        tenant_name: 'Test Tenant',
        amount_pkr: '15000',
        reference_number: 'TX123456',
        warnings: ['duplicate_reference'],
      },
    ];

    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/billing/queue') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: queueData }),
        }),
      },
      {
        match: (url, m) => url.includes('/billing/queue/sub_123/review') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          expect(body.decision).toBe('approve');
          expect(body.acknowledgeWarnings).toBe(true);
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: { status: 'paid', id: 'sub_123' } }),
          };
        },
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('tok');

    const { queue } = await api.getPaymentQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].reference_number).toBe('TX123456');

    const reviewed = await api.reviewPayment('sub_123', {
      decision: 'approve',
      acknowledgeWarnings: true,
    });
    expect(reviewed.status).toBe('paid');
  });

  it('tenants methods: getTenants, getTenant, updateTenantStatus, updateTenantSubscription', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.includes('/tenants?') && m === 'GET',
        respond: (url) => {
          expect(url).toContain('search=acme');
          expect(url).toContain('status=active');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              tenants: [{ id: 't_1', code: 'acme', name: 'Acme Systems', status: 'active' }],
            }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/tenants/t_1') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({ tenant: { id: 't_1', name: 'Acme Systems' } }),
        }),
      },
      {
        match: (url, m) => url.endsWith('/tenants/t_1/status') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          expect(body.status).toBe('suspended');
          expect(body.reason).toBe('Late payment');
          return {
            ok: true,
            status: 200,
            json: async () => ({ tenant: { id: 't_1', status: 'suspended' } }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/tenants/t_1/subscription') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          expect(body.customLimits.maxUsers).toBe(50);
          return {
            ok: true,
            status: 200,
            json: async () => ({ subscription: { tenant_id: 't_1', max_users: 50 } }),
          };
        },
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('tok');

    const { tenants } = await api.getTenants({ search: 'acme', status: 'active' });
    expect(tenants[0].code).toBe('acme');

    const { tenant } = await api.getTenant('t_1');
    expect(tenant.name).toBe('Acme Systems');

    const updated = await api.updateTenantStatus('t_1', {
      status: 'suspended',
      reason: 'Late payment',
    });
    expect(updated.tenant.status).toBe('suspended');

    const sub = await api.updateTenantSubscription('t_1', {
      customLimits: { maxUsers: 50 },
      reason: 'VIP override',
    });
    expect(sub.subscription.max_users).toBe(50);
  });

  it('packages methods: getPackages, createPackage, updatePackage', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/packages') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({ packages: [{ code: 'growth', name: 'Growth Tier' }] }),
        }),
      },
      {
        match: (url, m) => url.endsWith('/packages') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ package: { ...body, id: 'pkg_new' } }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/packages/growth') && m === 'PUT',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ package: { code: 'growth', ...body } }),
          };
        },
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('tok');

    const { packages } = await api.getPackages();
    expect(packages[0].code).toBe('growth');

    const created = await api.createPackage({ code: 'custom', name: 'Custom Tier' });
    expect(created.package.code).toBe('custom');

    const updated = await api.updatePackage('growth', { name: 'Growth Plus' });
    expect(updated.package.name).toBe('Growth Plus');
  });

  it('platform users methods: getPlatformUsers, createPlatformUser, updatePlatformUser, resetPlatformUser2fa', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/users') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({ users: [{ id: 'u_1', email: 'bill@salesnergy.com' }] }),
        }),
      },
      {
        match: (url, m) => url.endsWith('/users') && m === 'POST',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              user: { id: 'u_2', email: body.email, role: 'platform_manager' },
              totpSecret: 'JBSWY3DPEHPK3PXP',
            }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/users/u_1') && m === 'PATCH',
        respond: (_u, init) => {
          const body = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ user: { id: 'u_1', status: body.status } }),
          };
        },
      },
      {
        match: (url, m) => url.endsWith('/users/u_1/reset-2fa') && m === 'POST',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({ user: { id: 'u_1', two_factor_enabled_at: null } }),
        }),
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('tok');

    const { users } = await api.getPlatformUsers();
    expect(users[0].email).toBe('bill@salesnergy.com');

    const created = await api.createPlatformUser({
      email: 'new@salesnergy.com',
      fullName: 'New User',
      presets: ['billing'],
    });
    expect(created.user.role).toBe('platform_manager');
    expect(created.totpSecret).toBe('JBSWY3DPEHPK3PXP');

    const updated = await api.updatePlatformUser('u_1', { status: 'disabled' });
    expect(updated.user.status).toBe('disabled');

    const reset = await api.resetPlatformUser2fa('u_1');
    expect(reset.user.two_factor_enabled_at).toBeNull();
  });

  it('support & diagnostics methods: getSupportSessions and getTenantDiagnostics', async () => {
    const mockFetch = makeMockFetch([
      {
        match: (url, m) => url.endsWith('/support/sessions') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            sessions: [{ id: 'sess_1', tenant_name: 'Acme', granted_by: 'Owner' }],
          }),
        }),
      },
      {
        match: (url, m) => url.endsWith('/support/diagnostics/t_123') && m === 'GET',
        respond: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            diagnostics: { tenant_id: 't_123', status: 'healthy', db_connections: 4 },
          }),
        }),
      },
    ]);

    const api = createApiClient({ fetch: mockFetch });
    api.setAccessToken('tok');

    const { sessions } = await api.getSupportSessions();
    expect(sessions[0].tenant_name).toBe('Acme');

    const { diagnostics } = await api.getTenantDiagnostics('t_123');
    expect(diagnostics.status).toBe('healthy');
  });

  it('network failure throws friendly ApiError with code NETWORK', async () => {
    const mockFetch = vi.fn(async () => {
      throw new Error('Connection failed');
    });
    const api = createApiClient({ fetch: mockFetch });

    await expect(api.login({ email: 'a@b.com', password: '123' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'NETWORK',
    });
  });
});
