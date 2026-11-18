// @ts-check
import { withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { createPlatformSupportRepo } from './repository.js';

/**
 * @param {{
 *   platformDb: import('knex').Knex,
 *   db: import('knex').Knex,
 * }} deps
 */
export function createPlatformSupportService({ platformDb, db }) {
  const repo = createPlatformSupportRepo(platformDb, db);

  return {
    /** Platform side: list all active support grants */
    async listActiveGrants() {
      return repo.listActiveGrants();
    },

    /**
     * Platform side: get diagnostics with consent check
     * @param {string} tenantId
     * @param {string} actorId
     */
    async getTenantDiagnostics(tenantId, actorId) {
      try {
        return await repo.getTenantDiagnostics(tenantId, actorId);
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === '42501') {
          throw new AppError(
            'FORBIDDEN',
            403,
            e.message ?? 'Support access refused or not granted.',
          );
        }
        throw err;
      }
    },

    /**
     * Company side: create support grant
     * @param {{ tenantId: string, userId?: string }} auth
     * @param {{ reason: string, durationHours?: number }} input
     */
    async createCompanyGrant(auth, input) {
      if (!input.reason || input.reason.trim().length < 5) {
        throw new AppError(
          'REASON_REQUIRED',
          400,
          'A reason of at least 5 characters is required.',
        );
      }
      const durationHours = Math.min(Math.max(Number(input.durationHours ?? 24), 1), 72); // 1 to 72 hours
      return withTenant(db, (trx) =>
        repo.createGrant(trx, {
          tenantId: auth.tenantId,
          grantedBy: auth.userId,
          reason: input.reason.trim(),
          durationHours,
        }),
      );
    },

    /**
     * Company side: revoke support grant
     * @param {{ tenantId: string }} auth
     * @param {string} grantId
     */
    async revokeCompanyGrant(auth, grantId) {
      const revoked = await withTenant(db, (trx) =>
        repo.revokeGrant(trx, {
          tenantId: auth.tenantId,
          grantId,
        }),
      );
      if (!revoked) throw new AppError('NOT_FOUND', 404, 'Active grant not found.');
      return revoked;
    },

    /**
     * Company side: get active grant
     * @param {{ tenantId: string }} auth
     */
    async getActiveCompanyGrant(auth) {
      const grant = await withTenant(db, (trx) => repo.getActiveGrant(trx, auth.tenantId));
      return { grant: grant ?? null };
    },
  };
}
