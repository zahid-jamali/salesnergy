// @ts-check
// SQL for roles, permissions, levels, departments and reporting lines. Always called inside withTenant.

/** @typedef {import('knex').Knex.Transaction} Trx */

const USER_FIELDS = [
  'users.id',
  'users.full_name',
  'users.email',
  'users.phone',
  'users.status',
  'users.level_id',
  'users.department_id',
  'users.reports_to',
];

/** Grants of all roles a user holds, plus whether one of them is the owner role. @param {Trx} trx @param {string} userId */
export async function grantsForUser(trx, userId) {
  const roles = await trx('user_roles')
    .join('roles', 'roles.id', 'user_roles.role_id')
    .where('user_roles.user_id', userId)
    .select('roles.id', 'roles.name', 'roles.is_owner');
  const grants = roles.length
    ? await trx('role_permissions')
        .whereIn(
          'role_id',
          roles.map((r) => r.id),
        )
        .select('permission_key as key', 'effect', 'scope')
    : [];
  return { roles, grants };
}

/** @param {Trx} trx @param {string} userId */
export function getUser(trx, userId) {
  return trx('users')
    .select(USER_FIELDS)
    .where('users.id', userId)
    .whereNull('users.deleted_at')
    .first();
}

/**
 * Users, optionally limited to some ids (null = everyone in the company).
 * @param {Trx} trx @param {string[] | null} ids
 */
export async function listUsers(trx, ids) {
  const q = trx('users')
    .select(USER_FIELDS)
    .whereNull('users.deleted_at')
    .orderBy('users.full_name');
  if (ids) q.whereIn('users.id', ids);
  const users = await q;
  const roleRows = users.length
    ? await trx('user_roles')
        .whereIn(
          'user_id',
          users.map((x) => x.id),
        )
        .select('user_id', 'role_id')
    : [];
  return users.map((x) => ({
    ...x,
    role_ids: roleRows.filter((r) => r.user_id === x.id).map((r) => r.role_id),
  }));
}

/** @param {Trx} trx @param {string} userId */
export async function descendantIds(trx, userId) {
  return trx('user_hierarchy')
    .join('users', 'users.id', 'user_hierarchy.descendant_id')
    .where('user_hierarchy.ancestor_id', userId)
    .whereNull('users.deleted_at')
    .pluck('user_hierarchy.descendant_id');
}

/** @param {Trx} trx @param {string} userId */
export async function directReportIds(trx, userId) {
  return trx('users').where({ reports_to: userId }).whereNull('deleted_at').pluck('id');
}

/** @param {Trx} trx @param {string} departmentId */
export async function departmentMemberIds(trx, departmentId) {
  return trx('users').where({ department_id: departmentId }).whereNull('deleted_at').pluck('id');
}

// ---- Roles ----------------------------------------------------------------------------------------------

/** @param {Trx} trx */
export async function listRoles(trx) {
  const roles = await trx('roles')
    .select('id', 'name', 'description', 'is_owner', 'template_key', 'version')
    .orderBy([{ column: 'is_owner', order: 'desc' }, 'name']);
  const perms = await trx('role_permissions').select(
    'role_id',
    'permission_key',
    'effect',
    'scope',
  );
  const counts = await trx('user_roles').select('role_id').count({ n: '*' }).groupBy('role_id');
  return roles.map((r) => ({
    ...r,
    grants: perms
      .filter((p) => p.role_id === r.id)
      .map((p) => ({ key: p.permission_key, effect: p.effect, scope: p.scope })),
    user_count: Number(counts.find((c) => c.role_id === r.id)?.n ?? 0),
  }));
}

/** @param {Trx} trx @param {string} roleId */
export async function getRole(trx, roleId) {
  const roles = await listRoles(trx);
  return roles.find((r) => r.id === roleId);
}

/** @param {Trx} trx @param {string[]} roleIds */
export function rolesByIds(trx, roleIds) {
  return trx('roles').whereIn('id', roleIds).select('id', 'name', 'is_owner');
}

