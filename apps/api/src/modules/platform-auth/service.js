// @ts-check
// Login for Salesnergy team users. 2FA is mandatory: no session is ever issued without a second factor.
//   password ok + 2FA on   -> challenge token  -> POST /login/2fa   -> session
//   password ok + 2FA off  -> refused (2FA is enrolled on the server by the create command, never here)
// Attempts are counted before checking (atomic), answers are the same for unknown and wrong accounts.
import { randomUUID } from 'node:crypto';
import { resolvePlatformPermissions } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { verifyDummyPassword, verifyPassword } from '../auth/password.js';
import { LIMITS, createRateLimiter, rateKey } from '../auth/rate-limit.js';
import { twoFactorKey } from '../auth/two-factor-key.js';
import { createSecretBox } from '../auth/secret-box.js';
import { verifyTotp } from '../auth/totp.js';
import { sameHash } from '../auth/tokens.js';
import { recoveryHash } from './recovery-codes.js';
import * as repo from './repository.js';
import { newPlatformRefreshToken, parsePlatformRefreshToken } from './tokens.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Shorter than company logins: platform users can see across companies.
const REFRESH_TTL_MS = 1 * DAY_MS;
const LOGIN_MAX_AGE_MS = 7 * DAY_MS;
const ROTATION_GRACE_MS = 10 * 1000;

/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ userId: string, sessionId: string }} PlatformAuth */

const invalidLogin = () =>
  new AppError('INVALID_LOGIN', 401, 'The email or password is not correct.');
const expired = () =>
  new AppError('SESSION_EXPIRED', 401, 'Your session has ended. Please sign in again.');
const invalidCode = () => new AppError('INVALID_CODE', 401, 'The code is not correct.');
/** @param {number} s */
const tooMany = (s) =>
  new AppError(
    'TOO_MANY_ATTEMPTS',
    429,
    `Too many attempts. Please try again in ${Math.max(1, Math.ceil(s / 60))} minute(s).`,
    {
      retryAfterSeconds: s,
    },
  );

/** @param {any} u */
const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  fullName: u.full_name,
  role: u.role,
  presets: u.presets,
  permissions: resolvePlatformPermissions(u),
});

/**
 * @param {{
 *   db: import('knex').Knex,
 *   config: import('../../lib/config.js').Config,
 *   logger: import('pino').Logger,
 *   tokens: ReturnType<typeof import('./tokens.js').createPlatformTokenService>,
 *   now?: () => Date,
 * }} deps
 */
