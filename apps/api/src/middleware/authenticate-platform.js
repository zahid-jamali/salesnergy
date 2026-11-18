// @ts-check
// Guards for /api/v1/platform/* routes. Only platform tokens (own key + audience 'platform') pass; a
// company token is always refused. The login must still be active and the user must have 2FA on.
import { AppError } from '../lib/errors.js';

/**
 * @param {{
 *   tokens: ReturnType<typeof import('../modules/platform-auth/tokens.js').createPlatformTokenService>,
 *   service: import('../modules/platform-auth/service.js').PlatformAuthService,
 * }} deps
 * @returns {import('express').RequestHandler}
 */
export function authenticatePlatform({ tokens, service }) {
  return async (req, res, next) => {
    try {
      const match = /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.get('authorization') ?? '');
      const auth = match ? await tokens.verifyAccess(match[1]) : null;
      const user = auth ? await service.currentUser(auth) : null;
      if (!auth || !user) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in.');
      res.locals.platformAuth = auth;
      res.locals.platformUser = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** @param {string} key a key from PLATFORM_PERMISSIONS @returns {import('express').RequestHandler} */
export function requirePlatformPermission(key) {
  return (_req, res, next) => {
    const user = res.locals.platformUser;
    if (!user || !user.permissions.includes(key)) {
      return next(new AppError('FORBIDDEN', 403, 'You do not have permission to do this.'));
    }
    next();
  };
}