/** @param {Trx} trx @param {string[]} roleIds */
export function grantsForRoles(trx, roleIds) {
  return trx('role_permissions')
    .whereIn('role_id', roleIds)
    .select('permission_key as key', 'effect', 'scope');
}

/** @param {Trx} trx @param {{ tenantId: string, name: string, description?: string | null, templateKey?: string | null }} r */
export async function insertRole(trx, r) {
  const [row] = await trx('roles')
    .insert({
      tenant_id: r.tenantId,
      name: r.name,
      description: r.description ?? null,
      template_key: r.templateKey ?? null,
    })
    .returning('id');
  return /** @type {string} */ (row.id);
}

/** @param {Trx} trx @param {string} roleId @param {{ name?: string, description?: string | null }} fields */
export function updateRole(trx, roleId, fields) {
  return trx('roles')
    .where({ id: roleId })
    .update({ ...fields, updated_at: trx.fn.now(), version: trx.raw('version + 1') });
}

/**
 * @param {Trx} trx @param {string} tenantId @param {string} roleId
 * @param {{ key: string, effect: string, scope: string | null }[]} grants
 */
export async function replaceGrants(trx, tenantId, roleId, grants) {
  await trx('role_permissions').where({ role_id: roleId }).del();
  if (grants.length) {
    await trx('role_permissions').insert(
      grants.map((g) => ({
        tenant_id: tenantId,
        role_id: roleId,
        permission_key: g.key,
        effect: g.effect,
        scope: g.scope,
      })),
    );
  }
}

/** @param {Trx} trx @param {string} roleId */
export function deleteRole(trx, roleId) {
  return trx('roles').where({ id: roleId }).del();
}

/** @param {Trx} trx @param {string} userId */
export function roleIdsOfUser(trx, userId) {
  return trx('user_roles').where({ user_id: userId }).pluck('role_id');
}

/** @param {Trx} trx @param {string} tenantId @param {string} userId @param {string[]} roleIds */
export async function setUserRoles(trx, tenantId, userId, roleIds) {
  await trx('user_roles').where({ user_id: userId }).del();
  if (roleIds.length) {
    await trx('user_roles').insert(
      roleIds.map((roleId) => ({ tenant_id: tenantId, user_id: userId, role_id: roleId })),
    );
  }
}

/** Active users holding the owner role. @param {Trx} trx */
export async function activeOwnerIds(trx) {
  return trx('user_roles')
    .join('roles', 'roles.id', 'user_roles.role_id')
    .join('users', 'users.id', 'user_roles.user_id')
    .where('roles.is_owner', true)
    .where('users.status', 'active')
    .whereNull('users.deleted_at')
    .pluck('users.id');
}

/**
 * Serialises access changes (roles, role assignments, positions) inside one company, so two requests
 * cannot both remove "the other" owner or race around a deny. Released when the transaction ends.
 * @param {Trx} trx @param {string} tenantId
 */
export function lockAccess(trx, tenantId) {
  return trx.raw("select pg_advisory_xact_lock(hashtext('access:' || ?))", [tenantId]);
}

// ---- Levels and departments -----------------------------------------------------------------------------

/** @param {Trx} trx */
export function listLevels(trx) {
  return trx('hierarchy_levels').select('id', 'name', 'rank').orderBy('rank');
}

/** @param {Trx} trx */
export function listDepartments(trx) {
  return trx('departments').select('id', 'name', 'sort_order').orderBy(['sort_order', 'name']);
}

/** @param {Trx} trx @param {string} levelId */
export function getLevel(trx, levelId) {
  return trx('hierarchy_levels').select('id', 'name', 'rank').where({ id: levelId }).first();
}

/** @param {Trx} trx @param {string} departmentId */
export function getDepartment(trx, departmentId) {
  return trx('departments').select('id', 'name').where({ id: departmentId }).first();
}

/** @param {Trx} trx @param {string} userId @param {Record<string, string | null>} fields */
export function updateUserPosition(trx, userId, fields) {
  return trx('users').where({ id: userId }).update(fields);
}
