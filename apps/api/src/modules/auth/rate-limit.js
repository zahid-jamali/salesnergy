// @ts-check
// Postgres-backed rate limits and lockout (works across pm2 processes). Keys are hashed so the table never
// holds emails, phone numbers or IP addresses in clear text.
import { sha256 } from './tokens.js';

/** Limits in one place. window/block in seconds. */
// Attempts are counted BEFORE the password/code is checked (atomic in Postgres), so parallel requests
// cannot get past a limit. A success clears the per-account counter.
export const LIMITS = Object.freeze({
  // Generous, because a whole office or a mobile network can share one IP address.
  loginPerIp: { max: 100, window: 15 * 60, block: 15 * 60 },
  // Account lockout: 5 tries in 15 minutes without a success locks that login for 15 minutes.
  loginFailuresPerAccount: { max: 5, window: 15 * 60, block: 15 * 60 },
  twoFactorFailuresPerUser: { max: 5, window: 15 * 60, block: 15 * 60 },
  twoFactorPerIp: { max: 50, window: 15 * 60, block: 15 * 60 },
  forgotPerIp: { max: 10, window: 60 * 60, block: 60 * 60 },
  forgotPerAccount: { max: 3, window: 60 * 60, block: 60 * 60 },
  resetPerIp: { max: 20, window: 60 * 60, block: 60 * 60 },
  refreshPerIp: { max: 300, window: 15 * 60, block: 5 * 60 },
  signupPerIp: { max: 10, window: 60 * 60, block: 60 * 60 },
  verifyOtpPerUser: { max: 5, window: 15 * 60, block: 15 * 60 },
  resendCodePerUser: { max: 5, window: 60 * 60, block: 60 * 60 },
});

/**
 * @param {string} kind e.g. 'login:ip'
 * @param {...string} parts
 */
export function rateKey(kind, ...parts) {
  return `${kind}:${sha256(parts.join('\u0000').toLowerCase())}`;
}

/** @param {import('knex').Knex} db app-role connection (no tenant context needed) */
export function createRateLimiter(db) {
  return {
    /**
     * Counts a hit. Returns 0 when allowed, otherwise seconds to wait.
     * @param {string} key
     * @param {{ max: number, window: number, block: number }} limit
     */
    async hit(key, limit) {
      const r = await db.raw('select auth_rate_limit_hit(?, ?, ?, ?) as wait', [
        key,
        limit.max,
        limit.window,
        limit.block,
      ]);
      return Number(r.rows[0].wait);
    },
    /** @param {string} key */
    async check(key) {
      const r = await db.raw('select auth_rate_limit_check(?) as wait', [key]);
      return Number(r.rows[0].wait);
    },
    /** @param {string} key */
    async reset(key) {
      await db.raw('select auth_rate_limit_reset(?)', [key]);
    },
  };
}
