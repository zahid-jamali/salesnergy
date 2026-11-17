// @ts-check
// SQL for the auth module. Functions that take `trx` must be called inside withTenant.

/** @typedef {import('knex').Knex} Knex */
/** @typedef {import('knex').Knex.Transaction} Trx */

const USER_FIELDS = [
  'users.id',
  'users.tenant_id',
  'users.full_name',
  'users.email',
  'users.phone',
  'users.status',
  'users.two_factor_enabled_at',
  'users.email_verified_at',
  'users.phone_verified_at',
];

/**
 * Pre-login lookup through the SECURITY DEFINER function (no tenant context yet).
 * @param {Knex} db
 * @param {string} companyCode
 * @param {string} identifier
 */
export async function findLogin(db, companyCode, identifier) {
  const r = await db.raw('select * from auth_find_login(?, ?)', [companyCode, identifier]);
  return /** @type {{ user_id: string, tenant_id: string, password_hash: string, user_status: string, tenant_status: string } | undefined} */ (
    r.rows[0]
  );
}

/** @param {Trx} trx @param {string} userId */
export function getUser(trx, userId) {
  return trx('users')
    .join('tenants', 'tenants.id', 'users.tenant_id')
    .select([
      ...USER_FIELDS,
      'tenants.code as company_code',
      'tenants.name as company_name',
      'tenants.status as tenant_status',
    ])
    .where('users.id', userId)
    .whereNull('users.deleted_at')
    .first();
}

/** @param {Trx} trx @param {string} userId */
export function getTwoFactorState(trx, userId) {
  return trx('users')
    .select(
      'two_factor_secret_enc',
      'two_factor_pending_enc',
      'two_factor_enabled_at',
      'two_factor_last_step',
    )
    .where({ id: userId })
    .whereNull('deleted_at')
    .first();
}

/**
 * @param {Trx} trx
 * @param {string} userId
 * @param {Record<string, unknown>} fields two_factor_* columns only
 */
export function updateTwoFactor(trx, userId, fields) {
  return trx('users').where({ id: userId }).update(fields);
}

/**
 * Stores a TOTP step as used, only if it is newer than the last one (prevents replay, also under races).
 * @param {Trx} trx @param {string} userId @param {number} step
 */
export async function claimTotpStep(trx, userId, step) {
  const n = await trx('users')
    .where({ id: userId })
    .andWhere((q) => q.whereNull('two_factor_last_step').orWhere('two_factor_last_step', '<', step))
    .update({ two_factor_last_step: step });
  return n === 1;
}

/**
 * @param {Trx} trx
 * @param {{ id: string, tenantId: string, userId: string, familyId: string, tokenHash: string, expiresAt: Date, ip?: string, userAgent?: string }} s
 */
export function insertSession(trx, s) {
  return trx('sessions').insert({
    id: s.id,
    tenant_id: s.tenantId,
    user_id: s.userId,
    family_id: s.familyId,
    token_hash: s.tokenHash,
    expires_at: s.expiresAt,
    ip: s.ip ?? null,
    user_agent: s.userAgent?.slice(0, 300) ?? null,
  });
}

/** @param {Trx} trx @param {string} id */
export function getSessionForUpdate(trx, id) {
  return trx('sessions').select('*').where({ id }).forUpdate().first();
}

/** @param {Trx} trx @param {string} familyId */
export async function familyStartedAt(trx, familyId) {
  const r = await trx('sessions')
    .min({ started: 'created_at' })
    .where({ family_id: familyId })
    .first();
  return r?.started ? new Date(r.started) : null;
}

/** @param {Trx} trx @param {string} id @param {string} reason */
export function revokeSession(trx, id, reason) {
  return trx('sessions')
    .where({ id })
    .whereNull('revoked_at')
    .update({ revoked_at: trx.fn.now(), revoked_reason: reason });
}

/** @param {Trx} trx @param {string} familyId @param {string} reason */
export function revokeFamily(trx, familyId, reason) {
  return trx('sessions')
    .where({ family_id: familyId })
    .whereNull('revoked_at')
    .update({ revoked_at: trx.fn.now(), revoked_reason: reason });
}

