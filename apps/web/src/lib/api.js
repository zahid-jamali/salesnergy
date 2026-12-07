// Small API client for the company portal.
// - The access token lives only in memory (never localStorage), so a script injected into the page cannot
//   read it from storage. The refresh token is an httpOnly cookie the browser sends to /api/v1/auth only.
// - On a 401 the client refreshes once and repeats the request. Parallel 401s share one refresh.

import { DASHBOARD_QUERY } from '@salesnergy/shared';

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
 * Query string from the set values only (empty ones are left out).
 * @param {Record<string, string | number | undefined | null>} [query]
 */
export function toQuery(query = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * @param {{ fetch?: typeof fetch, baseUrl?: string, onSignedOut?: () => void, wait?: (ms: number) => Promise<void> }} [options]
 */
export function createApiClient({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  baseUrl = '/api/v1',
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
    const file = body instanceof Blob;
    if (body !== undefined)
      headers['content-type'] = file ? 'application/octet-stream' : 'application/json';
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    let res;
    try {
      const target =
        path === '/graphql'
          ? `${baseUrl.replace(/\/api\/v1\/?$/, '')}/graphql`
          : `${baseUrl}${path}`;
      res = await fetchFn(target, {
        method,
        headers,
        body: file ? body : body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, {
        message: 'Cannot reach Salesnergy. Check your internet connection and try again.',
      });
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error);
    return data;
  }

  /** Uses the cookie to get a new access token. Resolves with the user, or null when signed out. */
  function refresh() {
    refreshing ??= (async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await send('POST', '/auth/refresh', undefined, CSRF_HEADER);
          accessToken = data.accessToken;
          return data.user;
        } catch (err) {
          // Another tab refreshed at the same moment and the browser now has the new cookie: try again.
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
   * Request that needs a signed-in user.
   * @param {string} method @param {string} path @param {unknown} [body]
   * @param {Record<string, string>} [headers]
   */
  async function authed(method, path, body, headers) {
    try {
      return await send(method, path, body, headers);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 401) throw err;
      const user = await refresh();
      if (!user) {
        onSignedOut();
        throw err;
      }
      return send(method, path, body, headers);
    }
  }

  /**
   * Downloads a file the signed-in user may see, as a Blob (for example the company logo).
   * @param {string} path
   */
  async function authedBlob(path) {
    const get = () =>
      fetchFn(`${baseUrl}${path}`, {
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
        credentials: 'same-origin',
      });
    let res = await get();
    if (res.status === 401 && (await refresh())) res = await get();
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new ApiError(res.status, payload.error);
    }
    return res.blob();
  }

  /**
   * Uploads one file (multipart) with the access token, refreshing it once if it expired.
   * @param {Blob & { name?: string }} file
   * @param {Record<string, string>} [fields] for example { module: 'deal', recordId }
   */
  async function authedUpload(file, fields = {}) {
    return authedForm('/files/upload', file, fields);
  }

  /**
   * Posts one file plus fields (multipart) to a path, refreshing the access token once if it expired.
   * @param {string} path @param {Blob & { name?: string }} file @param {Record<string, string>} [fields]
   */
  async function authedForm(path, file, fields = {}) {
    const post = () => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      form.append('file', file, file.name ?? 'file');
      return fetchFn(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        },
        body: form,
        credentials: 'same-origin',
      });
    };
    let res;
    try {
      res = await post();
      if (res.status === 401 && (await refresh())) res = await post();
    } catch {
      throw new ApiError(0, {
        message: 'Cannot reach Salesnergy. Check your internet connection and try again.',
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error);
    return data;
  }

  return {
    refresh,
    /** @param {{ companyCode: string, identifier: string, password: string }} input */
    async login(input) {
      const data = await send('POST', '/auth/login', input);
      if (!data.twoFactorRequired) accessToken = data.accessToken;
      return data;
    },
    /** @param {any} input */
    async signup(input) {
      const data = await send('POST', '/auth/signup', input);
      if (data.accessToken) accessToken = data.accessToken;
      return data;
    },
    /** @param {{ code: string }} input */
    verifyEmail: (input) => authed('POST', '/auth/verify/email', input),
    /** @param {{ token: string }} input */
    verifyEmailToken: (input) => authed('POST', '/auth/verify/email-token', input),
    /** @param {{ code: string }} input */
    verifyPhone: (input) => authed('POST', '/auth/verify/phone', input),
    resendEmailCode: () => authed('POST', '/auth/verify/resend-email'),
    resendPhoneCode: () => authed('POST', '/auth/verify/resend-phone'),
    /** @param {{ challengeToken: string, code: string }} input */
    async completeTwoFactor(input) {
      const data = await send('POST', '/auth/login/2fa', input);
      accessToken = data.accessToken;
      return data;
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
    /** @param {{ companyCode: string, email: string }} input */
    forgotPassword: (input) => send('POST', '/auth/password/forgot', input),
    /** @param {{ token: string, newPassword: string }} input */
    resetPassword: (input) => send('POST', '/auth/password/reset', input),
    /** Public: the invited person sets their password. @param {{ token: string, password: string }} input */
    acceptInvitation: (input) => send('POST', '/invitations/accept', input),
    me: () => authed('GET', '/auth/me'),
    sessions: () => authed('GET', '/auth/sessions'),
    /** @param {string} id */
    endSession: (id) => authed('DELETE', `/auth/sessions/${encodeURIComponent(id)}`),
    /** @param {{ currentPassword: string, newPassword: string }} input */
    changePassword: (input) => authed('POST', '/auth/password/change', input),
    /** @param {{ password: string }} input */
    startTwoFactor: (input) => authed('POST', '/auth/2fa/setup', input),
    /** @param {{ code: string }} input */
    enableTwoFactor: (input) => authed('POST', '/auth/2fa/enable', input),
    /** @param {{ password: string, code: string }} input */
    disableTwoFactor: (input) => authed('POST', '/auth/2fa/disable', input),
    getOnboardingProgress: () => authed('GET', '/onboarding'),
    /** @param {number} stepNumber @param {unknown} data */
    saveOnboardingStep: (stepNumber, data) => authed('PUT', `/onboarding/step/${stepNumber}`, data),
    finishOnboarding: () => authed('POST', '/onboarding/finish'),
    getPackages: () => send('GET', '/packages'),
    getEntitlements: () => authed('GET', '/billing/entitlements'),
    getSubscription: () => authed('GET', '/billing/subscription'),
    getPlatformBankAccounts: () => authed('GET', '/billing/bank-accounts'),
    /** @param {{ packageCode: string, billingCycle: 'monthly' | 'yearly' }} data */
    createInvoice: (data) => authed('POST', '/billing/invoices', data),
    getInvoices: () => authed('GET', '/billing/invoices'),
    /** @param {string} id */
    getInvoice: (id) => authed('GET', `/billing/invoices/${encodeURIComponent(id)}`),
    /** @param {string} invoiceId @param {any} data */
    submitPaymentProof: (invoiceId, data) =>
      authed('POST', `/billing/invoices/${encodeURIComponent(invoiceId)}/payments`, data),
    getPaymentSubmissions: () => authed('GET', '/billing/payments'),
    /** For tests. */
    uiConfig: () => authed('GET', '/ui-config/me'),
    /** @param {string} docType @param {object} [template] unsaved draft to preview */
    documentPreview: (docType, template) =>
      authed(
        'POST',
        `/settings/documents/${encodeURIComponent(docType)}/preview`,
        template ? { template } : {},
      ),
    /** @param {{ textSize?: 'normal' | 'large', density?: 'comfortable' | 'compact' }} input */
    saveMyUiConfig: (input) => authed('PUT', '/ui-config/me', input),
    /** @param {string} fileId */
    fileBlob: (fileId) => authedBlob(`/files/${encodeURIComponent(fileId)}/download`),
    getCompanySettings: () => authed('GET', '/settings/company'),
    /** @param {object} data */
    updateCompanySettings: (data) => authed('PUT', '/settings/company', data),
    getNumberSeries: () => authed('GET', '/settings/numbering'),
    /** @param {Array<{ docType: string, prefix: string, padding: number }>} series */
    updateNumberSeries: (series) => authed('PUT', '/settings/numbering', { series }),
    getDocumentTemplates: () => authed('GET', '/settings/documents'),
    /** @param {string} docType */
    getDocumentTemplate: (docType) =>
      authed('GET', `/settings/documents/${encodeURIComponent(docType)}`),
    /** @param {string} docType @param {object} template @param {number} version */
    saveDocumentTemplate: (docType, template, version) =>
      authed('PUT', `/settings/documents/${encodeURIComponent(docType)}`, { template, version }),
    /** @param {string} docType @param {number} version */
    resetDocumentTemplate: (docType, version) =>
      authed('DELETE', `/settings/documents/${encodeURIComponent(docType)}`, { version }),
    getCompanyUiConfig: () => authed('GET', '/ui-config'),
    saveRoleUiConfig: (id, config, version) =>
      authed('PUT', `/ui-config/roles/${encodeURIComponent(id)}`, { config, version }),
    /** @param {object} config @param {number} version */
    saveCompanyUiConfig: (config, version) =>
      authed('PUT', '/ui-config/company', { config, version }),
    /** @param {number} version */
    resetCompanyUiConfig: (version) => authed('DELETE', '/ui-config/company', { version }),
    getUsers: () => authed('GET', '/users'),
    /** @param {string} id */
    getUser: (id) => authed('GET', `/users/${encodeURIComponent(id)}`),
    /** What the signed-in person may do. */
    getAccess: () => authed('GET', '/access/me'),
    /** Sends an invitation email; the person chooses their own password. @param {object} data */
    inviteUser: (data) => authed('POST', '/users', data),
    /** @param {string} id */
    resendInvitation: (id) => authed('POST', `/users/${encodeURIComponent(id)}/invitation`),
    /** @param {string} id */
    cancelInvitation: (id) => authed('DELETE', `/users/${encodeURIComponent(id)}/invitation`),
    /** @param {string} id @param {object} data */
    updateUser: (id, data) => authed('PATCH', `/users/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {'active' | 'disabled'} status */
    setUserStatus: (id, status) =>
      authed('PATCH', `/users/${encodeURIComponent(id)}/status`, { status }),
    /** @param {string} id @param {string[]} roleIds */
    setUserRoles: (id, roleIds) =>
      authed('PUT', `/users/${encodeURIComponent(id)}/roles`, { roleIds }),
    /** @param {string} id @param {{ levelId?: string | null, departmentId?: string | null, reportsToId?: string | null }} data */
    setUserPosition: (id, data) =>
      authed('PATCH', `/users/${encodeURIComponent(id)}/position`, data),
    getSeatUsage: () => authed('GET', '/users/seats'),
    getRoles: () => authed('GET', '/roles'),
    getHierarchy: () => authed('GET', '/hierarchy'),
    // ---- Goal 13: customers, contact people, brands, products ----
    /** @param {Record<string, string | number | undefined>} [query] */
    listCustomers: (query) => authed('GET', `/customers${toQuery(query)}`),
    /** @param {Record<string, string | undefined>} query */
    checkCustomerDuplicates: (query) =>
      authed('GET', `/customers/check-duplicates${toQuery(query)}`),
    /** @param {string} id */
    getCustomer: (id) => authed('GET', `/customers/${encodeURIComponent(id)}`),
    /** @param {object} data */
    createCustomer: (data) => authed('POST', '/customers', data),
    /** @param {string} id @param {object} data with version */
    updateCustomer: (id, data) => authed('PATCH', `/customers/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {string} ownerId */
    setCustomerOwner: (id, ownerId) =>
      authed('PATCH', `/customers/${encodeURIComponent(id)}/owner`, { ownerId }),
    /** @param {string} id */
    archiveCustomer: (id) => authed('POST', `/customers/${encodeURIComponent(id)}/archive`),
    /** @param {string} id */
    restoreCustomer: (id) => authed('POST', `/customers/${encodeURIComponent(id)}/restore`),
    /** @param {string} customerId @param {object} data */
    addContact: (customerId, data) =>
      authed('POST', `/customers/${encodeURIComponent(customerId)}/contacts`, data),
    /** @param {string} customerId @param {string} contactId @param {object} data */
    updateContact: (customerId, contactId, data) =>
      authed(
        'PATCH',
        `/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}`,
        data,
      ),
    /** @param {string} customerId @param {string} contactId */
    deleteContact: (customerId, contactId) =>
      authed(
        'DELETE',
        `/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}`,
      ),
    listBrands: () => authed('GET', '/brands'),
    /** @param {string} name */
    createBrand: (name) => authed('POST', '/brands', { name }),
    /** @param {string} id @param {{ name?: string, isActive?: boolean }} data */
    updateBrand: (id, data) => authed('PATCH', `/brands/${encodeURIComponent(id)}`, data),
    /** @param {string} id */
    deleteBrand: (id) => authed('DELETE', `/brands/${encodeURIComponent(id)}`),
    /** @param {Record<string, string | number | undefined>} [query] */
    listProducts: (query) => authed('GET', `/products${toQuery(query)}`),
    /** @param {string} id */
    getProduct: (id) => authed('GET', `/products/${encodeURIComponent(id)}`),
    /** @param {object} data */
    createProduct: (data) => authed('POST', '/products', data),
    /** @param {string} id @param {object} data with version */
    updateProduct: (id, data) => authed('PATCH', `/products/${encodeURIComponent(id)}`, data),
    // ---- Goal 14: deals, pipeline, timeline ----
    /** @param {boolean} [all] include inactive stages */
    listStages: (all) => authed('GET', `/pipeline/stages${all ? '?all=1' : ''}`),
    /** @param {{ id?: string, name: string, kind: string, probability: number }[]} stages */
    saveStages: (stages) => authed('PUT', '/pipeline/stages', { stages }),
    /** @param {Record<string, string | number | undefined>} [query] */
    listDeals: (query) => authed('GET', `/deals${toQuery(query)}`),
    /** @param {Record<string, string | undefined>} [query] */
    getDealBoard: (query) => authed('GET', `/deals/board${toQuery(query)}`),
    /** @param {string} id */
    getDeal: (id) => authed('GET', `/deals/${encodeURIComponent(id)}`),
    /** @param {object} data */
    createDeal: (data) => authed('POST', '/deals', data),
    /** @param {string} id @param {object} data with version */
    updateDeal: (id, data) => authed('PATCH', `/deals/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {string} ownerId */
    setDealOwner: (id, ownerId) =>
      authed('PATCH', `/deals/${encodeURIComponent(id)}/owner`, { ownerId }),
    /** @param {string} id @param {{ stageId: string, version: number, lostReason?: string }} data */
    moveDealStage: (id, data) => authed('POST', `/deals/${encodeURIComponent(id)}/stage`, data),
    /** @param {string} id */
    listDealActivities: (id) => authed('GET', `/deals/${encodeURIComponent(id)}/activities`),
    /** @param {string} id @param {{ type: string, body: string, dueAt?: string | null }} data */
    addDealActivity: (id, data) =>
      authed('POST', `/deals/${encodeURIComponent(id)}/activities`, data),
    /** @param {string} id @param {string} activityId @param {boolean} done */
    setDealTaskDone: (id, activityId, done) =>
      authed(
        'PATCH',
        `/deals/${encodeURIComponent(id)}/activities/${encodeURIComponent(activityId)}`,
        { done },
      ),
    /** @param {string} id @param {string} activityId */
    deleteDealActivity: (id, activityId) =>
      authed(
        'DELETE',
        `/deals/${encodeURIComponent(id)}/activities/${encodeURIComponent(activityId)}`,
      ),
    // ---- Goal 15: quotations ----
    /** @param {Record<string, string | number | undefined>} [query] */
    listQuotations: (query) => authed('GET', `/quotations${toQuery(query)}`),
    /** @param {{ dealId: string, currency?: string }} data */
    createQuotation: (data) => authed('POST', '/quotations', data),
    /** @param {string} id */
    getQuotation: (id) => authed('GET', `/quotations/${encodeURIComponent(id)}`),
    /** @param {string} id @param {number} versionNo */
    getQuotationVersion: (id, versionNo) =>
      authed('GET', `/quotations/${encodeURIComponent(id)}/versions/${versionNo}`),
    /** @param {string} id @param {number} versionNo @param {object} data with lockVersion */
    saveQuotationVersion: (id, versionNo, data) =>
      authed('PUT', `/quotations/${encodeURIComponent(id)}/versions/${versionNo}`, data),
    /**
     * Status actions: submit, approve, return, send, accept, reject, revise.
     * @param {string} id @param {'submit' | 'approve' | 'return' | 'send' | 'accept' | 'reject' | 'revise'} action
     * @param {object} [data]
     */
    quotationAction: (id, action, data = {}) =>
      authed('POST', `/quotations/${encodeURIComponent(id)}/${action}`, data),
    /** Everything the print page needs, without any cost: { company, template, quotation }. @param {string} id @param {number | null} [versionNo] */
    getQuotationPrint: (id, versionNo) =>
      authed(
        'GET',
        `/quotations/${encodeURIComponent(id)}/print${versionNo ? `?v=${versionNo}` : ''}`,
      ),
    // ---- Goal 16: sales orders and targets ----
    /** @param {Record<string, string | number | undefined>} [query] */
    listSalesOrders: (query) => authed('GET', `/sales-orders${toQuery(query)}`),
    /** @param {string} quotationId */
    createSalesOrder: (quotationId) => authed('POST', '/sales-orders', { quotationId }),
    /** @param {string} id */
    getSalesOrder: (id) => authed('GET', `/sales-orders/${encodeURIComponent(id)}`),
    /** @param {string} id @param {object} data with version */
    updateSalesOrder: (id, data) =>
      authed('PATCH', `/sales-orders/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {{ version: number, baseRate?: string }} data */
    confirmSalesOrder: (id, data) =>
      authed('POST', `/sales-orders/${encodeURIComponent(id)}/confirm`, data),
    /** @param {string} id @param {{ version: number, reason: string }} data */
    cancelSalesOrder: (id, data) =>
      authed('POST', `/sales-orders/${encodeURIComponent(id)}/cancel`, data),
    /** @param {{ periodStart: string, periodEnd: string }} period */
    listTargets: (period) => authed('GET', `/targets${toQuery(period)}`),
    /** @param {object} data */
    setTarget: (data) => authed('PUT', '/targets', data),
    /** @param {string} id */
    deleteTarget: (id) => authed('DELETE', `/targets/${encodeURIComponent(id)}`),
    /** @param {{ periodStart: string, periodEnd: string }} period */
    getLeaderboard: (period) => authed('GET', `/targets/leaderboard${toQuery(period)}`),
    // ---- Goal 17: vendors, purchase orders, goods receipts and stock ----
    listVendors: (query) => authed('GET', `/vendors${toQuery(query)}`),
    createVendor: (data) => authed('POST', '/vendors', data),
    getVendor: (id) => authed('GET', `/vendors/${encodeURIComponent(id)}`),
    updateVendor: (id, data) => authed('PATCH', `/vendors/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {number} version */
    archiveVendor: (id, version) =>
      authed('POST', `/vendors/${encodeURIComponent(id)}/archive`, { version }),
    /** @param {string} id @param {number} version */
    restoreVendor: (id, version) =>
      authed('POST', `/vendors/${encodeURIComponent(id)}/restore`, { version }),
    addVendorContact: (id, data) =>
      authed('POST', `/vendors/${encodeURIComponent(id)}/contacts`, data),
    deleteVendorContact: (id, contactId) =>
      authed(
        'DELETE',
        `/vendors/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      ),
    listPurchaseOrders: (query) => authed('GET', `/purchase-orders${toQuery(query)}`),
    createPurchaseOrder: (data) => authed('POST', '/purchase-orders', data),
    getPurchaseOrder: (id) => authed('GET', `/purchase-orders/${encodeURIComponent(id)}`),
    poAction: (id, action, data = {}) =>
      authed('POST', `/purchase-orders/${encodeURIComponent(id)}/${action}`, data),
    receiveGoods: (poId, data) =>
      authed('POST', `/purchase-orders/${encodeURIComponent(poId)}/receipts`, data),
    listStock: (query) => authed('GET', `/stock${toQuery(query)}`),
    listStockMovements: (query) => authed('GET', `/stock/movements${toQuery(query)}`),
    listStockSerials: (query) => authed('GET', `/stock/serials${toQuery(query)}`),
    adjustStock: (data) => authed('POST', '/stock/adjust', data),
    getPurchaseSettings: () => authed('GET', '/purchase-settings'),
    /** @param {{ version: number, approvalLimit: string | null }} data */
    updatePurchaseSettings: (data) => authed('PUT', '/purchase-settings', data),
    // ---- Goal 18: delivery notes ----
    listDeliveryNotes: (query) => authed('GET', `/delivery-notes${toQuery(query)}`),
    createDeliveryNote: (data) => authed('POST', '/delivery-notes', data),
    getDeliveryNote: (id) => authed('GET', `/delivery-notes/${encodeURIComponent(id)}`),
    deliverNote: (id, data) =>
      authed('POST', `/delivery-notes/${encodeURIComponent(id)}/deliver`, data),
    cancelDeliveryNote: (id, data) =>
      authed('POST', `/delivery-notes/${encodeURIComponent(id)}/cancel`, data),
    returnDeliveryNote: (id, data) =>
      authed('POST', `/delivery-notes/${encodeURIComponent(id)}/returns`, data),
    getQuotationSettings: () => authed('GET', '/quotation-settings'),
    /** @param {object} data with version */
    saveQuotationSettings: (data) => authed('PUT', '/quotation-settings', data),
    /** Uploads a file; resolves with { file: { id, originalName, ... } }. */
    uploadFile: authedUpload,
    /** @param {string} id @param {string} fileId */
    linkDealFile: (id, fileId) =>
      authed('POST', `/deals/${encodeURIComponent(id)}/files`, { fileId }),
    // ---- Goal 19: accounting core, invoices and credit notes ----
    /** @param {{ search?: string, type?: string, includeInactive?: string }} [query] */
    listGlAccounts: (query) => authed('GET', `/gl-accounts${toQuery(query)}`),
    /** @param {{ code: string, name: string, type: string, parentId?: string | null }} data */
    createGlAccount: (data) => authed('POST', '/gl-accounts', data),
    /** @param {string} id @param {object} data with version */
    updateGlAccount: (id, data) => authed('PATCH', `/gl-accounts/${encodeURIComponent(id)}`, data),
    /** @param {number | undefined} year */
    listFiscalPeriods: (year) => authed('GET', `/fiscal-periods${toQuery({ year })}`),
    /** @param {{ id: string | null, fiscalYear: number, periodNo: number }} period @param {'lock' | 'unlock'} action */
    setFiscalPeriod: (period, action) =>
      period.id
        ? authed('POST', `/fiscal-periods/${encodeURIComponent(period.id)}/${action}`, {})
        : // A month without a saved period yet: the server creates the year's periods first.
          authed('POST', `/fiscal-periods/${action}`, {
            year: period.fiscalYear,
            periodNo: period.periodNo,
          }),
    /** @param {Record<string, string | number | undefined>} [query] */
    listJournals: (query) => authed('GET', `/journals${toQuery(query)}`),
    /** @param {string} id */
    getJournal: (id) => authed('GET', `/journals/${encodeURIComponent(id)}`),
    /** Manual journal posts immediately. @param {{ date: string, memo: string, lines: object[] }} data @param {string} [key] */
    createJournal: (data, key) =>
      authed('POST', '/journals', data, key ? { 'Idempotency-Key': key } : undefined),
    /** @param {string} id @param {{ date?: string, memo?: string | null }} [data] */
    reverseJournal: (id, data = {}) =>
      authed('POST', `/journals/${encodeURIComponent(id)}/reverse`, data),
    /** @param {{ accountId: string, from?: string, to?: string, page?: number, pageSize?: number }} query */
    getLedger: (query) => authed('GET', `/ledger${toQuery(query)}`),
    /** @param {string | undefined} asOf */
    getTrialBalance: (asOf) => authed('GET', `/trial-balance${toQuery({ asOf })}`),
    /** @param {Record<string, string | number | undefined>} [query] */
    listSalesInvoices: (query) => authed('GET', `/invoices${toQuery(query)}`),
    /** @param {{ salesOrderId: string, lines?: { salesOrderLineId: string, quantity: string }[] } | { deliveryNoteId: string }} data */
    createSalesInvoice: (data) => authed('POST', '/invoices', data),
    /** @param {string} id */
    getSalesInvoice: (id) => authed('GET', `/invoices/${encodeURIComponent(id)}`),
    /** Draft only. @param {string} id @param {object} data with version */
    updateSalesInvoice: (id, data) => authed('PATCH', `/invoices/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {{ version: number, baseRate?: string }} data */
    postSalesInvoice: (id, data) =>
      authed('POST', `/invoices/${encodeURIComponent(id)}/post`, data),
    /** Draft only. @param {string} id @param {{ version: number }} data */
    cancelSalesInvoice: (id, data) =>
      authed('POST', `/invoices/${encodeURIComponent(id)}/cancel`, data),
    /** Everything the print page needs: { company, template, invoice }. @param {string} id */
    getSalesInvoicePrint: (id) => authed('GET', `/invoices/${encodeURIComponent(id)}/print`),
    /** @param {Record<string, string | number | undefined>} [query] */
    listCreditNotes: (query) => authed('GET', `/credit-notes${toQuery(query)}`),
    /** @param {{ invoiceId: string, lines: { invoiceLineId: string, quantity: string }[], reason: string }} data */
    createCreditNote: (data) => authed('POST', '/credit-notes', data),
    /** @param {string} id */
    getCreditNote: (id) => authed('GET', `/credit-notes/${encodeURIComponent(id)}`),
    /** @param {string} id @param {{ version?: number }} [data] */
    postCreditNote: (id, data = {}) =>
      authed('POST', `/credit-notes/${encodeURIComponent(id)}/post`, data),
    // ---- Goal 20: money accounts, receipts, bills, vendor payments and expenses ----
    listMoneyAccounts: () => authed('GET', '/money-accounts'),
    /** @param {Record<string, string | number | undefined>} [query] */
    listMoneyTransfers: (query) => authed('GET', `/money-transfers${toQuery(query)}`),
    /** @param {object} data { fromAccountId, toAccountId, amount, date, memo, requestKey } */
    createMoneyTransfer: (data) => authed('POST', '/money-transfers', data),
    /** @param {string} id customer id */
    listCustomerOpenInvoices: (id) =>
      authed('GET', `/customers/${encodeURIComponent(id)}/open-invoices`),
    /** @param {Record<string, string | number | undefined>} [query] */
    listReceipts: (query) => authed('GET', `/receipts${toQuery(query)}`),
    /** @param {object} data */
    createReceipt: (data) => authed('POST', '/receipts', data),
    /** @param {string} id */
    getReceipt: (id) => authed('GET', `/receipts/${encodeURIComponent(id)}`),
    /** @param {string} id @param {'post' | 'void' | 'clear' | 'bounce'} action @param {object} data with version */
    receiptAction: (id, action, data) =>
      authed('POST', `/receipts/${encodeURIComponent(id)}/${action}`, data),
    /** @param {Record<string, string | number | undefined>} [query] */
    listBills: (query) => authed('GET', `/bills${toQuery(query)}`),
    /** @param {object} data */
    createBill: (data) => authed('POST', '/bills', data),
    /** @param {string} id */
    getBill: (id) => authed('GET', `/bills/${encodeURIComponent(id)}`),
    /** Draft only. @param {string} id @param {object} data with version */
    updateBill: (id, data) => authed('PATCH', `/bills/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {'submit' | 'approve' | 'post' | 'void'} action @param {object} data with version */
    billAction: (id, action, data) =>
      authed('POST', `/bills/${encodeURIComponent(id)}/${action}`, data),
    /** @param {string} id vendor id */
    listVendorOpenBills: (id) => authed('GET', `/vendors/${encodeURIComponent(id)}/open-bills`),
    /** @param {Record<string, string | number | undefined>} [query] */
    listVendorPayments: (query) => authed('GET', `/vendor-payments${toQuery(query)}`),
    /** @param {object} data */
    createVendorPayment: (data) => authed('POST', '/vendor-payments', data),
    /** @param {string} id */
    getVendorPayment: (id) => authed('GET', `/vendor-payments/${encodeURIComponent(id)}`),
    /** @param {string} id @param {'post' | 'void'} action @param {object} data with version */
    vendorPaymentAction: (id, action, data) =>
      authed('POST', `/vendor-payments/${encodeURIComponent(id)}/${action}`, data),
    /** @param {Record<string, string | number | undefined>} [query] */
    listExpenses: (query) => authed('GET', `/expenses${toQuery(query)}`),
    /** @param {object} data */
    createExpense: (data) => authed('POST', '/expenses', data),
    /** @param {string} id */
    getExpense: (id) => authed('GET', `/expenses/${encodeURIComponent(id)}`),
    /** Draft only. @param {string} id @param {object} data with version */
    updateExpense: (id, data) => authed('PATCH', `/expenses/${encodeURIComponent(id)}`, data),
    /** @param {string} id @param {'submit' | 'approve' | 'post' | 'void'} action @param {object} data with version */
    expenseAction: (id, action, data) =>
      authed('POST', `/expenses/${encodeURIComponent(id)}/${action}`, data),
    // ---- Goal 21: financial reports and bank reconciliation ----
    async salesDashboard(filters) {
      const result = await authed('POST', '/graphql', {
        operationName: 'SalesDashboard',
        query: DASHBOARD_QUERY,
        variables: filters,
      });
      if (result.errors?.length) throw new ApiError(400, { message: result.errors[0].message });
      return result.data.dashboard;
    },
    getSalesReport: (filters) => authed('GET', `/reports/sales${toQuery(filters)}`),
    reportingAvailability: () => authed('GET', '/reports/availability'),
    getSalesReportOptions: () => authed('GET', '/reports/sales/options'),
    chatToken: () => accessToken,
    messagingAvailability: () => authed('GET', '/chat/availability'),
    chatPeople: (search) => authed('GET', `/chat/people${toQuery({ search })}`),
    conversations: (offset) => authed('GET', `/chat/conversations${toQuery({ offset })}`),
    conversation: (id) => authed('GET', `/chat/conversations/${encodeURIComponent(id)}`),
    createDirect: (input) => authed('POST', '/chat/direct', input),
    createChannel: (input) => authed('POST', '/chat/channels', input),
    channelMembers: (id) => authed('GET', `/chat/conversations/${encodeURIComponent(id)}/members`),
    updateChannelMembers: (id, input) =>
      authed('PUT', `/chat/channels/${encodeURIComponent(id)}/members`, input),
    chatHistory: (id, before) =>
      authed('GET', `/chat/conversations/${encodeURIComponent(id)}/messages${toQuery({ before })}`),
    sendChat: (id, body) =>
      authed('POST', `/chat/conversations/${encodeURIComponent(id)}/messages`, body),
    readChat: (id, sequence) =>
      authed('POST', `/chat/conversations/${encodeURIComponent(id)}/read`, { sequence }),
    notifications: () => authed('GET', '/notifications'),
    readNotification: (item) => authed('POST', '/notifications/read', item),
    downloadChatFile: async (id, filename) =>
      saveBlob(await authedBlob(`/files/${encodeURIComponent(id)}/download`), filename),
    deskAvailability: () => authed('GET', '/desk/availability'),
    deskEntries: (kind, query) => authed('GET', `/desk/${kind}${toQuery(query)}`),
    deskCalendar: (query) => authed('GET', `/desk/calendar${toQuery(query)}`),
    saveDeskEntry: (kind, id, body) =>
      id
        ? authed('PATCH', `/desk/${kind}/${encodeURIComponent(id)}`, body)
        : authed('POST', `/desk/${kind}`, body),
    removeDeskEntry: (kind, id, version) =>
      authed('DELETE', `/desk/${kind}/${encodeURIComponent(id)}`, { version }),
    deskFiles: (module, offset) => authed('GET', `/files${toQuery({ module, offset, limit: 51 })}`),
    removeDeskFile: (id) => authed('DELETE', `/files/${encodeURIComponent(id)}`),
    downloadDeskFile: async (id, filename) =>
      saveBlob(await authedBlob(`/files/${encodeURIComponent(id)}/download`), filename),
    exchangeOptions: () => authed('GET', '/data-exchange/options'),
    exchangeJobs: () => authed('GET', '/data-exchange/jobs'),
    exchangeJob: (id) => authed('GET', `/data-exchange/jobs/${encodeURIComponent(id)}`),
    previewImport: (dataset, file, mapping) =>
      authed(
        'POST',
        `/data-exchange/preview/${encodeURIComponent(dataset)}${toQuery({ format: file.name.split('.').at(-1).toLowerCase(), mapping: mapping ? JSON.stringify(mapping) : undefined })}`,
        file,
      ),
    batchAction: (id, action) =>
      authed('POST', `/data-exchange/jobs/${encodeURIComponent(id)}/${action}`, {}),
    startDataExport: (body) => authed('POST', '/data-exchange/exports', body),
    downloadDataTemplate: async (dataset, format) =>
      saveBlob(
        await authedBlob(
          `/data-exchange/template/${encodeURIComponent(dataset)}/${encodeURIComponent(format)}`,
        ),
        `${dataset}-template.${format}`,
      ),
    downloadDataExport: async (id, filename) =>
      saveBlob(
        await authedBlob(`/data-exchange/jobs/${encodeURIComponent(id)}/download`),
        filename,
      ),
    /**
     * One financial report: GET /reports/:name. Resolves with { data }.
     * @param {string} name for example 'profit-and-loss' @param {Record<string, string | undefined>} [query]
     */
    getReport: (name, query) =>
      authed('GET', `/reports/${encodeURIComponent(name)}${toQuery(query)}`),
    /** @param {'customer' | 'vendor' | 'money'} kind @param {string} [search] */
    listReportOptions: (kind, search) =>
      authed('GET', `/reports/options${toQuery({ kind, search })}`),
    /**
     * Downloads a report as CSV and saves it as a file.
     * @param {string} name @param {Record<string, string | undefined>} [query] @param {string} [fileName]
     */
    downloadReportCsv: async (name, query, fileName) => {
      const blob = await authedBlob(
        `/reports/${encodeURIComponent(name)}${toQuery({ ...query, format: 'csv' })}`,
      );
      saveBlob(blob, fileName ?? `${name}.csv`);
    },
    bankReconciliationOptions: () => authed('GET', '/bank-reconciliation/options'),
    /** @param {Record<string, string | undefined>} [query] */
    listBankStatements: (query) => authed('GET', `/bank-statements${toQuery(query)}`),
    /** Lines typed by hand. @param {object} data */
    createBankStatement: (data) => authed('POST', '/bank-statements', data),
    /**
     * A bank statement from a CSV file (multipart: the fields plus `file`).
     * @param {Blob & { name?: string }} file @param {Record<string, string>} fields
     */
    uploadBankStatement: (file, fields) => authedForm('/bank-statements', file, fields),
    /** Lines with match status and suggested book lines. @param {string} id */
    getBankStatement: (id) => authed('GET', `/bank-statements/${encodeURIComponent(id)}`),
    /** @param {string} id @param {{ statementLineId: string, journalLineIds: string[] }} data */
    addBankMatch: (id, data) =>
      authed('POST', `/bank-statements/${encodeURIComponent(id)}/matches`, data),
    /** @param {string} id @param {string} matchId */
    deleteBankMatch: (id, matchId) =>
      authed(
        'DELETE',
        `/bank-statements/${encodeURIComponent(id)}/matches/${encodeURIComponent(matchId)}`,
      ),
    /** Posts a journal for a bank line (bank charges, profit). @param {string} id @param {string} lineId @param {{ accountId: string, memo?: string }} data */
    adjustBankLine: (id, lineId, data) =>
      authed(
        'POST',
        `/bank-statements/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}/adjust`,
        data,
      ),
    /** @param {string} id */
    closeBankStatement: (id) =>
      authed('POST', `/bank-statements/${encodeURIComponent(id)}/close`, {}),
    /** Book lines not yet matched. @param {string} id money account id @param {{ from?: string, to?: string }} [query] */
    listUnreconciledLines: (id, query) =>
      authed('GET', `/bank-accounts/${encodeURIComponent(id)}/unreconciled${toQuery(query)}`),
    hasAccessToken: () => accessToken !== null,
  };
}

/**
 * Saves a downloaded file in the browser (no-op outside a browser).
 * @param {Blob} blob @param {string} fileName
 */
function saveBlob(blob, fileName) {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** @typedef {ReturnType<typeof createApiClient>} ApiClient */