export function createPlatformAuthService({ db, config, logger, tokens, now = () => new Date() }) {
  const limiter = createRateLimiter(db);
  const box = createSecretBox(twoFactorKey(config));

  /** @param {string} key @param {{ max: number, window: number, block: number }} limit */
  async function hitOrThrow(key, limit) {
    const wait = await limiter.hit(key, limit);
    if (wait > 0) throw tooMany(wait);
  }

  /** @param {string} label @param {() => Promise<unknown>} fn */
  function later(label, fn) {
    setImmediate(() => {
      fn().catch((err) => logger.error({ err: err?.message }, `${label} failed`));
    });
  }

  /** @param {import('knex').Knex.Transaction} trx @param {{ userId: string, familyId: string, familyStart: Date, meta: RequestMeta }} s */
  async function issueSession(trx, { userId, familyId, familyStart, meta }) {
    const id = randomUUID();
    const { token, hash } = newPlatformRefreshToken(id);
    const expiresAt = new Date(
      Math.min(now().getTime() + REFRESH_TTL_MS, familyStart.getTime() + LOGIN_MAX_AGE_MS),
    );
    await repo.insertSession(trx, {
      id,
      userId,
      familyId,
      tokenHash: hash,
      expiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const accessToken = await tokens.signAccess({ userId, sessionId: familyId });
    return { accessToken, refreshToken: token, refreshExpiresAt: expiresAt };
  }

  /** Starts a new login after the second factor passed. @param {import('knex').Knex.Transaction} trx @param {any} user @param {RequestMeta} meta @param {'totp' | 'recovery_code'} method */
  async function startLogin(trx, user, meta, method) {
    const session = await issueSession(trx, {
      userId: user.id,
      familyId: randomUUID(),
      familyStart: now(),
      meta,
    });
    await repo.audit(trx, {
      action: 'platform.login',
      actorId: user.id,
      entityType: 'platform_user',
      entityId: user.id,
      newValues: { method },
      meta,
    });
    return { ...session, user: publicUser(user) };
  }

  /** @param {string} userId */
  const activeUser = async (userId) => {
    const user = await repo.getUser(db, userId);
    return user && user.status === 'active' ? user : null;
  };

  return {
    /** @param {{ email: string, password: string }} input @param {RequestMeta} meta */
    async login(input, meta) {
      await hitOrThrow(rateKey('plogin:ip', meta.ip ?? 'unknown'), LIMITS.loginPerIp);
      const email = input.email.trim().toLowerCase();
      const accountKey = rateKey('plogin:acct', email);
      const wait = await limiter.hit(accountKey, LIMITS.loginFailuresPerAccount);
      if (wait > 0) {
        later('platform lockout audit', async () => {
          const locked = await repo.findLogin(db, email);
          if (locked) {
            await repo.audit(db, {
              action: 'platform.locked',
              entityType: 'platform_user',
              entityId: locked.user_id,
              meta,
            });
          }
        });
        throw tooMany(wait);
      }

      const row = await repo.findLogin(db, email);
      const ok = row
        ? await verifyPassword(row.password_hash, input.password)
        : await verifyDummyPassword(input.password);
      if (!row || !ok) {
        if (row) {
          later('platform failed login audit', () =>
            repo.audit(db, {
              action: 'platform.login_failed',
              entityType: 'platform_user',
              entityId: row.user_id,
              meta,
            }),
          );
        }
        throw invalidLogin();
      }
      await limiter.reset(accountKey);
      if (row.status !== 'active') {
        throw new AppError(
          'ACCOUNT_NOT_ACTIVE',
          403,
          'Your account is not active. Please ask the super user.',
        );
      }
      const user = await repo.getUser(db, row.user_id);
      // A correct password is only half a sign-in: record it so a leaked password is noticed.
      await repo.audit(db, {
        action: 'platform.password_ok',
        actorId: user.id,
        entityType: 'platform_user',
        entityId: user.id,
        meta,
      });
      // 2FA is set up on the server by the create command (or an invite, later), never over the network
      // with the password alone, so a stolen password can never be used to enroll an attacker's phone.
      if (!user.two_factor_enabled_at) {
        throw new AppError(
          'TWO_FACTOR_NOT_SET_UP',
          403,
          'Two-step sign-in is not set up for this account. Ask the super user.',
        );
      }
      return { step: 'code', challengeToken: await tokens.signChallenge(user.id) };
    },

    /** @param {{ challengeToken: string, code: string }} input @param {RequestMeta} meta */
    async completeTwoFactor(input, meta) {
      await hitOrThrow(rateKey('p2fa:ip', meta.ip ?? 'unknown'), LIMITS.twoFactorPerIp);
      const userId = await tokens.verifyChallenge(input.challengeToken);
      if (!userId)
        throw new AppError(
          'CHALLENGE_EXPIRED',
          401,
          'Your sign-in has expired. Please sign in again.',
        );
      const key = rateKey('p2fa', userId);
      await hitOrThrow(key, LIMITS.twoFactorFailuresPerUser);
      const result = await db.transaction(async (trx) => {
        const user = await repo.getUser(trx, userId);
        if (!user || user.status !== 'active' || !user.two_factor_enabled_at) throw expired();
        const code = String(input.code ?? '').trim();
        let ok = false;
        /** @type {'totp' | 'recovery_code'} */
        let method = 'totp';
        if (/^\d{6}$/.test(code)) {
          const step = verifyTotp(box.open(user.two_factor_secret_enc), code, {
            nowMs: now().getTime(),
            lastUsedStep:
              user.two_factor_last_step === null ? null : Number(user.two_factor_last_step),
          });
          ok = step !== null && (await repo.claimTotpStep(trx, user.id, step));
        } else if (/^[A-Za-z0-9]{5}-?[A-Za-z0-9]{5}$/.test(code)) {
          method = 'recovery_code';
          ok = await repo.useRecoveryCode(trx, user.id, recoveryHash(code));
        }
        if (!ok) {
          await repo.audit(trx, {
            action: 'platform.2fa_failed',
            actorId: user.id,
            entityType: 'platform_user',
            entityId: user.id,
            meta,
          });
          return null;
        }
        return startLogin(trx, user, meta, method);
      });
      if (!result) throw invalidCode();
      await limiter.reset(key);
      return result;
    },

    /** @param {string | undefined} refreshToken @param {RequestMeta} meta */
    async refresh(refreshToken, meta) {
      await hitOrThrow(rateKey('prefresh:ip', meta.ip ?? 'unknown'), LIMITS.refreshPerIp);
      const parsed = parsePlatformRefreshToken(refreshToken);
      if (!parsed) throw expired();
      const outcome = await db.transaction(async (trx) => {
        const s = await repo.getSessionForUpdate(trx, parsed.id);
        if (!s || !sameHash(s.token_hash, parsed.secretHash)) return { error: true };
        if (s.revoked_at) {
          const since = now().getTime() - new Date(s.revoked_at).getTime();
          if (s.revoked_reason === 'rotated' && since <= ROTATION_GRACE_MS)
            return { error: true, race: true };
          if (s.revoked_reason === 'rotated') {
            await repo.revokeFamily(trx, s.family_id, 'reuse_detected');
            await repo.audit(trx, {
              action: 'platform.refresh_reuse_detected',
              actorId: s.user_id,
              entityType: 'platform_session',
              entityId: s.family_id,
              meta,
            });
          }
          return { error: true };
        }
        if (
          new Date(s.expires_at) <= now() ||
          !(await repo.isFamilyActive(trx, s.family_id, s.user_id))
        )
          return { error: true };
        await repo.revokeSession(trx, s.id, 'rotated');
        const session = await issueSession(trx, {
          userId: s.user_id,
          familyId: s.family_id,
          familyStart: (await repo.familyStartedAt(trx, s.family_id)) ?? now(),
          meta,
        });
        return {
          error: false,
          result: { ...session, user: publicUser(await repo.getUser(trx, s.user_id)) },
        };
      });
      if (outcome.race)
        throw new AppError(
          'REFRESH_RACE',
          409,
          'Your session was just refreshed. Please try again.',
        );
      if (outcome.error || !outcome.result) throw expired();
      return outcome.result;
    },

    /** @param {string | undefined} refreshToken @param {RequestMeta} meta */
    async logout(refreshToken, meta) {
      const parsed = parsePlatformRefreshToken(refreshToken);
      if (!parsed) return;
      await db.transaction(async (trx) => {
        const s = await repo.getSessionForUpdate(trx, parsed.id);
        if (!s || !sameHash(s.token_hash, parsed.secretHash)) return;
        await repo.revokeFamily(trx, s.family_id, 'logout');
        await repo.audit(trx, {
          action: 'platform.logout',
          actorId: s.user_id,
          entityType: 'platform_session',
          entityId: s.family_id,
          meta,
        });
      });
    },

    /** @param {PlatformAuth} auth @param {RequestMeta} meta */
    async logoutAll(auth, meta) {
      await db.transaction(async (trx) => {
        await repo.revokeUserSessions(trx, auth.userId, 'logout_all');
        await repo.audit(trx, {
          action: 'platform.logout_all',
          actorId: auth.userId,
          entityType: 'platform_user',
          entityId: auth.userId,
          meta,
        });
      });
    },

    /** @param {PlatformAuth} auth */
    async me(auth) {
      const user = await activeUser(auth.userId);
      if (!user) throw expired();
      return publicUser(user);
    },

    /** Used on every platform request: the login must still be valid and the user active with 2FA. @param {PlatformAuth} auth */
    async currentUser(auth) {
      if (!(await repo.isFamilyActive(db, auth.sessionId, auth.userId))) return null;
      const user = await activeUser(auth.userId);
      return user ? publicUser(user) : null;
    },
  };
}

/** @typedef {ReturnType<typeof createPlatformAuthService>} PlatformAuthService */
