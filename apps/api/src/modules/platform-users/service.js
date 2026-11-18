// @ts-check
import { PLATFORM_PRESETS } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { hashPassword, passwordProblem } from '../auth/password.js';
import { createSecretBox } from '../auth/secret-box.js';
import { generateTotpSecret, otpauthUrl } from '../auth/totp.js';
import { twoFactorKey } from '../auth/two-factor-key.js';
import { newRecoveryCode } from '../platform-auth/recovery-codes.js';
import { createPlatformUsersRepo } from './repository.js';

const VALID_PRESETS = new Set(Object.keys(PLATFORM_PRESETS));

/**
 * @param {{
 *   platformDb: import('knex').Knex,
 *   config: import('../../lib/config.js').Config,
 * }} deps
 */
export function createPlatformUsersService({ platformDb, config }) {
  const repo = createPlatformUsersRepo(platformDb);
  const secretKey = twoFactorKey(config);
  const box = createSecretBox(secretKey);

  return {
    async listUsers() {
      return repo.listUsers();
    },

    /**
     * @param {{
     *   email: string,
     *   fullName: string,
     *   password: string,
     *   presets: string[],
     * }} input
     * @param {string} actorId
     */
    async createManager(input, actorId) {
      const email = String(input.email ?? '')
        .trim()
        .toLowerCase();
      const fullName = String(input.fullName ?? '').trim();
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
        throw new AppError('INVALID_EMAIL', 400, 'Enter a valid email address.');
      }
      if (!fullName) {
        throw new AppError('INVALID_NAME', 400, 'Enter a full name.');
      }
      const problem = passwordProblem(input.password, { email, fullName });
      if (problem) {
        throw new AppError('WEAK_PASSWORD', 400, problem);
      }
      const presets = Array.isArray(input.presets) ? input.presets : [];
      for (const p of presets) {
        if (!VALID_PRESETS.has(p)) {
          throw new AppError('INVALID_PRESET', 400, `Unknown preset: ${p}`);
        }
      }

      const totpSecret = generateTotpSecret();
      const totpSecretEnc = box.seal(totpSecret);
      const recoveryCodes = Array.from({ length: 10 }, newRecoveryCode);
      const passwordHash = await hashPassword(input.password);

      try {
        const id = await repo.createManager({
          email,
          fullName,
          passwordHash,
          presets,
          totpSecretEnc,
          recoveryCodes,
          actorId,
        });

        const url = otpauthUrl({
          label: email,
          secret: totpSecret,
          issuer: 'Salesnergy Admin',
        });

        return {
          user: {
            id,
            email,
            fullName,
            role: 'platform_manager',
            presets,
            status: 'active',
          },
          totpSecret,
          otpauthUrl: url,
          recoveryCodes,
        };
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === '23505') {
          throw new AppError('CONFLICT', 409, 'A platform user with this email already exists.');
        }
        if (e?.code === '42501') {
          throw new AppError('FORBIDDEN', 403, e.message ?? 'Permission denied.');
        }
        throw err;
      }
    },

    /**
     * @param {string} userId
     * @param {{ presets?: string[], status?: 'active' | 'disabled' }} input
     * @param {string} actorId
     */
    async updateManager(userId, input, actorId) {
      if (input.presets) {
        for (const p of input.presets) {
          if (!VALID_PRESETS.has(p)) {
            throw new AppError('INVALID_PRESET', 400, `Unknown preset: ${p}`);
          }
        }
      }
      if (input.status && !['active', 'disabled'].includes(input.status)) {
        throw new AppError('INVALID_STATUS', 400, 'Status must be active or disabled.');
      }

      try {
        await repo.updateManager({
          userId,
          presets: input.presets,
          status: input.status,
          actorId,
        });
        return { success: true };
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === 'P0002') {
          throw new AppError('NOT_FOUND', 404, 'Platform user not found.');
        }
        if (e?.code === '42501') {
          throw new AppError('FORBIDDEN', 403, e.message ?? 'Permission denied.');
        }
        if (e?.code === '22023') {
          throw new AppError('VALIDATION_FAILED', 400, e.message ?? 'Validation failed.');
        }
        throw err;
      }
    },

    /**
     * @param {string} userId
     * @param {string} actorId
     */
    async resetManager2fa(userId, actorId) {
      const totpSecret = generateTotpSecret();
      const newSecretEnc = box.seal(totpSecret);
      const recoveryCodes = Array.from({ length: 10 }, newRecoveryCode);

      try {
        await repo.resetManager2fa({
          userId,
          newSecretEnc,
          recoveryCodes,
          actorId,
        });

        const url = otpauthUrl({
          label: 'Platform User',
          secret: totpSecret,
          issuer: 'Salesnergy Admin',
        });

        return {
          totpSecret,
          otpauthUrl: url,
          recoveryCodes,
        };
      } catch (err) {
        const e = /** @type {{ code?: string, message?: string }} */ (err);
        if (e?.code === '42501') {
          throw new AppError('FORBIDDEN', 403, e.message ?? 'Permission denied.');
        }
        throw err;
      }
    },
  };
}
