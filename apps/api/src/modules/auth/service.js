// @ts-check
// Login, sessions, password reset/change and 2FA for company users.
// Rules: never reveal whether a company code, email or phone exists; count and lock repeated failures;
// every tenant read/write runs inside withTenant; every security event is audited.
import { hkdfSync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  generateCompanyCode,
  normalizeCompanyCode,
  runInTenantContext,
  withTenant,
} from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { createSmsProvider } from '../../lib/sms.js';
import { recordAudit } from '../audit/service.js';
import { hashPassword, passwordProblem, verifyDummyPassword, verifyPassword } from './password.js';
import { LIMITS, createRateLimiter, rateKey } from './rate-limit.js';
import * as repo from './repository.js';
import { createSecretBox } from './secret-box.js';
import { newOpaqueToken, parseOpaqueToken, sameHash, sha256 } from './tokens.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 14 * DAY_MS; // sliding: each refresh extends by 14 days...
const LOGIN_MAX_AGE_MS = 30 * DAY_MS; // ...but one login never lasts more than 30 days
const RESET_TTL_MS = 30 * 60 * 1000;
// Two tabs may refresh with the same token at once; the loser gets a plain 401 instead of a reuse alarm.
const ROTATION_GRACE_MS = 10 * 1000;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ userId: string, tenantId: string, sessionId: string }} AuthContext */

const invalidLogin = () =>
  new AppError('INVALID_LOGIN', 401, 'The company code, email/phone or password is not correct.');
const sessionExpired = () =>
  new AppError('SESSION_EXPIRED', 401, 'Your session has ended. Please sign in again.');
const invalidCode = () => new AppError('INVALID_CODE', 401, 'The code is not correct.');
/** @param {number} seconds */
const tooMany = (seconds) =>
  new AppError(
    'TOO_MANY_ATTEMPTS',
    429,
    `Too many attempts. Please try again in ${Math.max(1, Math.ceil(seconds / 60))} minute(s).`,
    { retryAfterSeconds: seconds },
  );

/** @param {import('../../lib/config.js').Config} config */
function twoFactorKey(config) {
  if (config.TWO_FACTOR_ENCRYPTION_KEY)
    return Buffer.from(config.TWO_FACTOR_ENCRYPTION_KEY, 'base64');
  // Development only (production config requires the key).
  return Buffer.from(hkdfSync('sha256', config.JWT_ACCESS_SECRET, 'salesnergy', '2fa-dev-key', 32));
}

/** @param {string} raw */
const normalizeIdentifier = (raw) => {
  const v = raw.trim();
  return v.includes('@') ? v.toLowerCase() : v;
};

function newRecoveryCode() {
  let s = '';
  for (let i = 0; i < 10; i += 1) s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
/** @param {string} code */
const recoveryHash = (code) => sha256(code.replace(/[\s-]/g, '').toUpperCase());

/** @param {any} u */
function publicUser(u) {
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    companyCode: u.company_code,
    companyName: u.company_name,
    twoFactorEnabled: Boolean(u.two_factor_enabled_at),
    emailVerified: Boolean(u.email_verified_at),
    phoneVerified: Boolean(u.phone_verified_at),
    tenantStatus: u.tenant_status || 'active',
  };
}

/**
 * @param {{
 *   db: import('knex').Knex,
 *   config: import('../../lib/config.js').Config,
 *   logger: import('pino').Logger,
 *   mailer: import('../../lib/mailer.js').Mailer,
 *   tokens: ReturnType<typeof import('./tokens.js').createTokenService>,
 *   now?: () => Date,
 * }} deps
 */
