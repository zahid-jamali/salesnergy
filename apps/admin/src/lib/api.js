// @ts-check
// API client for the Salesnergy platform admin portal.
// - Tokens are in-memory only (audience 'platform'), never in localStorage.
// - The refresh cookie sn_prt is scoped to /api/v1/platform/auth.
// - On 401 the client refreshes once and retries. Parallel requests share one refresh promise.

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {{ code?: string, message?: string, details?: unknown }} [body]
   */
  constructor(status, body = {}) {
    super(body.message ?? 'Something went wrong. Please try again.');
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code ?? (status === 0 ? 'NETWORK' : 'UNKNOWN');
    this.details = body.details;
  }
}

const CSRF_HEADER = { 'x-requested-with': 'salesnergy' };

/**
 * @param {{
 *   fetch?: typeof fetch,
 *   baseUrl?: string,
 *   onSignedOut?: () => void,
 *   wait?: (ms: number) => Promise<void>
 * }} [options]
 */
export function createApiClient({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  baseUrl = '/api/v1/platform',
  onSignedOut = () => {},
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  /** @type {string | null} */
  let accessToken = null;
  /** @type {Promise<any> | null} */
  let refreshing = null;

  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {Record<string, string>} [extraHeaders]
   */
  async function send(method, path, body, extraHeaders = {}) {
    /** @type {Record<string, string>} */
    const headers = { accept: 'application/json', ...extraHeaders };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;

    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, {
        message: 'Cannot reach Salesnergy. Check your internet connection and try again.',
      });
    }

    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? data);
    return data;
  }

  /** Uses the sn_prt cookie to acquire a new platform access token. */
  function refresh() {
    refreshing ??= (async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await send('POST', '/auth/refresh', undefined, CSRF_HEADER);
          accessToken = data.accessToken;
          return data.user;
        } catch (err) {
          if (err instanceof ApiError && err.code === 'REFRESH_RACE' && attempt === 0) {
            await wait(300);
            continue;
          }
          accessToken = null;
          if (err instanceof ApiError && err.status === 401) return null;
          throw err;
        }
      }
      return null;
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   */
  async function authed(method, path, body) {
    try {
      return await send(method, path, body);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 401) throw err;
      const user = await refresh();
      if (!user) {
        onSignedOut();
        throw err;
      }
      return send(method, path, body);
    }
  }

  return {
    refresh,
    /**
     * @param {{ email: string, password: string }} input
     * @returns {Promise<{ twoFactorRequired?: boolean, challengeToken?: string, accessToken?: string, user?: any }>}
     */
    async login(input) {
      const data = await send('POST', '/auth/login', input);
      if (data.step === 'code' || data.twoFactorRequired) {
        return {
          twoFactorRequired: true,
          challengeToken: data.challengeToken,
          expiresIn: data.expiresIn,
        };
      }
      if (data.accessToken) {
        accessToken = data.accessToken;
      }
      return data;
    },
    /**
     * @param {{ challengeToken: string, code: string, isRecoveryCode?: boolean }} input
     * @returns {Promise<{ accessToken: string, user: any }>}
     */
    async completeTwoFactor(input) {
      const data = await send('POST', '/auth/login/2fa', {
        challengeToken: input.challengeToken,
        code: input.code,
      });
      accessToken = data.accessToken;
      return { accessToken: data.accessToken, user: data.user };
    },
    /** @returns {Promise<{ user: any }>} */
    async me() {
      const data = await authed('GET', '/auth/me');
      return { user: data.user };
    },
    async logout() {
      try {
        await send('POST', '/auth/logout', undefined, CSRF_HEADER);
      } finally {
        accessToken = null;
      }
    },
    async logoutAll() {
      try {
        await authed('POST', '/auth/logout-all');
      } finally {
        accessToken = null;
      }
    },

    // Billing / Payment Review Queue
    /** @returns {Promise<{ queue: any[] }>} */
    async getPaymentQueue() {
      const data = await authed('GET', '/billing/queue');
      return { queue: data?.data ?? data?.queue ?? [] };
    },
    /**
     * @param {string} submissionId
     * @param {{ decision: 'approve' | 'reject' | 'need_more_info', reason?: string, acknowledgeWarnings?: boolean }} input
     */
    async reviewPayment(submissionId, input) {
      const data = await authed(
        'POST',
        `/billing/queue/${encodeURIComponent(submissionId)}/review`,
        input,
      );
      return data?.data ?? data;
    },

    // Tenants Management
    /**
     * @param {{ search?: string, status?: string }} [filters]
     * @returns {Promise<{ tenants: any[] }>}
     */
    async getTenants({ search, status } = {}) {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (status && status !== 'all') params.set('status', status);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const data = await authed('GET', `/tenants${qs}`);
      return { tenants: data?.tenants ?? data?.data ?? [] };
    },
    /**
     * @param {string} id
     * @returns {Promise<{ tenant: any }>}
     */
    async getTenant(id) {
      const data = await authed('GET', `/tenants/${encodeURIComponent(id)}`);
      return { tenant: data?.tenant ?? data?.data ?? data };
    },
    /**
     * @param {string} id
     * @param {{ status: 'active' | 'suspended', reason: string }} input
     */
    async updateTenantStatus(id, input) {
      const data = await authed('POST', `/tenants/${encodeURIComponent(id)}/status`, input);
      return { tenant: data?.tenant ?? data?.data ?? data };
    },
    /**
     * @param {string} id
     * @param {{ customLimits?: Record<string, any>, customFeatures?: string[], reason: string }} input
     */
    async updateTenantSubscription(id, input) {
      const data = await authed('POST', `/tenants/${encodeURIComponent(id)}/subscription`, input);
      return { subscription: data?.subscription ?? data?.data ?? data };
    },

    // Packages Catalog
    /** @returns {Promise<{ packages: any[] }>} */
    async getPackages() {
      const data = await authed('GET', '/packages');
      return { packages: data?.packages ?? data?.data ?? [] };
    },
    /** @param {any} data */
    async createPackage(data) {
      const res = await authed('POST', '/packages', data);
      return { package: res?.package ?? res?.data ?? res };
    },
    /**
     * @param {string} code
     * @param {any} data
     */
    async updatePackage(code, data) {
      const res = await authed('PUT', `/packages/${encodeURIComponent(code)}`, data);
      return { package: res?.package ?? res?.data ?? res };
    },

    // Platform Users & Team
    /** @returns {Promise<{ users: any[] }>} */
    async getPlatformUsers() {
      const data = await authed('GET', '/users');
      return { users: data?.users ?? data?.data ?? [] };
    },
    /** @param {{ email: string, fullName: string, password?: string, presets?: string[] }} data */
    async createPlatformUser(data) {
      const res = await authed('POST', '/users', data);
      return {
        user: res?.user ?? res?.data ?? res,
        totpSecret: res?.totpSecret,
      };
    },
    /**
     * @param {string} id
     * @param {any} data
     */
    async updatePlatformUser(id, data) {
      const res = await authed('PATCH', `/users/${encodeURIComponent(id)}`, data);
      return { user: res?.user ?? res?.data ?? res };
    },
    /** @param {string} id */
    async resetPlatformUser2fa(id) {
      const res = await authed('POST', `/users/${encodeURIComponent(id)}/reset-2fa`);
      return { user: res?.user ?? res?.data ?? res };
    },

    // Consented Support & Diagnostics
    /** @returns {Promise<{ sessions: any[] }>} */
    async getSupportSessions() {
      const data = await authed('GET', '/support/sessions');
      return { sessions: data?.sessions ?? data?.data ?? [] };
    },
    /** @param {string} tenantId */
    async getTenantDiagnostics(tenantId) {
      const data = await authed('GET', `/support/diagnostics/${encodeURIComponent(tenantId)}`);
      return { diagnostics: data?.diagnostics ?? data?.data ?? data };
    },

    // Utilities / test helpers
    hasAccessToken: () => accessToken !== null,
    setAccessToken: (/** @type {string | null} */ token) => {
      accessToken = token;
    },
    getAccessToken: () => accessToken,
  };
}

/** @typedef {ReturnType<typeof createApiClient>} PlatformApiClient */
