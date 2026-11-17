// @ts-check
// Data scopes, narrowest first. `team` includes `direct`, which includes `own`. `department` is a different
// slice (a functional team) and is combined with the others, not ranked against them.

export const SCOPES = Object.freeze(['own', 'direct', 'team', 'department', 'all']);

/** @typedef {'own' | 'direct' | 'team' | 'department' | 'all'} Scope */

/** @param {unknown} s @returns {s is Scope} */
export function isScope(s) {
  return typeof s === 'string' && SCOPES.includes(s);
}

/**
 * Merges the scopes a user gets for one permission from several roles into the set of scopes that apply.
 * `all` covers everything; `team` covers `direct` and `own`; `direct` covers `own`.
 * @param {Iterable<Scope>} scopes
 * @returns {Scope[]} simplified, sorted list (e.g. ['team', 'department'] or ['all'])
 */
export function combineScopes(scopes) {
  const set = new Set(scopes);
  if (set.has('all')) return ['all'];
  if (set.has('team')) {
    set.delete('direct');
    set.delete('own');
  }
  if (set.has('direct')) set.delete('own');
  return SCOPES.filter((s) => set.has(/** @type {Scope} */ (s)));
}

/**
 * Does `held` cover at least everything `wanted` covers? Used to stop people giving out more access than
 * they have themselves.
 * @param {Scope[] | null} held scopes the actor has (null = unscoped permission held)
 * @param {Scope | null} wanted
 */
export function scopeCovers(held, wanted) {
  if (!held) return wanted === null;
  if (held.includes('all')) return true;
  if (wanted === null) return false;
  if (wanted === 'all') return false;
  if (wanted === 'department') return held.includes('department');
  const rank = { own: 0, direct: 1, team: 2 };
  return held.some((h) => h in rank && rank[h] >= rank[wanted]);
}
