// @ts-check
// Tokens for Salesnergy team users. They are signed with a key derived separately from the company key
// AND carry their own audiences, so a company token can never pass as a platform token or the reverse.
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

const ISSUER = 'salesnergy';
export const PLATFORM_AUDIENCE = 'platform';
const CHALLENGE_AUDIENCE = 'platform-2fa';
export const PLATFORM_ACCESS_TTL_SECONDS = 15 * 60;
const CHALLENGE_TTL_SECONDS = 5 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {string} value */
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Opaque refresh token `<sessionId>.<secret>`; only sha256(secret) is stored. @param {string} id */
export function newPlatformRefreshToken(id) {
  const secret = randomBytes(32).toString('base64url');
  return { token: `${id}.${secret}`, hash: sha256(secret) };
}

/** @param {unknown} token @returns {{ id: string, secretHash: string } | null} */
export function parsePlatformRefreshToken(token) {
  if (typeof token !== 'string' || token.length > 120) return null;
  const [id, secret, extra] = token.split('.');
  if (extra !== undefined || !UUID.test(id ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(secret ?? '')) {
    return null;
  }
  return { id, secretHash: sha256(/** @type {string} */ (secret)) };
}

/** @param {{ JWT_ACCESS_SECRET: string }} config */
export function createPlatformTokenService(config) {
  const key = Buffer.from(
    hkdfSync('sha256', config.JWT_ACCESS_SECRET, 'salesnergy', 'platform-access-v1', 32),
  );

  /** @param {Record<string, unknown>} claims @param {string} sub @param {string} aud @param {number} ttl */
  const sign = (claims, sub, aud, ttl) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(ISSUER)
      .setAudience(aud)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .sign(key);

  /** @param {string} token @param {string} aud */
  const verify = async (token, aud) => {
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer: ISSUER,
        audience: aud,
        algorithms: ['HS256'],
      });
      if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) return null;
      return payload;
    } catch {
      return null;
    }
  };

  return {
    /** @param {{ userId: string, sessionId: string }} s */
    signAccess: (s) =>
      sign({ sid: s.sessionId }, s.userId, PLATFORM_AUDIENCE, PLATFORM_ACCESS_TTL_SECONDS),
    /** @param {string} token @returns {Promise<{ userId: string, sessionId: string } | null>} */
    async verifyAccess(token) {
      const p = await verify(token, PLATFORM_AUDIENCE);
      if (!p || typeof p.sid !== 'string' || !UUID.test(p.sid)) return null;
      return { userId: /** @type {string} */ (p.sub), sessionId: p.sid };
    },
    /** @param {string} userId */
    signChallenge: (userId) => sign({}, userId, CHALLENGE_AUDIENCE, CHALLENGE_TTL_SECONDS),
    /** @param {string} token */
    verifyChallenge: async (token) => (await verify(token, CHALLENGE_AUDIENCE))?.sub ?? null,
  };
}

export { sha256 };
