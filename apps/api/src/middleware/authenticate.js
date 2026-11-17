// @ts-check
// Verifies the access token and that its login (session family) is still active, then runs the rest of
// the request inside the user's tenant context. The tenant always comes from the verified token.
import { runInTenantContext } from '@salesnergy/db';
import { AppError } from '../lib/errors.js';

/**
 * @param {{
 *   tokens: ReturnType<typeof import('../modules/auth/tokens.js').createTokenService>,
 *   authService: import('../modules/auth/service.js').AuthService,
 * }} deps
 * @returns {import('express').RequestHandler}
 */
export function authenticate({ tokens, authService }) {
  return async (req, res, next) => {
    try {
      const header = req.get('authorization') ?? '';
      const match = /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(header);
      const auth = match ? await tokens.verifyAccessToken(match[1]) : null;
      if (!auth || !(await authService.isSessionActive(auth))) {
        throw new AppError('UNAUTHENTICATED', 401, 'Please sign in.');
      }
      res.locals.auth = auth;
      runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => next());
    } catch (err) {
      next(err);
    }
  };
}
