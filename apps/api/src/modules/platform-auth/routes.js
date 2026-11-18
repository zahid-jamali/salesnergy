// @ts-check
// /api/v1/platform/auth: sign-in for Salesnergy team users (admin portal). Mandatory 2FA.
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { PASSWORD_MAX_LENGTH } from '../auth/password.js';

export const PLATFORM_REFRESH_COOKIE = 'sn_prt';
const COOKIE_PATH = '/api/v1/platform/auth';

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Enter your password.').max(PASSWORD_MAX_LENGTH),
});
const token = z.string().min(10).max(2000);
const code = z.string().trim().min(6, 'Enter the 6-digit code.').max(20);

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/** @type {import('express').RequestHandler} */
const requireCsrfHeader = (req, _res, next) => {
  if (req.get('x-requested-with') !== 'salesnergy') {
    return next(
      new AppError('CSRF_CHECK_FAILED', 403, 'This request was blocked for your safety.'),
    );
  }
  next();
};

/** @param {import('express').Response} res @param {{ refreshToken: string, refreshExpiresAt: Date }} s */
const setCookie = (res, s) =>
  res.cookie(PLATFORM_REFRESH_COOKIE, s.refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: COOKIE_PATH,
    expires: s.refreshExpiresAt,
  });
/** @param {import('express').Response} res */
const clearCookie = (res) =>
  res.clearCookie(PLATFORM_REFRESH_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: COOKIE_PATH,
  });

/** @param {any} r */
const sessionBody = (r) => ({ accessToken: r.accessToken, expiresIn: 15 * 60, user: r.user });

/**
 * @param {{ service: import('./service.js').PlatformAuthService, authenticatePlatform: import('express').RequestHandler }} deps
 */
export function platformAuthRoutes({ service, authenticatePlatform }) {
  const r = Router();
  r.use((_req, res, next) => {
    res.set('cache-control', 'no-store');
    next();
  });

  r.post('/login', async (req, res) => {
    res.json(await service.login(loginSchema.parse(req.body), metaOf(req)));
  });

  r.post('/login/2fa', async (req, res) => {
    const result = await service.completeTwoFactor(
      z.object({ challengeToken: token, code }).parse(req.body),
      metaOf(req),
    );
    setCookie(res, result);
    res.json(sessionBody(result));
  });

  r.post('/refresh', requireCsrfHeader, async (req, res) => {
    try {
      const result = await service.refresh(req.cookies?.[PLATFORM_REFRESH_COOKIE], metaOf(req));
      setCookie(res, result);
      res.json(sessionBody(result));
    } catch (err) {
      if (err instanceof AppError && err.status === 401) clearCookie(res);
      throw err;
    }
  });

  r.post('/logout', requireCsrfHeader, async (req, res) => {
    await service.logout(req.cookies?.[PLATFORM_REFRESH_COOKIE], metaOf(req));
    clearCookie(res);
    res.status(204).end();
  });

  r.get('/me', authenticatePlatform, (_req, res) => {
    res.json({ user: res.locals.platformUser });
  });

  r.post('/logout-all', authenticatePlatform, async (req, res) => {
    await service.logoutAll(res.locals.platformAuth, metaOf(req));
    clearCookie(res);
    res.status(204).end();
  });

  return r;
}
