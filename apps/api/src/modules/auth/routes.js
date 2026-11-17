// @ts-check
// /api/v1/auth. Public routes: login, 2FA step, refresh, logout, forgot/reset password.
// Signed-in routes: me, sessions, logout-all, change password, 2FA setup.
// Permission keys do not apply here: every signed-in user manages only their own account.
import { Router } from 'express';
import { AppError } from '../../lib/errors.js';
import * as s from './schema.js';

export const REFRESH_COOKIE = 'sn_rt';
const COOKIE_PATH = '/api/v1/auth';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * Cookie-based endpoints also need this header. Browsers cannot send a custom header cross-site without
 * a CORS preflight (which we never allow), so together with SameSite=Strict this blocks CSRF.
 * @type {import('express').RequestHandler}
 */
const requireCsrfHeader = (req, _res, next) => {
  if (req.get('x-requested-with') !== 'salesnergy') {
    return next(
      new AppError('CSRF_CHECK_FAILED', 403, 'This request was blocked for your safety.'),
    );
  }
  next();
};

/**
 * @param {import('express').Response} res
 * @param {{ refreshToken: string, refreshExpiresAt: Date }} session
 */
function setRefreshCookie(res, session) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: COOKIE_PATH,
    expires: session.refreshExpiresAt,
  });
}

/** @param {import('express').Response} res */
function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: COOKIE_PATH,
  });
}

/** Never send the refresh token in the body; it lives only in the httpOnly cookie. @param {any} r */
const sessionBody = (r) => ({ accessToken: r.accessToken, expiresIn: 15 * 60, user: r.user });

/**
 * @param {{
 *   authService: import('./service.js').AuthService,
 *   authenticate: import('express').RequestHandler,
 * }} deps
 */
export function authRoutes({ authService, authenticate }) {
  const r = Router();
  r.use((_req, res, next) => {
    res.set('cache-control', 'no-store');
    next();
  });

  r.post('/signup', async (req, res) => {
    const result = await authService.signup(s.signupSchema.parse(req.body), metaOf(req));
    setRefreshCookie(res, /** @type {any} */ (result));
    res.status(201).json({ ...sessionBody(result), companyCode: result.companyCode });
  });

  r.post('/login', async (req, res) => {
    const result = await authService.login(s.loginSchema.parse(req.body), metaOf(req));
    if (result.twoFactorRequired) {
      return res.json({ twoFactorRequired: true, challengeToken: result.challengeToken });
    }
    setRefreshCookie(res, /** @type {any} */ (result));
    res.json({ twoFactorRequired: false, ...sessionBody(result) });
  });

  r.post('/login/2fa', async (req, res) => {
    const result = await authService.completeTwoFactor(
      s.twoFactorLoginSchema.parse(req.body),
      metaOf(req),
    );
    setRefreshCookie(res, result);
    res.json(sessionBody(result));
  });

  r.post('/refresh', requireCsrfHeader, async (req, res) => {
    try {
      const result = await authService.refresh(req.cookies?.[REFRESH_COOKIE], metaOf(req));
      setRefreshCookie(res, result);
      res.json(sessionBody(result));
    } catch (err) {
      if (err instanceof AppError && err.status === 401) clearRefreshCookie(res);
      throw err;
    }
  });

  r.post('/logout', requireCsrfHeader, async (req, res) => {
    await authService.logout(req.cookies?.[REFRESH_COOKIE], metaOf(req));
    clearRefreshCookie(res);
    res.status(204).end();
  });

  r.post('/password/forgot', async (req, res) => {
    await authService.forgotPassword(s.forgotPasswordSchema.parse(req.body), metaOf(req));
    res.status(202).json({
      message: 'If the details match an account, we have sent an email with a reset link.',
    });
  });

  r.post('/password/reset', async (req, res) => {
    await authService.resetPassword(s.resetPasswordSchema.parse(req.body), metaOf(req));
    clearRefreshCookie(res);
    res.status(204).end();
  });

  // ---- Signed-in routes ------------------------------------------------------------------------
  r.post('/verify/email', authenticate, async (req, res) => {
    const user = await authService.verifyEmail(
      res.locals.auth,
      s.verifyOtpSchema.parse(req.body),
      metaOf(req),
    );
    res.json({ user });
  });

  r.post('/verify/email-token', authenticate, async (req, res) => {
    const user = await authService.verifyEmailToken(
      res.locals.auth,
      s.verifyEmailTokenSchema.parse(req.body),
      metaOf(req),
    );
    res.json({ user });
  });

  r.post('/verify/phone', authenticate, async (req, res) => {
    const user = await authService.verifyPhone(
      res.locals.auth,
      s.verifyOtpSchema.parse(req.body),
      metaOf(req),
    );
    res.json({ user });
  });

  r.post('/verify/resend-email', authenticate, async (req, res) => {
    const result = await authService.resendEmailCode(res.locals.auth, metaOf(req));
    res.json(result);
  });

  r.post('/verify/resend-phone', authenticate, async (req, res) => {
    const result = await authService.resendPhoneCode(res.locals.auth, metaOf(req));
    res.json(result);
  });

  r.get('/me', authenticate, async (_req, res) => {
    res.json({ user: await authService.me(res.locals.auth) });
  });

  r.get('/sessions', authenticate, async (_req, res) => {
    res.json({ data: await authService.listSessions(res.locals.auth) });
  });

  r.delete('/sessions/:id', authenticate, async (req, res) => {
    const { id } = s.sessionIdParam.parse(req.params);
    await authService.revokeSession(res.locals.auth, id, metaOf(req));
    res.status(204).end();
  });

  r.post('/logout-all', authenticate, async (req, res) => {
    await authService.logoutAll(res.locals.auth, metaOf(req));
    clearRefreshCookie(res);
    res.status(204).end();
  });

  r.post('/password/change', authenticate, async (req, res) => {
    await authService.changePassword(
      res.locals.auth,
      s.changePasswordSchema.parse(req.body),
      metaOf(req),
    );
    res.status(204).end();
  });

  r.post('/2fa/setup', authenticate, async (req, res) => {
    res.json(
      await authService.setupTwoFactor(res.locals.auth, s.twoFactorSetupSchema.parse(req.body)),
    );
  });

  r.post('/2fa/enable', authenticate, async (req, res) => {
    res.json(
      await authService.enableTwoFactor(
        res.locals.auth,
        s.twoFactorCodeSchema.parse(req.body),
        metaOf(req),
      ),
    );
  });

  r.post('/2fa/disable', authenticate, async (req, res) => {
    await authService.disableTwoFactor(
      res.locals.auth,
      s.disableTwoFactorSchema.parse(req.body),
      metaOf(req),
    );
    res.status(204).end();
  });

  return r;
}
