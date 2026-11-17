// @ts-check

/**
 * Billing, Invoicing, and Bank Transfer Payments repository.
 * Interacts with `packages`, `tenant_subscriptions`, `platform_bank_accounts`,
 * `billing_invoices`, and `payment_submissions`.
 */
export const billingRepo = {
  /**
   * List all public active packages for tenants to view and compare.
   * @param {import('knex').Knex} db
   */
  async listPackages(db) {
    return db('packages')
      .where({ status: 'active', visibility: 'public' })
      .orderBy('price_monthly', 'asc')
      .select(
        'id',
        'code',
        'name',
        'description',
        'price_monthly',
        'price_yearly',
        'trial_days',
        'extra_seat_price',
        'limits',
        'features',
      );
  },

  /**
   * Find a package by unique code.
   * @param {import('knex').Knex} db
   * @param {string} code
   */
  async getPackageByCode(db, code) {
    return db('packages').where({ code }).first();
  },

  /**
   * Find package by id.
   * @param {import('knex').Knex} db
   * @param {string} id
   */
  async getPackageById(db, id) {
    return db('packages').where({ id }).first();
  },

  /**
   * Get subscription for a specific tenant.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} tenantId
   */
  async getTenantSubscription(trx, tenantId) {
    return trx('tenant_subscriptions')
      .join('packages', 'tenant_subscriptions.package_id', 'packages.id')
      .where('tenant_subscriptions.tenant_id', tenantId)
      .select(
        'tenant_subscriptions.id as subscription_id',
        'tenant_subscriptions.tenant_id',
        'tenant_subscriptions.package_id',
        'tenant_subscriptions.status as subscription_status',
        'tenant_subscriptions.billing_cycle',
        'tenant_subscriptions.starts_at',
        'tenant_subscriptions.current_period_starts_at',
        'tenant_subscriptions.current_period_ends_at',
        'tenant_subscriptions.trial_ends_at',
        'tenant_subscriptions.grace_ends_at',
        'tenant_subscriptions.custom_limits',
        'tenant_subscriptions.custom_features',
        'tenant_subscriptions.override_reason',
        'packages.code as package_code',
        'packages.name as package_name',
        'packages.description as package_description',
        'packages.limits as package_limits',
        'packages.features as package_features',
        'packages.price_monthly',
        'packages.price_yearly',
        'packages.extra_seat_price',
      )
      .first();
  },

  /**
   * Count active users in tenant.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} tenantId
   */
  async getActiveUsersCount(trx, tenantId) {
    const res = await trx('users')
      .where({ tenant_id: tenantId, status: 'active' })
      .whereNull('deleted_at')
      .count('* as count')
      .first();
    return Number(res?.count || 0);
  },

  /**
   * List official Salesnergy bank accounts for deposits.
   * @param {import('knex').Knex} db
   */
  async listPlatformBankAccounts(db) {
    return db('platform_bank_accounts')
      .where({ status: 'active' })
      .orderBy('bank_name', 'asc')
      .select('id', 'bank_name', 'account_title', 'account_number', 'iban', 'branch_code');
  },

  /**
   * Create a new billing invoice.
   * @param {import('knex').Knex.Transaction} trx
   * @param {any} invoice
   */
  async createInvoice(trx, invoice) {
    const [row] = await trx('billing_invoices').insert(invoice).returning('*');
    return row;
  },

  /**
   * List invoices for a tenant.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} tenantId
   */
  async listTenantInvoices(trx, tenantId) {
    return trx('billing_invoices')
      .join('packages', 'billing_invoices.package_id', 'packages.id')
      .where('billing_invoices.tenant_id', tenantId)
      .orderBy('billing_invoices.created_at', 'desc')
      .select(
        'billing_invoices.*',
        'packages.name as package_name',
        'packages.code as package_code',
      );
  },

  /**
   * Get single invoice by id.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} tenantId
   * @param {string} invoiceId
   */
  async getInvoice(trx, tenantId, invoiceId) {
    return trx('billing_invoices')
      .join('packages', 'billing_invoices.package_id', 'packages.id')
      .where({ 'billing_invoices.id': invoiceId, 'billing_invoices.tenant_id': tenantId })
      .select(
        'billing_invoices.*',
        'packages.name as package_name',
        'packages.code as package_code',
      )
      .first();
  },

  /**
   * Update invoice status.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} invoiceId
   * @param {string} status
   */
  async updateInvoiceStatus(trx, invoiceId, status) {
    return trx('billing_invoices')
      .where({ id: invoiceId })
      .update({ status, updated_at: trx.fn.now() });
  },

  /**
   * Check if a transaction reference has already been submitted (across all tenants).
   * @param {import('knex').Knex} db
   * @param {string} txRef
   */
  async findSubmissionByTxRef(db, txRef) {
    const r = await db.raw('select platform_check_tx_ref(?) as exists', [txRef]);
    return r.rows[0]?.exists === true;
  },

  /**
   * Insert a bank transfer payment submission.
   * @param {import('knex').Knex.Transaction} trx
   * @param {any} submission
   */
  async createPaymentSubmission(trx, submission) {
    const [row] = await trx('payment_submissions').insert(submission).returning('*');
    return row;
  },

  /**
   * List payment submissions for an invoice or tenant.
   * @param {import('knex').Knex.Transaction} trx
   * @param {string} tenantId
   * @param {string} [invoiceId]
   */
  async listPaymentSubmissions(trx, tenantId, invoiceId) {
    const query = trx('payment_submissions')
      .where('tenant_id', tenantId)
      .orderBy('created_at', 'desc');
    if (invoiceId) {
      query.where('invoice_id', invoiceId);
    }
    return query;
  },

  /**
   * Get platform verification queue (submissions awaiting review).
   * @param {import('knex').Knex} db
   */
  async listVerificationQueue(db) {
    const r = await db.raw('select * from platform_list_verification_queue()');
    return r.rows;
  },

  /**
   * Approve a payment submission using SECURITY DEFINER function.
   * @param {import('knex').Knex} db
   * @param {string} submissionId
   * @param {string} reviewerId
   */
  async approvePaymentSubmission(db, submissionId, reviewerId) {
    const r = await db.raw('select platform_approve_payment_submission(?, ?) as ok', [
      submissionId,
      reviewerId,
    ]);
    return r.rows[0].ok === true;
  },

  /**
   * Reject a payment submission using SECURITY DEFINER function.
   * @param {import('knex').Knex} db
   * @param {string} submissionId
   * @param {string} reviewerId
   * @param {string} reason
   */
  async rejectPaymentSubmission(db, submissionId, reviewerId, reason) {
    const r = await db.raw('select platform_reject_payment_submission(?, ?, ?) as ok', [
      submissionId,
      reviewerId,
      reason,
    ]);
    return r.rows[0].ok === true;
  },
};
