// @ts-check
// SQL for platform users and sessions. Platform tables have no tenant, so plain db/trx (no withTenant).

/** @typedef {import('knex').Knex | import('knex').Knex.Transaction} Db */

const USER_FIELDS = [
  'id',
  'email',
  'full_name',
  'role',
  'presets',
  'status',
  'two_factor_enabled_at',
  'two_factor_secret_enc',
  'two_factor_last_step',
];

/** @param {Db} db @param {string} email */
export async function findLogin(db, email) {
  const r = await db.raw('select * from platform_find_login(?)', [email]);
  return /** @type {{ user_id: string, password_hash: string, status: string } | undefined} */ (
    r.rows[0]
  );
}

/** @param {Db} db @param {string} id */
export function getUser(db, id) {
  return db('platform_users').select(USER_FIELDS).where({ id }).first();
}

/** Marks a TOTP step used (replay protection) through a database function. @param {Db} db @param {string} id @param {number} step */
export async function claimTotpStep(db, id, step) {
  const r = await db.raw('select platform_claim_totp_step(?, ?) as ok', [id, step]);
  return r.rows[0].ok === true;
}

/** Uses a recovery code once through a database function. @param {Db} db @param {string} userId @param {string} hash */
export async function useRecoveryCode(db, userId, hash) {
  const r = await db.raw('select platform_use_recovery_code(?, ?) as ok', [userId, hash]);
  return r.rows[0].ok === true;
}

/** @param {Db} db @param {{ id: string, userId: string, familyId: string, tokenHash: string, expiresAt: Date, ip?: string, userAgent?: string }} s */
export function insertSession(db, s) {
  return db('platform_sessions').insert({
    id: s.id,
    user_id: s.userId,
    family_id: s.familyId,
    token_hash: s.tokenHash,
    expires_at: s.expiresAt,
    ip: s.ip ?? null,
    user_agent: s.userAgent?.slice(0, 300) ?? null,
  });
}

/** @param {Db} db @param {string} id */
export function getSessionForUpdate(db, id) {
  return db('platform_sessions').select('*').where({ id }).forUpdate().first();
}

/** @param {Db} db @param {string} familyId */
export async function familyStartedAt(db, familyId) {
  const r = await db('platform_sessions')
    .min({ started: 'created_at' })
    .where({ family_id: familyId })
    .first();
  return r?.started ? new Date(r.started) : null;
}

/** @param {Db} db @param {string} id @param {string} reason */
export function revokeSession(db, id, reason) {
  return db('platform_sessions')
    .where({ id })
    .whereNull('revoked_at')
    .update({ revoked_at: db.fn.now(), revoked_reason: reason });
}

/** @param {Db} db @param {string} familyId @param {string} reason */
export function revokeFamily(db, familyId, reason) {
  return db('platform_sessions')
    .where({ family_id: familyId })
    .whereNull('revoked_at')
    .update({ revoked_at: db.fn.now(), revoked_reason: reason });
}

/** @param {Db} db @param {string} userId @param {string} reason */
export function revokeUserSessions(db, userId, reason) {
  return db('platform_sessions')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .update({ revoked_at: db.fn.now(), revoked_reason: reason });
}

/** Is this login still valid, and the user still active with 2FA on? @param {Db} db @param {string} familyId @param {string} userId */
export async function isFamilyActive(db, familyId, userId) {
  const r = await db('platform_sessions')
    .join('platform_users', 'platform_users.id', 'platform_sessions.user_id')
    .where({ 'platform_sessions.family_id': familyId, 'platform_sessions.user_id': userId })
    .whereNull('platform_sessions.revoked_at')
    .where('platform_sessions.expires_at', '>', db.fn.now())
    .where('platform_users.status', 'active')
    .whereNotNull('platform_users.two_factor_enabled_at')
    .first(db.raw('1 as ok'));
  return Boolean(r);
}

/**
 * @param {Db} db
 * @param {{ action: string, actorId?: string | null, entityType?: string, entityId?: string | null, tenantId?: string | null, oldValues?: object, newValues?: object, meta?: { ip?: string, userAgent?: string, requestId?: string } }} e
 */
export function audit(db, e) {
  return db('platform_audit_log').insert({
    actor_platform_id: e.actorId ?? null,
    action: e.action,
    entity_type: e.entityType ?? null,
    entity_id: e.entityId ?? null,
    tenant_id: e.tenantId ?? null,
    old_values: e.oldValues ?? null,
    new_values: e.newValues ?? null,
    ip: e.meta?.ip ?? null,
    user_agent: e.meta?.userAgent?.slice(0, 300) ?? null,
    request_id: e.meta?.requestId ?? null,
  });
}
