// @ts-check

/**
 * Billing and Entitlements repository.
 * Interacts with `packages` and `tenant_subscriptions` tables.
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
};
