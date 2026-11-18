// @ts-check

/**
 * @param {import('knex').Knex} platformDb
 */
export function createPlatformTenantsRepo(platformDb) {
  return {
    /** @param {string | null} [search] */
    async listTenants(search = null) {
      const { rows } = await platformDb.raw(`select * from platform_list_tenants(?)`, [search]);
      return rows;
    },

    /** @param {string} id */
    async getTenant(id) {
      const { rows } = await platformDb.raw(`select platform_get_tenant(?) as data`, [id]);
      const data = rows[0]?.data;
      if (!data || !data.tenant) return null;
      return data;
    },

    /**
     * @param {{
     *   tenantId: string,
     *   status: 'active' | 'suspended',
     *   reason: string,
     *   actorId: string,
     * }} params
     */
    async setTenantStatus({ tenantId, status, reason, actorId }) {
      const { rows } = await platformDb.raw(
        `select platform_set_tenant_status(?, ?, ?, ?) as status`,
        [tenantId, status, reason, actorId],
      );
      return rows[0].status;
    },

    /**
     * @param {{
     *   tenantId: string,
     *   customLimits: any,
     *   customFeatures: string[],
     *   reason: string,
     *   actorId: string,
     * }} params
     */
    async setSubscriptionOverrides({ tenantId, customLimits, customFeatures, reason, actorId }) {
      await platformDb.raw(
        `select platform_set_subscription_overrides(?, ?::jsonb, ?::text[], ?, ?)`,
        [
          tenantId,
          customLimits ? JSON.stringify(customLimits) : null,
          customFeatures ?? null,
          reason,
          actorId,
        ],
      );
      return true;
    },
  };
}
