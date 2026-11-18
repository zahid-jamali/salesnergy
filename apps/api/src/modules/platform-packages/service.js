// @ts-check
import { AppError } from '../../lib/errors.js';
import { createPlatformPackagesRepo } from './repository.js';

/**
 * @param {{ platformDb: import('knex').Knex }} deps
 */
export function createPlatformPackagesService({ platformDb }) {
  const repo = createPlatformPackagesRepo(platformDb);

  return {
    async listPackages() {
      return repo.listPackages();
    },

    /**
     * @param {{
     *   code: string,
     *   name: string,
     *   description?: string,
     *   priceMonthly: number | string,
     *   priceYearly: number | string,
     *   trialDays?: number,
     *   extraSeatPrice?: number | string,
     *   limits?: any,
     *   features?: any,
     * }} input
     * @param {string} actorId
     */
    async createPackage(input, actorId) {
      const code = String(input.code ?? '')
        .trim()
        .toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(code)) {
        throw new AppError(
          'INVALID_CODE',
          400,
          'Package code must be 2-30 lowercase characters/hyphens.',
        );
      }
      const name = String(input.name ?? '').trim();
      if (!name) throw new AppError('INVALID_NAME', 400, 'Package name is required.');

      const existing = await repo.getPackageByCode(code);
      if (existing) {
        throw new AppError('CONFLICT', 409, `Package with code '${code}' already exists.`);
      }

      return repo.createPackage({
        code,
        name,
        description: input.description,
        priceMonthly: input.priceMonthly ?? 0,
        priceYearly: input.priceYearly ?? 0,
        trialDays: input.trialDays ?? 0,
        extraSeatPrice: input.extraSeatPrice ?? 0,
        limits: input.limits ?? {},
        features: input.features ?? {},
        actorId,
      });
    },

    /**
     * @param {string} code
     * @param {any} input
     * @param {string} actorId
     */
    async updatePackage(code, input, actorId) {
      const updated = await repo.updatePackage(code, {
        ...input,
        actorId,
      });
      if (!updated) throw new AppError('NOT_FOUND', 404, `Package '${code}' not found.`);
      return updated;
    },
  };
}
