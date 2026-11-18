// @ts-check
import { AppError } from '../../lib/errors.js';
import { createPlatformTenantsRepo } from './repository.js';

/**
 * @param {{ platformDb: import('knex').Knex }} deps
 */
export function createPlatformTenantsService({ platformDb }) {
  const repo = createPlatformTenantsRepo(platformDb);

  return {
    /** @param {string | null} [search] */
    async listTenants(search = null) {
      return repo.listTenants(search);
    },

    /** @param {string} id */
    async getTenant(id) {
      const tenant = await repo.getTenant(id);
      if (!tenant) throw new AppError('NOT_FOUND', 404, 'Company not found.');
      return tenant;
    },

    /**
     * @param {string} tenantId
     * @param {{ status: 'active' | 'suspended', reason: string }} input
     * @param {string} actorId
     */
    async updateStatus(tenantId, input, actorId) {
      if (!['active', 'suspended'].includes(input.status)) {
        throw new AppError('VALIDATION_FAILED', 400, 'Status must be active or suspended.');
      }
      if (!input.reason || input.reason.trim().length < 5) {
        throw new AppError(
          'REASON_REQUIRED',
          400,
          'A reason of at least 5 characters is required.',
        );
      }

      try {
        const newStatus = await repo.setTenantStatus({
          tenantId,
          status: input.status,
          reason: input.reason.trim(),
          actorId,
        });
        return { success: true, status: newStatus };
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === 'P0002') throw new AppError('NOT_FOUND', 404, 'Company not found.');
        if (e?.code === '42501')
          throw new AppError('FORBIDDEN', 403, e.message ?? 'Permission denied.');
        if (e?.code === '22023')
          throw new AppError('VALIDATION_FAILED', 400, e.message ?? 'Validation failed.');
        throw err;
      }
    },

    /**
     * @param {string} tenantId
     * @param {{ customLimits?: any, customFeatures?: string[], reason: string }} input
     * @param {string} actorId
     */
    async updateSubscriptionOverrides(tenantId, input, actorId) {
      if (!input.reason || input.reason.trim().length < 5) {
        throw new AppError(
          'REASON_REQUIRED',
          400,
          'A reason of at least 5 characters is required.',
        );
      }

      try {
        await repo.setSubscriptionOverrides({
          tenantId,
          customLimits: input.customLimits ?? null,
          customFeatures: input.customFeatures ?? null,
          reason: input.reason.trim(),
          actorId,
        });
        return { success: true };
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === 'P0002')
          throw new AppError('NOT_FOUND', 404, 'Subscription not found for company.');
        if (e?.code === '42501')
          throw new AppError('FORBIDDEN', 403, e.message ?? 'Permission denied.');
        if (e?.code === '22023')
          throw new AppError('VALIDATION_FAILED', 400, e.message ?? 'Validation failed.');
        throw err;
      }
    },
  };
}
