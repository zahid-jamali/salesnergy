// @ts-check
import { recoveryHash } from '../platform-auth/recovery-codes.js';

/**
 * @param {import('knex').Knex} platformDb
 */
export function createPlatformUsersRepo(platformDb) {
  return {
    /** List all platform users */
    async listUsers() {
      return platformDb('platform_users')
        .select(
          'id',
          'email',
          'full_name',
          'role',
          'presets',
          'status',
          'two_factor_enabled_at',
          'created_at',
          'updated_at',
        )
        .orderBy('created_at', 'asc');
    },

    /**
     * @param {{
     *   email: string,
     *   fullName: string,
     *   passwordHash: string,
     *   presets: string[],
     *   totpSecretEnc: string,
     *   recoveryCodes: string[],
     *   actorId: string,
     * }} params
     */
    async createManager({
      email,
      fullName,
      passwordHash,
      presets,
      totpSecretEnc,
      recoveryCodes,
      actorId,
    }) {
      return platformDb.transaction(async (trx) => {
        const { rows } = await trx.raw(
          `select platform_create_manager(?, ?, ?, ?::text[], ?, ?) as id`,
          [email, fullName, passwordHash, presets, totpSecretEnc, actorId],
        );
        const userId = rows[0].id;
        if (recoveryCodes?.length) {
          await trx('platform_recovery_codes').insert(
            recoveryCodes.map((code) => ({
              user_id: userId,
              code_hash: recoveryHash(code),
            })),
          );
        }
        return userId;
      });
    },

    /**
     * @param {{
     *   userId: string,
     *   presets?: string[],
     *   status?: string,
     *   actorId: string,
     * }} params
     */
    async updateManager({ userId, presets, status, actorId }) {
      await platformDb.raw(`select platform_update_manager(?, ?::text[], ?, ?)`, [
        userId,
        presets ?? null,
        status ?? null,
        actorId,
      ]);
      return true;
    },

    /**
     * @param {{
     *   userId: string,
     *   newSecretEnc: string,
     *   recoveryCodes: string[],
     *   actorId: string,
     * }} params
     */
    async resetManager2fa({ userId, newSecretEnc, recoveryCodes, actorId }) {
      return platformDb.transaction(async (trx) => {
        await trx.raw(`select platform_reset_manager_2fa(?, ?, ?)`, [
          userId,
          newSecretEnc,
          actorId,
        ]);
        if (recoveryCodes?.length) {
          await trx('platform_recovery_codes').insert(
            recoveryCodes.map((code) => ({
              user_id: userId,
              code_hash: recoveryHash(code),
            })),
          );
        }
        return true;
      });
    },
  };
}