export function createAuthService({
  db,
  config,
  logger,
  mailer,
  sms = createSmsProvider(config, logger),
  tokens,
  now = () => new Date(),
}) {
  const limiter = createRateLimiter(db);
  const box = createSecretBox(twoFactorKey(config));

  /**
   * @template T
   * @param {string} tenantId @param {string | undefined} userId
   * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (tenantId, userId, fn) =>
    runInTenantContext({ tenantId, userId }, () => withTenant(db, fn));

  /** @param {string} key @param {{ max: number, window: number, block: number }} limit */
  /**
   * Runs work after the response has been sent (audit for failed logins, forgot-password), so response
   * time does not reveal whether an account exists. Failures are logged without personal data.
   * @param {string} label @param {() => Promise<unknown>} fn
   */
  function later(label, fn) {
    setImmediate(() => {
      fn().catch((err) => logger.error({ err: err?.message }, `${label} failed`));
    });
  }

  /** @param {string} key @param {{ max: number, window: number, block: number }} limit */
  async function hitOrThrow(key, limit) {
    const wait = await limiter.hit(key, limit);
    if (wait > 0) throw tooMany(wait);
  }

  /**
   * @param {import('knex').Knex.Transaction} trx
   * @param {{ tenantId: string, userId: string, familyId: string, familyStart: Date, meta: RequestMeta }} s
   */
  async function issueSession(trx, { tenantId, userId, familyId, familyStart, meta }) {
    const id = randomUUID();
    const { token, hash } = newOpaqueToken(tenantId, id);
    const nowMs = now().getTime();
    const expiresAt = new Date(
      Math.min(nowMs + REFRESH_TTL_MS, familyStart.getTime() + LOGIN_MAX_AGE_MS),
    );
    await repo.insertSession(trx, {
      id,
      tenantId,
      userId,
      familyId,
      tokenHash: hash,
      expiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const accessToken = await tokens.signAccessToken({ userId, tenantId, sessionId: familyId });
    return { accessToken, refreshToken: token, refreshExpiresAt: expiresAt };
  }

  /**
   * TOTP code (6 digits) or a recovery code.
   * @param {import('knex').Knex.Transaction} trx @param {string} userId @param {any} state @param {string} code
   */
  async function checkSecondFactor(trx, userId, state, code) {
    const clean = String(code ?? '').trim();
    if (/^\d{6}$/.test(clean)) {
      const secret = box.open(state.two_factor_secret_enc);
      const step = verifyTotp(secret, clean, {
        nowMs: now().getTime(),
        lastUsedStep:
          state.two_factor_last_step === null ? null : Number(state.two_factor_last_step),
      });
      return step !== null && (await repo.claimTotpStep(trx, userId, step));
    }
    if (/^[A-Za-z0-9]{5}-?[A-Za-z0-9]{5}$/.test(clean)) {
      return repo.useRecoveryCode(trx, userId, recoveryHash(clean));
    }
    return false;
  }

  /** Background part of forgotPassword. @param {string} code @param {string} email @param {RequestMeta} meta */
  async function sendResetLink(code, email, meta) {
    if ((await limiter.hit(rateKey('forgot:acct', code, email), LIMITS.forgotPerAccount)) > 0)
      return;
    const row = await repo.findLogin(db, code, email);
    if (!row || row.user_status !== 'active' || row.tenant_status !== 'active') return;

    const mail = await inTenant(row.tenant_id, undefined, async (trx) => {
      const user = await repo.getUser(trx, row.user_id);
      if (!user?.email || user.email !== email) return null;
      const id = randomUUID();
      const { token, hash } = newOpaqueToken(row.tenant_id, id);
      await repo.insertResetToken(trx, {
        id,
        tenantId: row.tenant_id,
        userId: user.id,
        tokenHash: hash,
        expiresAt: new Date(now().getTime() + RESET_TTL_MS),
        ip: meta.ip,
      });
      await recordAudit(trx, row.tenant_id, {
        action: 'auth.password_reset_requested',
        entityType: 'user',
        entityId: user.id,
        meta,
      });
      // The token sits in the URL fragment, so it never reaches server logs or Referer headers.
      const link = `${config.WEB_APP_URL.replace(/\/$/, '')}/reset-password#token=${encodeURIComponent(token)}`;
      return {
        to: user.email,
        subject: 'Reset your Salesnergy password',
        text:
          `Hello ${user.full_name},\n\n` +
          `Someone asked to reset the password for your Salesnergy account (company code ${user.company_code}).\n` +
          `To choose a new password, open this link within 30 minutes:\n\n${link}\n\n` +
          `If you did not ask for this, you can ignore this email. Your password will not change.\n`,
      };
    });
    if (mail) await mailer.send(mail);
  }

  return {
    /**
     * @param {{ companyCode: string, identifier: string, password: string }} input
     * @param {RequestMeta} meta
     */
    async login(input, meta) {
      await hitOrThrow(rateKey('login:ip', meta.ip ?? 'unknown'), LIMITS.loginPerIp);
      const code = normalizeCompanyCode(input.companyCode);
      const identifier = normalizeIdentifier(input.identifier);
      const accountKey = rateKey('login:acct', code ?? input.companyCode, identifier);
      // Count the attempt before checking the password (atomic), so parallel requests cannot slip past
      // the lockout. A successful login clears the counter.
      await hitOrThrow(accountKey, LIMITS.loginFailuresPerAccount);

      const row = code ? await repo.findLogin(db, code, identifier) : undefined;
      const ok = row
        ? await verifyPassword(row.password_hash, input.password)
        : await verifyDummyPassword(input.password);

      if (!row || !ok) {
        if (row) {
          // Written after the response so a real account does not answer slower than an unknown one.
          later('failed login audit', () =>
            inTenant(row.tenant_id, undefined, (trx) =>
              recordAudit(trx, row.tenant_id, {
                action: 'auth.login_failed',
                entityType: 'user',
                entityId: row.user_id,
                meta,
              }),
            ),
          );
        }
        throw invalidLogin();
      }
      await limiter.reset(accountKey);

      // The password was right, so these messages reveal nothing to an attacker.
      if (row.tenant_status !== 'active' && row.tenant_status !== 'draft') {
        throw new AppError(
          'COMPANY_NOT_ACTIVE',
          403,
          'This company account is not active. Please contact Salesnergy support.',
        );
      }
      if (row.user_status !== 'active') {
        throw new AppError(
          'ACCOUNT_NOT_ACTIVE',
          403,
          'Your account is not active. Please ask your company admin.',
        );
      }

      return inTenant(row.tenant_id, row.user_id, async (trx) => {
        const user = await repo.getUser(trx, row.user_id);
        if (!user) throw invalidLogin();
        if (user.two_factor_enabled_at) {
          const challengeToken = await tokens.signChallengeToken({
            userId: user.id,
            tenantId: user.tenant_id,
          });
          return { twoFactorRequired: true, challengeToken };
        }
        const session = await issueSession(trx, {
          tenantId: user.tenant_id,
          userId: user.id,
          familyId: randomUUID(),
          familyStart: now(),
          meta,
        });
        await recordAudit(trx, user.tenant_id, {
          action: 'auth.login',
          actorUserId: user.id,
          entityType: 'user',
          entityId: user.id,
          meta,
        });
        return { twoFactorRequired: false, ...session, user: publicUser(user) };
      });
    },

    /**
     * @param {{ challengeToken: string, code: string }} input
     * @param {RequestMeta} meta
     */
    async completeTwoFactor(input, meta) {
      const challenge = await tokens.verifyChallengeToken(input.challengeToken);
      if (!challenge) {
        throw new AppError(
          'CHALLENGE_EXPIRED',
          401,
          'Your sign-in has expired. Please sign in again.',
        );
      }
      await hitOrThrow(rateKey('2fa:ip', meta.ip ?? 'unknown'), LIMITS.twoFactorPerIp);
      const key = rateKey('2fa', challenge.userId);
      // Counted before checking the code so parallel guesses cannot get past the limit.
      await hitOrThrow(key, LIMITS.twoFactorFailuresPerUser);

      const result = await inTenant(challenge.tenantId, challenge.userId, async (trx) => {
        const user = await repo.getUser(trx, challenge.userId);
        const state = user && (await repo.getTwoFactorState(trx, user.id));
        if (
          !user ||
          user.status !== 'active' ||
          user.tenant_status !== 'active' ||
          !state?.two_factor_enabled_at
        ) {
          throw sessionExpired();
        }
        if (!(await checkSecondFactor(trx, user.id, state, input.code))) {
          await recordAudit(trx, user.tenant_id, {
            action: 'auth.2fa_failed',
            actorUserId: user.id,
            entityType: 'user',
            entityId: user.id,
            meta,
          });
          return null;
        }
        const session = await issueSession(trx, {
          tenantId: user.tenant_id,
          userId: user.id,
          familyId: randomUUID(),
          familyStart: now(),
          meta,
        });
        await recordAudit(trx, user.tenant_id, {
          action: 'auth.login',
          actorUserId: user.id,
          entityType: 'user',
          entityId: user.id,
          newValues: { twoFactor: true },
          meta,
        });
        return { twoFactorRequired: false, ...session, user: publicUser(user) };
      });

      if (!result) throw invalidCode();
      await limiter.reset(key);
      return result;
    },

    /**
     * Rotates the refresh token. Using an already-rotated token again ends the whole login (theft signal).
     * @param {string | undefined} refreshToken
     * @param {RequestMeta} meta
     */
    async refresh(refreshToken, meta) {
      await hitOrThrow(rateKey('refresh:ip', meta.ip ?? 'unknown'), LIMITS.refreshPerIp);
      const parsed = parseOpaqueToken(refreshToken);
      if (!parsed) throw sessionExpired();

      const outcome = await inTenant(parsed.tenantId, undefined, async (trx) => {
        const s = await repo.getSessionForUpdate(trx, parsed.id);
        if (!s || !sameHash(s.token_hash, parsed.secretHash)) return { error: true };
        if (s.revoked_at) {
          const sinceRevoked = now().getTime() - new Date(s.revoked_at).getTime();
          if (s.revoked_reason === 'rotated' && sinceRevoked <= ROTATION_GRACE_MS) {
            // Another tab refreshed a moment ago and already holds the new cookie.
            return { error: true, race: true };
          }
          if (s.revoked_reason === 'rotated') {
            await repo.revokeFamily(trx, s.family_id, 'reuse_detected');
            await recordAudit(trx, s.tenant_id, {
              action: 'auth.refresh_reuse_detected',
              actorUserId: s.user_id,
              entityType: 'session',
              entityId: s.family_id,
              meta,
            });
          }
          return { error: true };
        }
        if (
          new Date(s.expires_at) <= now() ||
          !(await repo.isFamilyActive(trx, s.family_id, s.user_id))
        ) {
          return { error: true };
        }
        await repo.revokeSession(trx, s.id, 'rotated');
        const familyStart = (await repo.familyStartedAt(trx, s.family_id)) ?? now();
        const session = await issueSession(trx, {
          tenantId: s.tenant_id,
          userId: s.user_id,
          familyId: s.family_id,
          familyStart,
          meta,
        });
        const user = await repo.getUser(trx, s.user_id);
        return { error: false, result: { ...session, user: publicUser(user) } };
      });
      // Thrown after the transaction so a reuse alarm is saved, not rolled back.
      if (outcome.race) {
        throw new AppError(
          'REFRESH_RACE',
          409,
          'Your session was just refreshed. Please try again.',
        );
      }
      if (outcome.error || !outcome.result) throw sessionExpired();
      return outcome.result;
    },

    /** Ends the login that owns this refresh token. Silent if the token is unknown. @param {string | undefined} refreshToken @param {RequestMeta} meta */
    async logout(refreshToken, meta) {
      const parsed = parseOpaqueToken(refreshToken);
      if (!parsed) return;
      await inTenant(parsed.tenantId, undefined, async (trx) => {
        const s = await repo.getSessionForUpdate(trx, parsed.id);
        if (!s || !sameHash(s.token_hash, parsed.secretHash)) return;
        await repo.revokeFamily(trx, s.family_id, 'logout');
        await recordAudit(trx, s.tenant_id, {
          action: 'auth.logout',
          actorUserId: s.user_id,
          entityType: 'session',
          entityId: s.family_id,
          meta,
        });
      });
    },

    /** @param {AuthContext} auth @param {RequestMeta} meta */
    async logoutAll(auth, meta) {
      await inTenant(auth.tenantId, auth.userId, async (trx) => {
        await repo.revokeUserSessions(trx, auth.userId, 'logout_all');
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.logout_all',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
      });
    },

    /** @param {AuthContext} auth */
    async listSessions(auth) {
      const rows = await inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.listActiveFamilies(trx, auth.userId),
      );
      return rows.map((r) => ({
        id: r.family_id,
        startedAt: r.started_at,
        lastSeenAt: r.last_seen_at,
        ip: r.ip,
        userAgent: r.user_agent,
        current: r.family_id === auth.sessionId,
      }));
    },

    /** @param {AuthContext} auth @param {string} familyId @param {RequestMeta} meta */
    async revokeSession(auth, familyId, meta) {
      const n = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const count = await repo.revokeUserFamily(trx, auth.userId, familyId, 'revoked_by_user');
        if (count) {
          await recordAudit(trx, auth.tenantId, {
            action: 'auth.session_revoked',
            actorUserId: auth.userId,
            entityType: 'session',
            entityId: familyId,
            meta,
          });
        }
        return count;
      });
      if (!n) throw new AppError('NOT_FOUND', 404, 'This session was not found.');
    },

    /**
     * Always resolves the same way, whether or not the account exists.
     * @param {{ companyCode: string, email: string }} input
     * @param {RequestMeta} meta
     */
    async forgotPassword(input, meta) {
      await hitOrThrow(rateKey('forgot:ip', meta.ip ?? 'unknown'), LIMITS.forgotPerIp);
      const code = normalizeCompanyCode(input.companyCode);
      const email = input.email.trim().toLowerCase();
      if (!code) return;
      // Everything below runs after the response, so timing is the same for real and unknown accounts.
      later('password reset request', () => sendResetLink(code, email, meta));
    },

    /**
     * @param {{ token: string, newPassword: string }} input
     * @param {RequestMeta} meta
     */
    async resetPassword(input, meta) {
      await hitOrThrow(rateKey('reset:ip', meta.ip ?? 'unknown'), LIMITS.resetPerIp);
      const invalidLink = () =>
        new AppError(
          'RESET_LINK_INVALID',
          400,
          'This reset link is not valid or has expired. Please ask for a new one.',
        );
      const parsed = parseOpaqueToken(input.token);
      if (!parsed) throw invalidLink();

      await inTenant(parsed.tenantId, undefined, async (trx) => {
        const t = await repo.getResetTokenForUpdate(trx, parsed.id);
        if (
          !t ||
          !sameHash(t.token_hash, parsed.secretHash) ||
          t.used_at ||
          new Date(t.expires_at) <= now()
        ) {
          throw invalidLink();
        }
        const user = await repo.getUser(trx, t.user_id);
        if (!user || user.status !== 'active' || user.tenant_status !== 'active')
          throw invalidLink();
        const problem = passwordProblem(input.newPassword, {
          email: user.email,
          companyCode: user.company_code,
          fullName: user.full_name,
        });
        if (problem) throw new AppError('WEAK_PASSWORD', 400, problem);
        if (!(await repo.setPassword(trx, user.id, await hashPassword(input.newPassword))))
          throw invalidLink();
        await repo.useAllResetTokens(trx, user.id);
        await repo.revokeUserSessions(trx, user.id, 'password_changed');
        await recordAudit(trx, user.tenant_id, {
          action: 'auth.password_reset',
          actorUserId: user.id,
          entityType: 'user',
          entityId: user.id,
          meta,
        });
      });
    },

    /**
     * Keeps the current login, ends all others.
     * @param {AuthContext} auth
     * @param {{ currentPassword: string, newPassword: string }} input
     * @param {RequestMeta} meta
     */
    async changePassword(auth, input, meta) {
      const key = rateKey('password-check', auth.userId);
      await hitOrThrow(key, LIMITS.twoFactorFailuresPerUser);
      const wrong = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const user = await repo.getUser(trx, auth.userId);
        const hash = user && (await repo.getPasswordHashViaLogin(trx, auth.userId));
        if (!user || !hash || !(await verifyPassword(hash, input.currentPassword))) return true;
        const problem = passwordProblem(input.newPassword, {
          email: user.email,
          companyCode: user.company_code,
          fullName: user.full_name,
        });
        if (problem) throw new AppError('WEAK_PASSWORD', 400, problem);
        if (!(await repo.setPassword(trx, user.id, await hashPassword(input.newPassword)))) {
          throw sessionExpired();
        }
        await repo.useAllResetTokens(trx, user.id);
        await repo.revokeUserSessions(trx, user.id, 'password_changed', auth.sessionId);
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.password_changed',
          actorUserId: user.id,
          entityType: 'user',
          entityId: user.id,
          meta,
        });
        return false;
      });
      if (wrong) throw new AppError('WRONG_PASSWORD', 400, 'Your current password is not correct.');
      await limiter.reset(key);
    },

    /**
     * Step 1: create a secret to scan. Needs the password again, so a stolen access token alone cannot
     * put 2FA on someone else's account. Nothing changes until step 2 confirms a code.
     * @param {AuthContext} auth @param {{ password: string }} input
     */
    async setupTwoFactor(auth, input) {
      const key = rateKey('password-check', auth.userId);
      await hitOrThrow(key, LIMITS.twoFactorFailuresPerUser);
      const result = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const user = await repo.getUser(trx, auth.userId);
        if (!user) throw sessionExpired();
        const hash = await repo.getPasswordHashViaLogin(trx, auth.userId);
        if (!hash || !(await verifyPassword(hash, input.password))) return null;
        if (user.two_factor_enabled_at) {
          throw new AppError('TWO_FACTOR_ALREADY_ON', 409, 'Two-step sign-in is already on.');
        }
        const secret = generateTotpSecret();
        await repo.updateTwoFactor(trx, user.id, { two_factor_pending_enc: box.seal(secret) });
        const accountName = `${user.company_code} ${user.email ?? user.phone}`;
        return { secret, otpauthUrl: otpauthUrl({ secret, accountName }) };
      });
      if (!result) throw new AppError('WRONG_PASSWORD', 400, 'Your password is not correct.');
      await limiter.reset(key);
      return result;
    },

    /** Step 2: confirm with a code; returns one-time recovery codes. @param {AuthContext} auth @param {{ code: string }} input @param {RequestMeta} meta */
    async enableTwoFactor(auth, input, meta) {
      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const state = await repo.getTwoFactorState(trx, auth.userId);
        if (!state) throw sessionExpired();
        if (state.two_factor_enabled_at) {
          throw new AppError('TWO_FACTOR_ALREADY_ON', 409, 'Two-step sign-in is already on.');
        }
        if (!state.two_factor_pending_enc) {
          throw new AppError(
            'TWO_FACTOR_NOT_STARTED',
            400,
            'Start the two-step sign-in setup first.',
          );
        }
        const step = verifyTotp(box.open(state.two_factor_pending_enc), String(input.code).trim(), {
          nowMs: now().getTime(),
        });
        if (step === null) throw new AppError('INVALID_CODE', 400, 'The code is not correct.');
        await repo.updateTwoFactor(trx, auth.userId, {
          two_factor_secret_enc: state.two_factor_pending_enc,
          two_factor_pending_enc: null,
          two_factor_enabled_at: trx.fn.now(),
          two_factor_last_step: step,
        });
        const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
        await repo.replaceRecoveryCodes(trx, auth.tenantId, auth.userId, codes.map(recoveryHash));
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.2fa_enabled',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
        return { recoveryCodes: codes };
      });
    },

    /** Needs the password and a current code (or recovery code). @param {AuthContext} auth @param {{ password: string, code: string }} input @param {RequestMeta} meta */
    async disableTwoFactor(auth, input, meta) {
      const key = rateKey('2fa', auth.userId);
      await hitOrThrow(key, LIMITS.twoFactorFailuresPerUser);
      const failed = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const state = await repo.getTwoFactorState(trx, auth.userId);
        if (!state?.two_factor_enabled_at) {
          throw new AppError('TWO_FACTOR_NOT_ON', 400, 'Two-step sign-in is not on.');
        }
        const hash = await repo.getPasswordHashViaLogin(trx, auth.userId);
        const ok =
          Boolean(hash) &&
          (await verifyPassword(/** @type {string} */ (hash), input.password)) &&
          (await checkSecondFactor(trx, auth.userId, state, input.code));
        if (!ok) return true;
        await repo.updateTwoFactor(trx, auth.userId, {
          two_factor_secret_enc: null,
          two_factor_pending_enc: null,
          two_factor_enabled_at: null,
          two_factor_last_step: null,
        });
        await repo.replaceRecoveryCodes(trx, auth.tenantId, auth.userId, []);
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.2fa_disabled',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
        return false;
      });
      if (failed) throw new AppError('INVALID_CODE', 400, 'The password or code is not correct.');
      await limiter.reset(key);
    },

    /** @param {AuthContext} auth */
    async me(auth) {
      const user = await inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.getUser(trx, auth.userId),
      );
      if (!user) throw sessionExpired();
      return publicUser(user);
    },

    /** Used by the authenticate middleware on every request. @param {AuthContext} auth */
    isSessionActive(auth) {
      return inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.isFamilyActive(trx, auth.sessionId, auth.userId),
      );
    },

    /**
     * Public signup: creates draft tenant, unverified owner user, sends email and SMS codes,
     * and signs them in so they land on /verify.
     * @param {import('@salesnergy/shared').SignupInput} input
     * @param {RequestMeta} meta
     */
    async signup(input, meta) {
      if (input.honeypot) {
        throw new AppError('VALIDATION_FAILED', 400, 'Invalid submission.');
      }
      await hitOrThrow(rateKey('signup:ip', meta.ip ?? 'unknown'), LIMITS.signupPerIp);

      const problem = passwordProblem(input.password, {
        fullName: input.fullName,
        email: input.email,
      });
      if (problem) throw new AppError('WEAK_PASSWORD', 400, problem);

      const passwordHash = await hashPassword(input.password);
      const companyCode = await generateCompanyCode(db);

      const created = await repo.signupOwner(db, {
        companyCode,
        fullName: input.fullName,
        email: input.email,
        phone: input.phone,
        passwordHash,
      });

      const emailCode = String(randomInt(100000, 1000000));
      const emailToken = randomBytes(24).toString('base64url');
      const smsCode = String(randomInt(100000, 1000000));
      const nowMs = now().getTime();
      const expiresAt = new Date(nowMs + 10 * 60 * 1000); // 10 minutes
      const resendAvailableAt = new Date(nowMs + 60 * 1000); // 60s cooldown

      await inTenant(created.tenant_id, undefined, async (trx) => {
        await repo.insertVerificationCode(trx, {
          tenantId: created.tenant_id,
          userId: created.user_id,
          channel: 'email',
          target: input.email,
          codeHash: sha256(emailCode),
          tokenHash: sha256(emailToken),
          expiresAt,
          resendAvailableAt,
        });
        await repo.insertVerificationCode(trx, {
          tenantId: created.tenant_id,
          userId: created.user_id,
          channel: 'sms',
          target: input.phone,
          codeHash: sha256(smsCode),
          expiresAt,
          resendAvailableAt,
        });
      });

      // Send Email & SMS asynchronously (without blocking response)
      const verifyUrl = `${config.WEB_APP_URL}/verify/email#token=${emailToken}`;
      later('signup email', () =>
        mailer.send({
          to: input.email,
          subject: 'Verify your Salesnergy account',
          text:
            `Welcome to Salesnergy, ${input.fullName}!\n\n` +
            `Your email verification code is: ${emailCode}\n\n` +
            `Or click here to verify directly:\n${verifyUrl}\n\n` +
            `This code expires in 10 minutes.\nYour company code is: ${companyCode}`,
        }),
      );

      later('signup sms', () =>
        sms.send({
          to: input.phone,
          message: `Your Salesnergy mobile verification code is: ${smsCode}. Valid for 10 minutes.`,
        }),
      );

      // Issue initial session
      const familyId = randomUUID();
      const session = await inTenant(created.tenant_id, undefined, (trx) =>
        issueSession(trx, {
          tenantId: created.tenant_id,
          userId: created.user_id,
          familyId,
          familyStart: now(),
          meta,
        }),
      );

      later('signup audit', () =>
        inTenant(created.tenant_id, undefined, (trx) =>
          recordAudit(trx, created.tenant_id, {
            action: 'auth.signup',
            actorUserId: created.user_id,
            entityType: 'user',
            entityId: created.user_id,
            meta,
          }),
        ),
      );

      const user = await inTenant(created.tenant_id, undefined, (trx) =>
        repo.getUser(trx, created.user_id),
      );

      return {
        ...session,
        user: publicUser(user),
        companyCode,
      };
    },

    /**
     * Verifies 6-digit email OTP.
     * @param {AuthContext} auth
     * @param {{ code: string }} input
     * @param {RequestMeta} meta
     */
    async verifyEmail(auth, input, meta) {
      const lockKey = rateKey('verify:email', auth.userId);
      await hitOrThrow(lockKey, LIMITS.verifyOtpPerUser);

      const code = input.code.trim();
      const codeHash = sha256(code);

      const success = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const record = await repo.getLatestActiveVerificationCode(trx, auth.userId, 'email');
        if (!record) {
          throw new AppError(
            'INVALID_CODE',
            400,
            'Verification code has expired. Please request a new one.',
          );
        }
        if (record.attempts >= 5) {
          throw new AppError(
            'TOO_MANY_ATTEMPTS',
            400,
            'Too many failed attempts. Please request a new code.',
          );
        }
        if (!sameHash(record.code_hash, codeHash)) {
          await repo.incrementVerificationAttempts(trx, record.id);
          return false;
        }
        await repo.markVerificationCodeUsed(trx, record.id);
        await repo.markUserEmailVerified(trx, auth.userId);
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.email_verified',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
        return true;
      });

      if (!success) {
        throw new AppError('INVALID_CODE', 400, 'The verification code is not correct.');
      }
      await limiter.reset(lockKey);

      const user = await inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.getUser(trx, auth.userId),
      );
      return publicUser(user);
    },

    /**
     * Verifies email via link token (#token=...).
     * @param {AuthContext} auth
     * @param {{ token: string }} input
     * @param {RequestMeta} meta
     */
    async verifyEmailToken(auth, input, meta) {
      const tokenHash = sha256(input.token.trim());

      await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const record = await repo.getVerificationByTokenHash(trx, tokenHash);
        if (!record || record.user_id !== auth.userId) {
          throw new AppError(
            'INVALID_TOKEN',
            400,
            'This verification link is invalid or has expired.',
          );
        }
        await repo.markVerificationCodeUsed(trx, record.id);
        await repo.markUserEmailVerified(trx, auth.userId);
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.email_verified',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
      });

      const user = await inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.getUser(trx, auth.userId),
      );
      return publicUser(user);
    },

    /**
     * Verifies 6-digit mobile SMS OTP.
     * @param {AuthContext} auth
     * @param {{ code: string }} input
     * @param {RequestMeta} meta
     */
    async verifyPhone(auth, input, meta) {
      const lockKey = rateKey('verify:phone', auth.userId);
      await hitOrThrow(lockKey, LIMITS.verifyOtpPerUser);

      const code = input.code.trim();
      const codeHash = sha256(code);

      const success = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const record = await repo.getLatestActiveVerificationCode(trx, auth.userId, 'sms');
        if (!record) {
          throw new AppError(
            'INVALID_CODE',
            400,
            'Verification code has expired. Please request a new one.',
          );
        }
        if (record.attempts >= 5) {
          throw new AppError(
            'TOO_MANY_ATTEMPTS',
            400,
            'Too many failed attempts. Please request a new code.',
          );
        }
        if (!sameHash(record.code_hash, codeHash)) {
          await repo.incrementVerificationAttempts(trx, record.id);
          return false;
        }
        await repo.markVerificationCodeUsed(trx, record.id);
        await repo.markUserPhoneVerified(trx, auth.userId);
        await recordAudit(trx, auth.tenantId, {
          action: 'auth.phone_verified',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: auth.userId,
          meta,
        });
        return true;
      });

      if (!success) {
        throw new AppError('INVALID_CODE', 400, 'The verification code is not correct.');
      }
      await limiter.reset(lockKey);

      const user = await inTenant(auth.tenantId, auth.userId, (trx) =>
        repo.getUser(trx, auth.userId),
      );
      return publicUser(user);
    },

    /**
     * Resends email OTP code.
     * @param {AuthContext} auth
     * @param {RequestMeta} [_meta]
     */
    async resendEmailCode(auth, _meta) {
      await hitOrThrow(rateKey('resend:email', auth.userId), LIMITS.resendCodePerUser);

      const outcome = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const user = await repo.getUser(trx, auth.userId);
        if (!user) throw sessionExpired();
        if (user.email_verified_at) {
          return { alreadyVerified: true };
        }

        const latest = await repo.getLatestActiveVerificationCode(trx, auth.userId, 'email');
        if (latest && new Date(latest.resend_available_at) > now()) {
          const wait = Math.max(
            1,
            Math.ceil((new Date(latest.resend_available_at).getTime() - now().getTime()) / 1000),
          );
          throw new AppError(
            'RATE_LIMITED',
            429,
            `Please wait ${wait} seconds before requesting a new code.`,
            {
              retryAfterSeconds: wait,
            },
          );
        }

        const emailCode = String(randomInt(100000, 1000000));
        const emailToken = randomBytes(24).toString('base64url');
        const nowMs = now().getTime();
        const expiresAt = new Date(nowMs + 10 * 60 * 1000);
        const resendAvailableAt = new Date(nowMs + 60 * 1000);

        await repo.insertVerificationCode(trx, {
          tenantId: auth.tenantId,
          userId: auth.userId,
          channel: 'email',
          target: user.email,
          codeHash: sha256(emailCode),
          tokenHash: sha256(emailToken),
          expiresAt,
          resendAvailableAt,
        });

        const verifyUrl = `${config.WEB_APP_URL}/verify/email#token=${emailToken}`;
        later('resend email', () =>
          mailer.send({
            to: user.email,
            subject: 'Your new Salesnergy verification code',
            text:
              `Your new email verification code is: ${emailCode}\n\n` +
              `Or click here to verify directly:\n${verifyUrl}\n\n` +
              `This code expires in 10 minutes.`,
          }),
        );

        return { alreadyVerified: false, email: user.email };
      });

      if (outcome.alreadyVerified) {
        return { message: 'Email is already verified.' };
      }
      return { message: 'A new verification code has been sent to your email.' };
    },

    /**
     * Resends SMS OTP code.
     * @param {AuthContext} auth
     * @param {RequestMeta} [_meta]
     */
    async resendPhoneCode(auth, _meta) {
      await hitOrThrow(rateKey('resend:phone', auth.userId), LIMITS.resendCodePerUser);

      const outcome = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const user = await repo.getUser(trx, auth.userId);
        if (!user) throw sessionExpired();
        if (user.phone_verified_at) {
          return { alreadyVerified: true };
        }

        const latest = await repo.getLatestActiveVerificationCode(trx, auth.userId, 'sms');
        if (latest && new Date(latest.resend_available_at) > now()) {
          const wait = Math.max(
            1,
            Math.ceil((new Date(latest.resend_available_at).getTime() - now().getTime()) / 1000),
          );
          throw new AppError(
            'RATE_LIMITED',
            429,
            `Please wait ${wait} seconds before requesting a new code.`,
            {
              retryAfterSeconds: wait,
            },
          );
        }

        const smsCode = String(randomInt(100000, 1000000));
        const nowMs = now().getTime();
        const expiresAt = new Date(nowMs + 10 * 60 * 1000);
        const resendAvailableAt = new Date(nowMs + 60 * 1000);

        await repo.insertVerificationCode(trx, {
          tenantId: auth.tenantId,
          userId: auth.userId,
          channel: 'sms',
          target: user.phone,
          codeHash: sha256(smsCode),
          expiresAt,
          resendAvailableAt,
        });

        later('resend sms', () =>
          sms.send({
            to: user.phone,
            message: `Your new Salesnergy mobile verification code is: ${smsCode}. Valid for 10 minutes.`,
          }),
        );

        return { alreadyVerified: false, phone: user.phone };
      });

      if (outcome.alreadyVerified) {
        return { message: 'Mobile number is already verified.' };
      }
      return { message: 'A new verification code has been sent via SMS.' };
    },
  };
}

/** @typedef {ReturnType<typeof createAuthService>} AuthService */