/** Revokes one login of this user only. @param {Trx} trx @param {string} userId @param {string} familyId @param {string} reason */
export function revokeUserFamily(trx, userId, familyId, reason) {
  return trx('sessions')
    .where({ user_id: userId, family_id: familyId })
    .whereNull('revoked_at')
    .update({ revoked_at: trx.fn.now(), revoked_reason: reason });
}

/**
 * @param {Trx} trx @param {string} userId @param {string} reason
 * @param {string} [exceptFamilyId] keep this login (e.g. the one that changed the password)
 */
export function revokeUserSessions(trx, userId, reason, exceptFamilyId) {
  const q = trx('sessions').where({ user_id: userId }).whereNull('revoked_at');
  if (exceptFamilyId) q.whereNot({ family_id: exceptFamilyId });
  return q.update({ revoked_at: trx.fn.now(), revoked_reason: reason });
}

/** Is this login (family) still active? @param {Trx} trx @param {string} familyId @param {string} userId */
export async function isFamilyActive(trx, familyId, userId) {
  const r = await trx('sessions')
    .join('users', 'users.id', 'sessions.user_id')
    .join('tenants', 'tenants.id', 'sessions.tenant_id')
    .where({ 'sessions.family_id': familyId, 'sessions.user_id': userId })
    .whereNull('sessions.revoked_at')
    .where('sessions.expires_at', '>', trx.fn.now())
    .where('users.status', 'active')
    .whereNull('users.deleted_at')
    .whereIn('tenants.status', ['active', 'draft'])
    .first(trx.raw('1 as ok'));
  return Boolean(r);
}

/** Active logins of a user, one row per family. @param {Trx} trx @param {string} userId */
export function listActiveFamilies(trx, userId) {
  return trx('sessions')
    .select('family_id')
    .min({ started_at: 'created_at' })
    .max({ last_seen_at: trx.raw('coalesce(last_used_at, created_at)') })
    .select(trx.raw('(array_agg(ip order by created_at desc))[1] as ip'))
    .select(trx.raw('(array_agg(user_agent order by created_at desc))[1] as user_agent'))
    .where({ user_id: userId })
    .groupBy('family_id')
    .havingRaw('bool_or(revoked_at is null and expires_at > now())')
    .orderBy('last_seen_at', 'desc');
}

/** @param {Trx} trx @param {{ id: string, tenantId: string, userId: string, tokenHash: string, expiresAt: Date, ip?: string }} t */
export function insertResetToken(trx, t) {
  return trx('password_reset_tokens').insert({
    id: t.id,
    tenant_id: t.tenantId,
    user_id: t.userId,
    token_hash: t.tokenHash,
    expires_at: t.expiresAt,
    ip: t.ip ?? null,
  });
}

/** @param {Trx} trx @param {string} id */
export function getResetTokenForUpdate(trx, id) {
  return trx('password_reset_tokens').select('*').where({ id }).forUpdate().first();
}

/** Marks this and every other open reset token of the user as used. @param {Trx} trx @param {string} userId */
export function useAllResetTokens(trx, userId) {
  return trx('password_reset_tokens')
    .where({ user_id: userId })
    .whereNull('used_at')
    .update({ used_at: trx.fn.now() });
}

/** @param {Trx} trx @param {string} userId @param {string} passwordHash */
export async function setPassword(trx, userId, passwordHash) {
  const r = await trx.raw('select auth_set_password(?, ?) as ok', [userId, passwordHash]);
  return r.rows[0].ok === true;
}

/** @param {Trx} trx @param {string} userId */
export async function getPasswordHashViaLogin(trx, userId) {
  // The app role cannot read password_hash; re-use the login lookup with the user's own code + identifier.
  const u = await trx('users')
    .join('tenants', 'tenants.id', 'users.tenant_id')
    .select('tenants.code', 'users.email', 'users.phone')
    .where('users.id', userId)
    .first();
  if (!u) return null;
  const r = await trx.raw('select * from auth_find_login(?, ?)', [u.code, u.email ?? u.phone]);
  const row = r.rows[0];
  return row && row.user_id === userId ? /** @type {string} */ (row.password_hash) : null;
}

