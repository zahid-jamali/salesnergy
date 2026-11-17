// @ts-check
// Permissions, data scopes, roles, levels, departments and reporting lines for one company.
// Rules (docs/product/roles-and-hierarchy.md):
// - Union of roles, explicit deny wins. The owner role always has everything and cannot be changed.
// - Nobody can give out more access than they have themselves (no privilege escalation).
// - Only an owner can give or take the owner role, and the company always keeps one active owner.
// - Never check role names in logic; only permissions and scopes.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  DEFAULT_DEPARTMENTS,
  DEFAULT_LEVELS,
  PERMISSIONS,
  ROLE_TEMPLATES,
  can,
  isPermissionKey,
  resolvePermissions,
  scopeCovers,
} from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';

/** @typedef {import('@salesnergy/permissions').Scope} Scope */
/** @typedef {{ userId: string, tenantId: string, sessionId?: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ permissions: Record<string, Scope[] | null>, isOwner: boolean, roles: { id: string, name: string }[] }} Access */
/** @typedef {{ key: string, effect: 'allow' | 'deny', scope: Scope | null }} Grant */

const notFound = (what) => new AppError('NOT_FOUND', 404, `This ${what} was not found.`);
const forbidden = (message = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, message);
const conflict = (message) => new AppError('CONFLICT', 409, message);

/** Turns database rule violations into plain answers. @param {unknown} err @param {Record<string, string>} messages */
function mapDbError(err, messages) {
  const e = /** @type {{ code?: string, constraint?: string, message?: string }} */ (err);
  if (e?.code === '23505') throw conflict(messages.duplicate ?? 'This name is already used.');
  if (e?.code === '23503') throw conflict(messages.inUse ?? 'This is still in use.');
  if (e?.code === '23514' && /loop/.test(e.message ?? '')) {
    throw conflict('This would make someone report to a person below them.');
  }
  throw err;
}

/**
 * Checks grants for problems and, for non-owners, that the actor already has everything they give out.
 * @param {Grant[]} grants @param {Access} actor
 * @param {{ fromSeveralRoles?: boolean }} [options] grants collected from several roles may repeat a key
 */
function checkGrants(grants, actor, { fromSeveralRoles = false } = {}) {
  const seen = new Set();
  for (const g of grants) {
    if (!isPermissionKey(g.key))
      throw new AppError('VALIDATION_FAILED', 400, `Unknown permission: ${g.key}`);
    if (seen.has(g.key) && !fromSeveralRoles) {
      throw new AppError('VALIDATION_FAILED', 400, `Permission listed twice: ${g.key}`);
    }
    seen.add(g.key);
    const scoped = PERMISSIONS[g.key].scoped;
    if (g.effect === 'allow' && scoped !== (g.scope !== null)) {
      throw new AppError(
        'VALIDATION_FAILED',
        400,
        scoped
          ? `Choose whose records "${PERMISSIONS[g.key].label}" covers.`
          : `"${PERMISSIONS[g.key].label}" has no scope.`,
      );
    }
    if (actor.isOwner || g.effect === 'deny') continue;
    if (!can(actor.permissions, g.key) || !scopeCovers(actor.permissions[g.key], g.scope)) {
      throw forbidden(
        `You cannot give "${PERMISSIONS[g.key].label}" because you do not have it yourself.`,
      );
    }
  }
}

/** @param {Grant[]} grants */
const normaliseGrants = (grants) =>
  grants.map((g) => ({
    key: g.key,
    effect: g.effect,
    // A deny covers every scope. A scope on an unscoped permission is an error, reported by checkGrants.
    scope: g.effect === 'deny' ? null : g.scope,
  }));

/**
 * Lifting a deny can open up access from other roles that the actor does not have. A non-owner may only
 * lift a deny on a permission they hold company-wide themselves.
 * @param {string[]} keys denies being removed @param {Access} actor
 */
function checkDenyRemoval(keys, actor) {
  if (actor.isOwner) return;
  for (const key of keys) {
    const wide = PERMISSIONS[key]?.scoped ? 'all' : null;
    if (!can(actor.permissions, key) || !scopeCovers(actor.permissions[key], wide)) {
      throw forbidden(
        `You cannot lift the block on "${PERMISSIONS[key]?.label ?? key}" because you do not have it company-wide.`,
      );
    }
  }
}

