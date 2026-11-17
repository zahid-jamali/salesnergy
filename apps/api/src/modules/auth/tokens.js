// @ts-check
// Access tokens (short JWT), 2FA challenge tokens, and opaque tokens (refresh, password reset).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

const ISSUER = 'salesnergy';
/** Company users. Platform users (goal 9) get their own audience, so tokens never cross over. */
export const COMPANY_AUDIENCE = 'company';
const CHALLENGE_AUDIENCE = 'company-2fa';
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const CHALLENGE_TTL_SECONDS = 5 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {string} value */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Constant-time comparison of two hex digests.
 * @param {string} a
 * @param {string} b
 */
export function sameHash(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * Opaque token handed to the client as `<tenantId>.<id>.<secret>`. Only sha256(secret) is stored.
 * The tenant and id in the token are untrusted: they only select which row to compare the secret against.
 * @param {string} tenantId
 * @param {string} id
 */
export function newOpaqueToken(tenantId, id) {
  const secret = randomBytes(32).toString('base64url');
  return { token: `${tenantId}.${id}.${secret}`, hash: sha256(secret) };
}

/**
 * @param {unknown} token
 * @returns {{ tenantId: string, id: string, secretHash: string } | null}
 */
export function parseOpaqueToken(token) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [tenantId, id, secret, extra] = token.split('.');
  if (extra !== undefined || !UUID.test(tenantId ?? '') || !UUID.test(id ?? '')) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret ?? '')) return null;
  return { tenantId, id, secretHash: sha256(/** @type {string} */ (secret)) };
}

/**
 * @param {{ JWT_ACCESS_SECRET: string }} config
 */
export function createTokenService(config) {
  const key = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

  /**
   * @param {Record<string, unknown>} claims
   * @param {string} subject
   * @param {string} audience
   * @param {number} ttl
   */
  const sign = (claims, subject, audience, ttl) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .sign(key);

  /**
   * @param {string} token
   * @param {string} audience
   */
  const verify = async (token, audience) => {
    const { payload } = await jwtVerify(token, key, {
      issuer: ISSUER,
      audience,
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) throw new Error('bad subject');
    if (typeof payload.tid !== 'string' || !UUID.test(payload.tid)) throw new Error('bad tenant');
    return payload;
  };

  return {
    /** @param {{ userId: string, tenantId: string, sessionId: string }} s */
    signAccessToken: (s) =>
      sign(
        { tid: s.tenantId, sid: s.sessionId },
        s.userId,
        COMPANY_AUDIENCE,
        ACCESS_TOKEN_TTL_SECONDS,
      ),

    /**
     * @param {string} token
     * @returns {Promise<{ userId: string, tenantId: string, sessionId: string } | null>}
     */
    async verifyAccessToken(token) {
      try {
        const p = await verify(token, COMPANY_AUDIENCE);
        if (typeof p.sid !== 'string' || !UUID.test(p.sid)) return null;
        return {
          userId: /** @type {string} */ (p.sub),
          tenantId: /** @type {string} */ (p.tid),
          sessionId: p.sid,
        };
      } catch {
        return null;
      }
    },

    /** @param {{ userId: string, tenantId: string }} s */
    signChallengeToken: (s) =>
      sign({ tid: s.tenantId }, s.userId, CHALLENGE_AUDIENCE, CHALLENGE_TTL_SECONDS),

    /**
     * @param {string} token
     * @returns {Promise<{ userId: string, tenantId: string } | null>}
     */
    async verifyChallengeToken(token) {
      try {
        const p = await verify(token, CHALLENGE_AUDIENCE);
        return { userId: /** @type {string} */ (p.sub), tenantId: /** @type {string} */ (p.tid) };
      } catch {
        return null;
      }
    },
  };
}