/** @param {Trx} trx @param {string} tenantId @param {string} userId @param {string[]} hashes */
export async function replaceRecoveryCodes(trx, tenantId, userId, hashes) {
  await trx('user_recovery_codes').where({ user_id: userId }).del();
  if (hashes.length) {
    await trx('user_recovery_codes').insert(
      hashes.map((h) => ({ tenant_id: tenantId, user_id: userId, code_hash: h })),
    );
  }
}

/** Uses a recovery code once. @param {Trx} trx @param {string} userId @param {string} hash */
export async function useRecoveryCode(trx, userId, hash) {
  const n = await trx('user_recovery_codes')
    .where({ user_id: userId, code_hash: hash })
    .whereNull('used_at')
    .update({ used_at: trx.fn.now() });
  return n === 1;
}

/**
 * Creates draft tenant and owner user via SECURITY DEFINER function.
 * @param {Knex} db
 * @param {{ companyCode: string, fullName: string, email: string, phone: string, passwordHash: string }} input
 */
export async function signupOwner(db, { companyCode, fullName, email, phone, passwordHash }) {
  const r = await db.raw('select * from auth_signup_owner(?, ?, ?, ?, ?)', [
    companyCode,
    fullName,
    email,
    phone,
    passwordHash,
  ]);
  return /** @type {{ tenant_id: string, user_id: string, company_code: string }} */ (r.rows[0]);
}

/**
 * Creates a verification code record.
 * @param {Trx} trx
 * @param {{
 *   tenantId: string,
 *   userId: string,
 *   channel: 'email' | 'sms',
 *   target: string,
 *   codeHash: string,
 *   tokenHash?: string,
 *   expiresAt: Date,
 *   resendAvailableAt: Date,
 * }} data
 */
export function insertVerificationCode(trx, data) {
  return trx('verification_codes').insert({
    tenant_id: data.tenantId,
    user_id: data.userId,
    channel: data.channel,
    target: data.target,
    code_hash: data.codeHash,
    token_hash: data.tokenHash ?? null,
    expires_at: data.expiresAt,
    resend_available_at: data.resendAvailableAt,
  });
}

/**
 * Finds the latest active verification code for a user and channel.
 * @param {Trx} trx
 * @param {string} userId
 * @param {'email' | 'sms'} channel
 */
export function getLatestActiveVerificationCode(trx, userId, channel) {
  return trx('verification_codes')
    .where({ user_id: userId, channel })
    .whereNull('used_at')
    .where('expires_at', '>', trx.fn.now())
    .orderBy('created_at', 'desc')
    .first();
}

/**
 * Finds an active verification record by token hash.
 * @param {Trx} trx
 * @param {string} tokenHash
 */
export function getVerificationByTokenHash(trx, tokenHash) {
  return trx('verification_codes')
    .where({ token_hash: tokenHash })
    .whereNull('used_at')
    .where('expires_at', '>', trx.fn.now())
    .first();
}

/**
 * Increments attempt count on a verification code.
 * @param {Trx} trx
 * @param {string} codeId
 */
export function incrementVerificationAttempts(trx, codeId) {
  return trx('verification_codes').where({ id: codeId }).increment('attempts', 1);
}

/**
 * Marks a verification code as used.
 * @param {Trx} trx
 * @param {string} codeId
 */
export function markVerificationCodeUsed(trx, codeId) {
  return trx('verification_codes').where({ id: codeId }).update({ used_at: trx.fn.now() });
}

/**
 * Marks user email verified.
 * @param {Trx} trx
 * @param {string} userId
 */
export function markUserEmailVerified(trx, userId) {
  return trx('users').where({ id: userId }).update({ email_verified_at: trx.fn.now() });
}

/**
 * Marks user phone verified.
 * @param {Trx} trx
 * @param {string} userId
 */
export function markUserPhoneVerified(trx, userId) {
  return trx('users').where({ id: userId }).update({ phone_verified_at: trx.fn.now() });
}