/**
 * Changing reporting lines or departments changes whose records team and department scopes cover. Only
 * people whose every scoped permission already covers the whole company may do it, so they cannot widen
 * their own reach this way.
 * @param {Access} actor
 */
function hasCompanyWideAccess(actor) {
  return (
    actor.isOwner || Object.values(actor.permissions).every((v) => v === null || v.includes('all'))
  );
}

/** @param {{ key: string, effect: string }[]} grants */
const denyKeys = (grants) => grants.filter((g) => g.effect === 'deny').map((g) => g.key);

/** @param {{ db: import('knex').Knex }} deps */
export function createAccessService({ db }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => withTenant(db, fn));

  /** @param {import('knex').Knex.Transaction} trx @param {string} userId @returns {Promise<Access>} */
  async function loadAccess(trx, userId) {
    const { roles, grants } = await repo.grantsForUser(trx, userId);
    const isOwner = roles.some((r) => r.is_owner);
    return {
      permissions: resolvePermissions(grants, { isOwner }),
      isOwner,
      roles: roles.map((r) => ({ id: r.id, name: r.name })),
    };
  }

  /**
   * Ids of users whose records the scopes cover. null means the whole company (only for an explicit 'all').
   * Fails closed: missing scopes (for example a route without requirePermission) is a programming error.
   * @param {import('knex').Knex.Transaction} trx @param {AuthContext} auth @param {Scope[]} scopes
   */
  async function visibleUserIds(trx, auth, scopes) {
    if (!Array.isArray(scopes) || scopes.length === 0) {
      throw new Error('visibleUserIds needs the scopes from requirePermission');
    }
    if (scopes.includes('all')) return null;
    const ids = new Set([auth.userId]);
    if (scopes.includes('team')) {
      for (const id of await repo.descendantIds(trx, auth.userId)) ids.add(id);
    } else if (scopes.includes('direct')) {
      for (const id of await repo.directReportIds(trx, auth.userId)) ids.add(id);
    }
    if (scopes.includes('department')) {
      const me = await repo.getUser(trx, auth.userId);
      if (me?.department_id) {
        for (const id of await repo.departmentMemberIds(trx, me.department_id)) ids.add(id);
      }
    }
    return [...ids];
  }

  /** @param {any} u */
  const publicUser = (u) => ({
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    status: u.status,
    levelId: u.level_id,
    departmentId: u.department_id,
    reportsToId: u.reports_to,
    roleIds: u.role_ids,
  });

  /** @param {any} r */
  const publicRole = (r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isOwner: r.is_owner,
    grants: r.grants,
    userCount: r.user_count,
    version: r.version,
  });

  return {
    /** For the authenticate step of a request. @param {AuthContext} auth */
    getAccess: (auth) => inTenant(auth, (trx) => loadAccess(trx, auth.userId)),

    visibleUserIds,

    /**
     * Sets up levels, departments and the template roles for a new company. Safe to call again.
     * @param {import('knex').Knex.Transaction} trx inside the new company's withTenant
     * @param {string} tenantId
     * @returns {Promise<Record<string, string>>} templateKey -> role id
     */
    async seedCompanyAccess(trx, tenantId) {
      /** @type {Record<string, string>} */
      const ids = {};
      const ownerRole = await trx.raw('select ensure_owner_role() as id');
      ids.owner = ownerRole.rows[0].id;
      const existing = await trx('roles').select('id', 'template_key');
      for (const t of ROLE_TEMPLATES) {
        if (t.isOwner) continue;
        const found = existing.find((r) => r.template_key === t.templateKey);
        if (found) {
          ids[t.templateKey] = found.id;
          continue;
        }
        const id = await repo.insertRole(trx, {
          tenantId,
          name: t.name,
          description: t.description,
          templateKey: t.templateKey,
        });
        await repo.replaceGrants(trx, tenantId, id, t.grants);
        ids[t.templateKey] = id;
      }
      if (!(await trx('hierarchy_levels').first('id'))) {
        await trx('hierarchy_levels').insert(
          DEFAULT_LEVELS.map((name, i) => ({ tenant_id: tenantId, name, rank: i + 1 })),
        );
      }
      if (!(await trx('departments').first('id'))) {
        await trx('departments').insert(
          DEFAULT_DEPARTMENTS.map((name, i) => ({ tenant_id: tenantId, name, sort_order: i + 1 })),
        );
      }
      return ids;
    },

    // ---- Users (list and view within scope) ---------------------------------------------------------

    /** @param {AuthContext} auth @param {Scope[]} scopes */
    listUsers: (auth, scopes) =>
      inTenant(auth, async (trx) =>
        (await repo.listUsers(trx, await visibleUserIds(trx, auth, scopes))).map(publicUser),
      ),

    /** Object-level check: 404 (not 403) when outside the scope, so ids cannot be probed. @param {AuthContext} auth @param {Scope[]} scopes @param {string} userId */
    getUser: (auth, scopes, userId) =>
      inTenant(auth, async (trx) => {
        const ids = await visibleUserIds(trx, auth, scopes);
        if (ids && !ids.includes(userId)) throw notFound('person');
        const [u] = await repo.listUsers(trx, [userId]);
        if (!u) throw notFound('person');
        return publicUser(u);
      }),

    // ---- Roles --------------------------------------------------------------------------------------

    /** @param {AuthContext} auth */
    listRoles: (auth) => inTenant(auth, async (trx) => (await repo.listRoles(trx)).map(publicRole)),

    /**
     * @param {AuthContext} auth
     * @param {{ name: string, description?: string | null, grants: Grant[] }} input
     * @param {RequestMeta} meta
     */
    createRole: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const actor = await loadAccess(trx, auth.userId);
        const grants = normaliseGrants(input.grants);
        checkGrants(grants, actor);
        try {
          const id = await repo.insertRole(trx, {
            tenantId: auth.tenantId,
            name: input.name,
            description: input.description,
          });
          await repo.replaceGrants(trx, auth.tenantId, id, grants);
          await recordAudit(trx, auth.tenantId, {
            action: 'role.created',
            actorUserId: auth.userId,
            entityType: 'role',
            entityId: id,
            newValues: { name: input.name, grants },
            meta,
          });
          return publicRole(await repo.getRole(trx, id));
        } catch (err) {
          return mapDbError(err, { duplicate: 'A role with this name already exists.' });
        }
      }),

    /**
     * @param {AuthContext} auth @param {string} roleId
     * @param {{ version: number, name?: string, description?: string | null, grants?: Grant[] }} input
     * @param {RequestMeta} meta
     */
    updateRole: (auth, roleId, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const role = await repo.getRole(trx, roleId);
        if (!role) throw notFound('role');
        if (role.is_owner)
          throw conflict('The Owner role always has everything and cannot be changed.');
        if (role.version !== input.version) {
          throw conflict('Someone else changed this role just now. Reload it and try again.');
        }
        const actor = await loadAccess(trx, auth.userId);
        if (!actor.isOwner && actor.roles.some((r) => r.id === roleId)) {
          throw forbidden(
            'You cannot change a role you have yourself. Ask an owner or another admin.',
          );
        }
        const grants = input.grants ? normaliseGrants(input.grants) : undefined;
        if (grants) {
          checkGrants(grants, actor);
          const kept = new Set(denyKeys(grants));
          checkDenyRemoval(
            denyKeys(role.grants).filter((k) => !kept.has(k)),
            actor,
          );
        }
        try {
          if (input.name !== undefined || input.description !== undefined) {
            await repo.updateRole(trx, roleId, {
              ...(input.name !== undefined && { name: input.name }),
              ...(input.description !== undefined && { description: input.description }),
            });
          }
          if (grants) await repo.replaceGrants(trx, auth.tenantId, roleId, grants);
          await recordAudit(trx, auth.tenantId, {
            action: 'role.updated',
            actorUserId: auth.userId,
            entityType: 'role',
            entityId: roleId,
            oldValues: { name: role.name, grants: role.grants },
            newValues: { name: input.name ?? role.name, grants: grants ?? role.grants },
            meta,
          });
          return publicRole(await repo.getRole(trx, roleId));
        } catch (err) {
          return mapDbError(err, { duplicate: 'A role with this name already exists.' });
        }
      }),

    /** @param {AuthContext} auth @param {string} roleId @param {RequestMeta} meta */
    deleteRole: (auth, roleId, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const role = await repo.getRole(trx, roleId);
        if (!role) throw notFound('role');
        if (role.is_owner) throw conflict('The Owner role cannot be deleted.');
        if (role.user_count > 0) {
          throw conflict(
            `This role is given to ${role.user_count} people. Remove it from them first.`,
          );
        }
        await repo.deleteRole(trx, roleId);
        await recordAudit(trx, auth.tenantId, {
          action: 'role.deleted',
          actorUserId: auth.userId,
          entityType: 'role',
          entityId: roleId,
          oldValues: { name: role.name, grants: role.grants },
          meta,
        });
      }),

    /**
     * Replaces a person's roles.
     * @param {AuthContext} auth @param {string} userId @param {string[]} roleIds @param {RequestMeta} meta
     */
    setUserRoles: (auth, userId, roleIds, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await repo.getUser(trx, userId);
        if (!target) throw notFound('person');
        const unique = [...new Set(roleIds)];
        const roles = await repo.rolesByIds(trx, unique);
        if (roles.length !== unique.length) throw notFound('role');

        const actor = await loadAccess(trx, auth.userId);
        const before = await repo.roleIdsOfUser(trx, userId);
        const added = unique.filter((id) => !before.includes(id));
        const removed = before.filter((id) => !unique.includes(id));
        const changedRoles = await repo.rolesByIds(trx, [...added, ...removed]);
        if (!actor.isOwner) {
          if (userId === auth.userId) {
            throw forbidden('You cannot change your own roles. Ask an owner or another admin.');
          }
          if (changedRoles.some((r) => r.is_owner)) {
            throw forbidden('Only an owner can give or remove the Owner role.');
          }
          // Only people the actor manages, and never an owner.
          const manageScope = actor.permissions['company.user.manage'];
          const manageable = manageScope ? await visibleUserIds(trx, auth, manageScope) : [];
          if (manageable && !manageable.includes(userId)) throw notFound('person');
          if (before.length && (await repo.rolesByIds(trx, before)).some((r) => r.is_owner)) {
            throw forbidden("Only an owner can change an owner's roles.");
          }
          // Roles given or taken away must not cover more than the actor has, and taking away a role
          // that blocks something must not unlock more than the actor has company-wide.
          const changedGrants = /** @type {Grant[]} */ (
            await repo.grantsForRoles(trx, [...added, ...removed])
          );
          checkGrants(
            changedGrants.filter((g) => g.effect === 'allow'),
            actor,
            { fromSeveralRoles: true },
          );
          checkDenyRemoval(denyKeys(await repo.grantsForRoles(trx, removed)), actor);
        }

        await repo.setUserRoles(trx, auth.tenantId, userId, unique);
        if ((await repo.activeOwnerIds(trx)).length === 0) {
          throw conflict('The company must always have at least one active owner.');
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'user.roles_changed',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: { roleIds: before },
          newValues: { roleIds: unique },
          meta,
        });
        const [u] = await repo.listUsers(trx, [userId]);
        return publicUser(u);
      }),

    // ---- Levels, departments and reporting lines ------------------------------------------------------

    /** @param {AuthContext} auth */
    getStructure: (auth) =>
      inTenant(auth, async (trx) => ({
        levels: await repo.listLevels(trx),
        departments: (await repo.listDepartments(trx)).map((d) => ({ id: d.id, name: d.name })),
      })),

    /**
     * Replaces the list of levels (top first). Levels left out are removed if nobody is on them.
     * @param {AuthContext} auth @param {{ id?: string, name: string }[]} levels @param {RequestMeta} meta
     */
    setLevels: (auth, levels, meta) =>
      inTenant(auth, async (trx) => {
        const current = await repo.listLevels(trx);
        const keep = new Set(levels.filter((l) => l.id).map((l) => l.id));
        for (const l of levels) {
          if (l.id && !current.some((c) => c.id === l.id)) throw notFound('level');
        }
        try {
          for (const c of current) {
            if (!keep.has(c.id)) await trx('hierarchy_levels').where({ id: c.id }).del();
          }
          for (const [i, l] of levels.entries()) {
            if (l.id) {
              await trx('hierarchy_levels')
                .where({ id: l.id })
                .update({ name: l.name, rank: i + 1, updated_at: trx.fn.now() });
            } else {
              await trx('hierarchy_levels').insert({
                tenant_id: auth.tenantId,
                name: l.name,
                rank: i + 1,
              });
            }
          }
          await trx.raw('set constraints hierarchy_levels_tenant_rank_key immediate');
        } catch (err) {
          return mapDbError(err, {
            duplicate: 'Two levels have the same name.',
            inUse: 'A level you removed still has people on it. Move them to another level first.',
          });
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'hierarchy.levels_changed',
          actorUserId: auth.userId,
          entityType: 'hierarchy',
          oldValues: { levels: current.map((c) => c.name) },
          newValues: { levels: levels.map((l) => l.name) },
          meta,
        });
        return repo.listLevels(trx);
      }),

    /** @param {AuthContext} auth @param {string} name @param {RequestMeta} meta */
    createDepartment: (auth, name, meta) =>
      inTenant(auth, async (trx) => {
        try {
          const [row] = await trx('departments')
            .insert({ tenant_id: auth.tenantId, name, sort_order: 100 })
            .returning(['id', 'name']);
          await recordAudit(trx, auth.tenantId, {
            action: 'department.created',
            actorUserId: auth.userId,
            entityType: 'department',
            entityId: row.id,
            newValues: { name },
            meta,
          });
          return row;
        } catch (err) {
          return mapDbError(err, { duplicate: 'A department with this name already exists.' });
        }
      }),

    /** @param {AuthContext} auth @param {string} id @param {string} name @param {RequestMeta} meta */
    renameDepartment: (auth, id, name, meta) =>
      inTenant(auth, async (trx) => {
        const dep = await repo.getDepartment(trx, id);
        if (!dep) throw notFound('department');
        try {
          await trx('departments').where({ id }).update({ name, updated_at: trx.fn.now() });
        } catch (err) {
          return mapDbError(err, { duplicate: 'A department with this name already exists.' });
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'department.renamed',
          actorUserId: auth.userId,
          entityType: 'department',
          entityId: id,
          oldValues: { name: dep.name },
          newValues: { name },
          meta,
        });
        return { id, name };
      }),

    /** People in the department are kept, just without a department. @param {AuthContext} auth @param {string} id @param {RequestMeta} meta */
    deleteDepartment: (auth, id, meta) =>
      inTenant(auth, async (trx) => {
        const dep = await repo.getDepartment(trx, id);
        if (!dep) throw notFound('department');
        await trx('users').where({ department_id: id }).update({ department_id: null });
        await trx('departments').where({ id }).del();
        await recordAudit(trx, auth.tenantId, {
          action: 'department.deleted',
          actorUserId: auth.userId,
          entityType: 'department',
          entityId: id,
          oldValues: { name: dep.name },
          meta,
        });
      }),

    /**
     * Level, department and manager of one person. Fields left out stay as they are; null clears them.
     * @param {AuthContext} auth @param {string} userId
     * @param {{ levelId?: string | null, departmentId?: string | null, reportsToId?: string | null }} input
     * @param {RequestMeta} meta
     */
    setPosition: (auth, userId, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await repo.getUser(trx, userId);
        if (!target) throw notFound('person');
        const actor = await loadAccess(trx, auth.userId);
        if (!hasCompanyWideAccess(actor)) {
          throw forbidden(
            'Only people with company-wide access can change who reports to whom or departments.',
          );
        }
        if (!actor.isOwner) {
          const targetRoles = await repo.rolesByIds(trx, await repo.roleIdsOfUser(trx, userId));
          if (targetRoles.some((r) => r.is_owner)) {
            throw forbidden("Only an owner can change an owner's position.");
          }
        }
        const next = {
          level_id: input.levelId === undefined ? target.level_id : input.levelId,
          department_id:
            input.departmentId === undefined ? target.department_id : input.departmentId,
          reports_to: input.reportsToId === undefined ? target.reports_to : input.reportsToId,
        };
        if (next.level_id && !(await repo.getLevel(trx, next.level_id))) throw notFound('level');
        if (next.department_id && !(await repo.getDepartment(trx, next.department_id)))
          throw notFound('department');
        if (next.reports_to && !(await repo.getUser(trx, next.reports_to)))
          throw notFound('manager');
        if (next.level_id && next.reports_to) {
          const level = await repo.getLevel(trx, next.level_id);
          if (level?.rank === 1) throw conflict('People on the top level do not report to anyone.');
        }
        try {
          await repo.updateUserPosition(trx, userId, next);
        } catch (err) {
          return mapDbError(err, {});
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'user.position_changed',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: {
            levelId: target.level_id,
            departmentId: target.department_id,
            reportsToId: target.reports_to,
          },
          newValues: {
            levelId: next.level_id,
            departmentId: next.department_id,
            reportsToId: next.reports_to,
          },
          meta,
        });
        const [u] = await repo.listUsers(trx, [userId]);
        return publicUser(u);
      }),
  };
}

/** @typedef {ReturnType<typeof createAccessService>} AccessService */
