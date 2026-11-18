// @ts-check

/**
 * @param {import('knex').Knex} platformDb
 * @param {import('knex').Knex} [appDb]
 */
export function createPlatformSupportRepo(platformDb, _appDb) {
  return {
    /** Platform side: list active support grants */
    async listActiveGrants() {
      const { rows } = await platformDb.raw(`select * from platform_list_support_grants()`);
      return rows;
    },

    /**
     * Platform side: get consented diagnostics
     * @param {string} tenantId
     * @param {string} actorId
     */
    async getTenantDiagnostics(tenantId, actorId) {
      const { rows } = await platformDb.raw(
        `select platform_get_tenant_diagnostics(?, ?) as diagnostics`,
        [tenantId, actorId],
      );
      return rows[0].diagnostics;
    },

    /**
     * Company side: create support grant (tenant-scoped)
     * @param {import('knex').Knex} db
     * @param {{ tenantId: string, grantedBy?: string, reason: string, durationHours: number }} params
     */
    async createGrant(db, { tenantId, grantedBy, reason, durationHours }) {
      const expiresAt = new Date(Date.now() + durationHours * 3600 * 1000);
      const [grant] = await db('tenant_support_grants')
        .insert({
          tenant_id: tenantId,
          granted_by: grantedBy ?? null,
          reason,
          expires_at: expiresAt,
        })
        .returning('*');
      return grant;
    },

    /**
     * Company side: revoke support grant
     * @param {import('knex').Knex} db
     * @param {{ tenantId: string, grantId: string }} params
     */
    async revokeGrant(db, { tenantId, grantId }) {
      const [updated] = await db('tenant_support_grants')
        .where({ id: grantId, tenant_id: tenantId })
        .whereNull('revoked_at')
        .update({ revoked_at: db.fn.now() })
        .returning('*');
      return updated;
    },

    /**
     * Company side: get current active support grant
     * @param {import('knex').Knex} db
     * @param {string} tenantId
     */
    async getActiveGrant(db, tenantId) {
      return db('tenant_support_grants')
        .where({ tenant_id: tenantId })
        .whereNull('revoked_at')
        .where('expires_at', '>', db.fn.now())
        .first();
    },
  };
}
