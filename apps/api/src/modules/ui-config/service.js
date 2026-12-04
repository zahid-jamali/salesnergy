// @ts-check
// Company UI settings (goal 11). Configs are validated with the shared Zod schemas before they are
// stored; the effective config for a user is company, then their roles, then their own choices.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  companyUiConfigSchema,
  resolveUiConfig,
  roleUiConfigSchema,
  userUiConfigSchema,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** @param {{ db: import('knex').Knex }} deps */
export function createUiConfigService({ db }) {
  /** @template T @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => withTenant(db, fn));

  /** @param {import('knex').Knex.Transaction} trx @param {string} scope @param {{ roleId?: string, userId?: string }} [target] */
  const rowFor = (trx, scope, target = {}) => {
    const q = trx('ui_configs').where({ scope });
    if (scope === 'role') q.where({ role_id: target.roleId });
    if (scope === 'user') q.where({ user_id: target.userId });
    return q.forUpdate().first();
  };

  /**
   * Saves one config with optimistic locking. version 0 means "nothing saved yet".
   * @param {import('knex').Knex.Transaction} trx @param {AuthContext} auth
   * @param {{ scope: 'company' | 'role' | 'user', roleId?: string, userId?: string, config: object | null, version: number }} s
   * @param {RequestMeta} meta
   */
  async function save(trx, auth, s, meta) {
    const current = await rowFor(trx, s.scope, s);
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== s.version) {
      throw new AppError(
        'CONFLICT',
        409,
        'Someone else changed these settings just now. Reload and try again.',
      );
    }
    if (s.config === null) {
      if (current) await trx('ui_configs').where({ id: current.id }).del();
    } else if (current) {
      await trx('ui_configs')
        .where({ id: current.id })
        .update({
          config: s.config,
          version: currentVersion + 1,
          updated_by: auth.userId,
          updated_at: trx.fn.now(),
        });
    } else {
      await trx('ui_configs').insert({
        tenant_id: auth.tenantId,
        scope: s.scope,
        role_id: s.roleId ?? null,
        user_id: s.userId ?? null,
        config: s.config,
        updated_by: auth.userId,
      });
    }
    await recordAudit(trx, auth.tenantId, {
      action: s.config === null ? `ui_config.${s.scope}_reset` : `ui_config.${s.scope}_updated`,
      actorUserId: auth.userId,
      entityType: 'ui_config',
      entityId: s.roleId ?? s.userId ?? auth.tenantId,
      oldValues: { config: current?.config ?? null },
      newValues: { config: s.config },
      meta,
    });
  }

  /** @param {import('knex').Knex.Transaction} trx @param {string | null | undefined} fileId */
  async function checkLogo(trx, fileId) {
    if (!fileId) return;
    const file = await trx('tenant_files')
      .where({ id: fileId })
      .whereRaw('module is distinct from ?', ['chat_attachment'])
      .whereNull('deleted_at')
      .first('mime_type');
    if (!file)
      throw new AppError('NOT_FOUND', 404, 'The logo file was not found. Upload it again.');
    if (!LOGO_TYPES.includes(file.mime_type)) {
      throw new AppError('VALIDATION_FAILED', 400, 'The logo must be a PNG, JPG or WebP image.');
    }
  }

  return {
    /** What the signed-in user sees. @param {AuthContext} auth */
    effective: (auth) =>
      inTenant(auth, async (trx) => {
        const company = await trx('ui_configs').where({ scope: 'company' }).first('config');
        const roleIds = await trx('user_roles').where({ user_id: auth.userId }).pluck('role_id');
        const roleRows = roleIds.length
          ? await trx('ui_configs')
              .where({ scope: 'role' })
              .whereIn('role_id', roleIds)
              .select('role_id', 'config')
          : [];
        // A role without its own settings hides nothing.
        const roles = roleIds.map((id) => roleRows.find((r) => r.role_id === id)?.config ?? {});
        const user = await trx('ui_configs')
          .where({ scope: 'user', user_id: auth.userId })
          .first('config');
        return resolveUiConfig({ company: company?.config, roles, user: user?.config });
      }),

    /** Company and per-role settings, for the settings screen. @param {AuthContext} auth */
    list: (auth) =>
      inTenant(auth, async (trx) => {
        const rows = await trx('ui_configs')
          .whereIn('scope', ['company', 'role'])
          .select('scope', 'role_id', 'config', 'version');
        const roles = await trx('roles').select('id', 'name').orderBy('name');
        const company = rows.find((r) => r.scope === 'company');
        return {
          company: { config: company?.config ?? {}, version: company?.version ?? 0 },
          roles: roles.map((role) => {
            const r = rows.find((x) => x.scope === 'role' && x.role_id === role.id);
            return {
              roleId: role.id,
              roleName: role.name,
              config: r?.config ?? {},
              version: r?.version ?? 0,
            };
          }),
        };
      }),

    /** @param {AuthContext} auth @param {unknown} config null resets to default @param {number} version @param {RequestMeta} meta */
    saveCompany: (auth, config, version, meta) =>
      inTenant(auth, async (trx) => {
        const parsed = config === null ? null : companyUiConfigSchema.parse(config);
        await checkLogo(trx, parsed?.logoFileId);
        await save(trx, auth, { scope: 'company', config: parsed, version }, meta);
      }),

    /** @param {AuthContext} auth @param {string} roleId @param {unknown} config @param {number} version @param {RequestMeta} meta */
    saveRole: (auth, roleId, config, version, meta) =>
      inTenant(auth, async (trx) => {
        if (!(await trx('roles').where({ id: roleId }).first('id'))) {
          throw new AppError('NOT_FOUND', 404, 'This role was not found.');
        }
        const parsed = config === null ? null : roleUiConfigSchema.parse(config);
        await save(trx, auth, { scope: 'role', roleId, config: parsed, version }, meta);
      }),

    /** A user's own text size and density. Not versioned: only the user edits it. @param {AuthContext} auth @param {unknown} config @param {RequestMeta} meta */
    saveMine: (auth, config, meta) =>
      inTenant(auth, async (trx) => {
        const parsed = userUiConfigSchema.parse(config);
        const current = await rowFor(trx, 'user', { userId: auth.userId });
        await save(
          trx,
          auth,
          { scope: 'user', userId: auth.userId, config: parsed, version: current?.version ?? 0 },
          meta,
        );
      }),
  };
}

/** @typedef {ReturnType<typeof createUiConfigService>} UiConfigService */
