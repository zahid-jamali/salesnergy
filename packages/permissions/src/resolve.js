// @ts-check
// Turns a user's role grants into their effective permissions. Rules (docs/product/roles-and-hierarchy.md):
// union of all roles, and an explicit deny in any role wins.
import { PERMISSIONS, isPermissionKey } from './keys.js';
import { combineScopes, isScope } from './scopes.js';

/**
 * @typedef {{ key: string, effect: 'allow' | 'deny', scope: import('./scopes.js').Scope | null }} Grant
 * @typedef {Record<string, import('./scopes.js').Scope[] | null>} EffectivePermissions
 *   key -> scopes (scoped permissions) or null (unscoped permission held). Missing key = not allowed.
 */

/** Everything, with the widest scope. Used for the company owner role. Excludes platform.* keys. */
export function allPermissions() {
  /** @type {EffectivePermissions} */
  const out = {};
  for (const [key, info] of Object.entries(PERMISSIONS)) {
    if (key.startsWith('platform.')) continue;
    out[key] = info.scoped ? ['all'] : null;
  }
  return out;
}

/**
 * @param {Grant[]} grants from all of the user's roles
 * @param {{ isOwner?: boolean }} [options]
 * @returns {EffectivePermissions}
 */
export function resolvePermissions(grants, { isOwner = false } = {}) {
  /** @type {Map<string, Set<import('./scopes.js').Scope>>} */
  const allowed = new Map();
  const denied = new Set();

  if (isOwner) {
    for (const [key, info] of Object.entries(PERMISSIONS)) {
      if (key.startsWith('platform.')) continue;
      allowed.set(key, new Set(info.scoped ? ['all'] : []));
    }
  }

  for (const g of grants) {
    // Unknown keys (for example from a removed feature) are ignored, never trusted.
    if (!isPermissionKey(g.key)) continue;
    if (g.effect === 'deny') {
      if (!isOwner) denied.add(g.key);
      continue;
    }
    const set = allowed.get(g.key) ?? new Set();
    if (PERMISSIONS[g.key].scoped && isScope(g.scope)) set.add(g.scope);
    allowed.set(g.key, set);
  }
  /** @type {EffectivePermissions} */
  const out = {};
  for (const [key, scopes] of allowed) {
    if (denied.has(key)) continue;
    if (PERMISSIONS[key].scoped) {
      // A scoped permission without any scope gives nothing.
      if (scopes.size) out[key] = combineScopes(scopes);
    } else {
      out[key] = null;
    }
  }
  return out;
}

/** @param {EffectivePermissions} perms @param {string} key */
export function can(perms, key) {
  return Object.hasOwn(perms, key);
}

/**
 * Removes fields the user may not see. `rules` maps a field name to the field-level permission it needs.
 * @template {Record<string, unknown>} T
 * @param {T} record
 * @param {EffectivePermissions} perms
 * @param {Record<string, string>} rules e.g. { cost: 'sales.quotation.cost.view' }
 * @returns {Partial<T>}
 */
export function visibleFields(record, perms, rules) {
  /** @type {Record<string, unknown>} */
  const out = { ...record };
  for (const [field, key] of Object.entries(rules)) {
    if (!can(perms, key)) delete out[field];
  }
  return /** @type {Partial<T>} */ (out);
}
