// End-to-end auth tests over HTTP against real Postgres with RLS (throw-away database per run).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from './password.js';
import { base32Decode, currentStep, hotp } from './totp.js';
import { REFRESH_COOKIE } from './routes.js';

const PW_ALI = 'river-tiger-77-lamp';
const PW_BILAL = 'green-ocean-42-desk';
const CSRF = { 'x-requested-with': 'salesnergy' };

/** @param {import('supertest').Response} res */
function refreshCookie(res) {
  const raw = [res.headers['set-cookie'] ?? []]
    .flat()
    .find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  if (!raw) return null;
  const value = raw.split(';')[0].slice(REFRESH_COOKIE.length + 1);
  return { raw, value, header: `${REFRESH_COOKIE}=${value}` };
}

describe.skipIf(!hasAdminUrl)('auth API (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const mailer = createMemoryMailer();
  const sms = createMemorySmsProvider();
  const ids = {};

  const login = (companyCode, identifier, password) =>
    request(app).post('/api/v1/auth/login').send({ companyCode, identifier, password });
  const bearer = (token) => ({ authorization: `Bearer ${token}` });
  /** Some work (failed-login audit, reset emails) happens just after the response. */
  const waitFor = async (check, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  };
  const resetLinkToken = async () => {
    await waitFor(() => mailer.sent.length > 0);
    return decodeURIComponent(/#token=([^\s]+)/.exec(mailer.sent.at(-1).text)[1]);
  };
  const auditActions = async (userId) =>
    (await t.ownerDb('audit_log').where({ entity_id: userId }).orderBy('created_at')).map(
      (r) => r.action,
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    const [alpha, beta, gamma] = await t
      .ownerDb('tenants')
      .insert([
        { code: 'AAAA', name: 'Alpha Traders' },
        { code: 'BBBB', name: 'Beta Systems' },
        { code: 'CCCC', name: 'Gamma Closed', status: 'suspended' },
      ])
      .returning('id');
    Object.assign(ids, { alpha: alpha.id, beta: beta.id, gamma: gamma.id });
    const hA = await hashPassword(PW_ALI);
    const hB = await hashPassword(PW_BILAL);
    const users = await t
      .ownerDb('users')
      .insert([
        {
          tenant_id: alpha.id,
          full_name: 'Ali Khan',
          email: 'ali@alpha.test',
          phone: '+923001112233',
          password_hash: hA,
        },
        { tenant_id: beta.id, full_name: 'Bilal Shah', email: 'ali@alpha.test', password_hash: hB },
        {
          tenant_id: alpha.id,
          full_name: 'Disabled User',
          email: 'off@alpha.test',
          password_hash: hA,
          status: 'disabled',
        },
        { tenant_id: gamma.id, full_name: 'Gamma User', email: 'g@gamma.test', password_hash: hA },
        {
          tenant_id: alpha.id,
          full_name: 'Lock Target',
          email: 'lock@alpha.test',
          password_hash: hA,
        },
        {
          tenant_id: alpha.id,
          full_name: 'Two Step',
          email: 'twostep@alpha.test',
          password_hash: hA,
        },
        {
          tenant_id: alpha.id,
          full_name: 'Reset Me',
          email: 'reset@alpha.test',
          password_hash: hA,
        },
      ])
      .returning(['id', 'email']);
    Object.assign(ids, {
      ali: users[0].id,
      bilal: users[1].id,
      lock: users[4].id,
      twostep: users[5].id,
      reset: users[6].id,
    });

    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'integration-access-secret-value-123',
      JWT_REFRESH_SECRET: 'integration-refresh-secret-value-456',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({ config, logger: createLogger(config), db: t.appDb, mailer, sms });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    // Every request comes from 127.0.0.1; start each test with clean counters.
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('login', () => {
    it('signs in with company code + email and sets a safe refresh cookie', async () => {
      const res = await login('AAAA', 'ali@alpha.test', PW_ALI);
      expect(res.status).toBe(200);
      expect(res.body.twoFactorRequired).toBe(false);
      expect(res.body.accessToken).toBeTruthy();
      expect(JSON.stringify(res.body)).not.toContain(refreshCookie(res).value);
      const { raw } = refreshCookie(res);
      expect(raw).toMatch(/HttpOnly/i);
      expect(raw).toMatch(/Secure/i);
      expect(raw).toMatch(/SameSite=Strict/i);
      expect(raw).toMatch(/Path=\/api\/v1\/auth/);
      expect(res.headers['cache-control']).toBe('no-store');

      const me = await request(app).get('/api/v1/auth/me').set(bearer(res.body.accessToken));
      expect(me.status).toBe(200);
      expect(me.body.user).toMatchObject({
        id: ids.ali,
        companyCode: 'AAAA',
        twoFactorEnabled: false,
      });
      expect(await auditActions(ids.ali)).toContain('auth.login');
    });

    it('signs in with phone, lower-case code and mixed-case email', async () => {
      expect((await login('AAAA', '+923001112233', PW_ALI)).status).toBe(200);
      expect((await login(' aaaa ', ' ALI@Alpha.TEST ', PW_ALI)).status).toBe(200);
    });

    it('keeps companies apart when the same email exists in both', async () => {
      const b = await login('BBBB', 'ali@alpha.test', PW_BILAL);
      expect(b.status).toBe(200);
      expect(b.body.user.id).toBe(ids.bilal);
      expect((await login('BBBB', 'ali@alpha.test', PW_ALI)).status).toBe(401);
    });

    it('gives the same answer for a wrong password, unknown email and unknown company', async () => {
      const answers = await Promise.all([
        login('AAAA', 'ali@alpha.test', 'wrong-password-123'),
        login('AAAA', 'nobody@alpha.test', PW_ALI),
        login('ZZZZ', 'ali@alpha.test', PW_ALI),
        login('not-a-code', 'ali@alpha.test', PW_ALI),
      ]);
      for (const res of answers) {
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('INVALID_LOGIN');
        expect(res.body.error.message).toBe(answers[0].body.error.message);
      }
      expect(
        await waitFor(async () => (await auditActions(ids.ali)).includes('auth.login_failed')),
      ).toBe(true);
    });

    it('blocks a suspended company and a disabled user only after a correct password', async () => {
      expect((await login('CCCC', 'g@gamma.test', PW_ALI)).body.error.code).toBe(
        'COMPANY_NOT_ACTIVE',
      );
      expect((await login('CCCC', 'g@gamma.test', 'wrong-password-123')).body.error.code).toBe(
        'INVALID_LOGIN',
      );
      expect((await login('AAAA', 'off@alpha.test', PW_ALI)).body.error.code).toBe(
        'ACCOUNT_NOT_ACTIVE',
      );
    });

    it('locks an account after 5 wrong passwords, even for the right password', async () => {
      for (let i = 0; i < 5; i += 1) {
        expect((await login('AAAA', 'lock@alpha.test', `wrong-password-${i}`)).status).toBe(401);
      }
      const locked = await login('AAAA', 'lock@alpha.test', PW_ALI);
      expect(locked.status).toBe(429);
      expect(locked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      // Another account is not affected.
      expect((await login('AAAA', 'ali@alpha.test', PW_ALI)).status).toBe(200);
    });

    it('locks unknown accounts the same way (no hint that they do not exist)', async () => {
      for (let i = 0; i < 5; i += 1) await login('AAAA', 'ghost@alpha.test', `wrong-${i}-password`);
      expect((await login('AAAA', 'ghost@alpha.test', 'wrong-x-password')).status).toBe(429);
    });

    it('limits attempts per IP address', async () => {
      const results = [];
      for (let i = 0; i < 101; i += 1) {
        results.push((await login('AAAA', `spray${i}@alpha.test`, 'wrong-password-1')).status);
      }
      expect(results.slice(0, 100).every((s) => s === 401)).toBe(true);
      expect(results[100]).toBe(429);
    });

    it('holds the account lockout against a burst of parallel guesses', async () => {
      const burst = await Promise.all(
        Array.from({ length: 20 }, (_, i) => login('AAAA', 'burst@alpha.test', `guess-${i}-pw`)),
      );
      const checked = burst.filter((r) => r.status === 401).length;
      expect(checked).toBeLessThanOrEqual(5);
      expect(burst.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(15);
    });

    it('rejects bad input without echoing it', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ companyCode: 'AAAA', identifier: 'a' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('sessions and refresh', () => {
    it('rotates the refresh token and detects reuse of an old one', async () => {
      const first = await login('AAAA', 'ali@alpha.test', PW_ALI);
      const c1 = refreshCookie(first);

      const r1 = await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', c1.header);
      expect(r1.status).toBe(200);
      const c2 = refreshCookie(r1);
      expect(c2.value).not.toBe(c1.value);

      // Pretend the rotation happened a minute ago, then replay the old token (stolen cookie).
      await t
        .ownerDb('sessions')
        .where({ revoked_reason: 'rotated' })
        .update({ revoked_at: t.ownerDb.raw("now() - interval '1 minute'") });
      const replay = await request(app)
        .post('/api/v1/auth/refresh')
        .set(CSRF)
        .set('cookie', c1.header);
      expect(replay.status).toBe(401);

      // The whole login is now ended: the newest token and the access token stop working.
      expect(
        (await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', c2.header)).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(r1.body.accessToken))).status,
      ).toBe(401);
      const alarms = await t.ownerDb('audit_log').where({ action: 'auth.refresh_reuse_detected' });
      expect(alarms.length).toBeGreaterThan(0);
    });

    it('treats two tabs refreshing at once as a race, not a theft', async () => {
      const c1 = refreshCookie(await login('AAAA', 'ali@alpha.test', PW_ALI));
      const first = await request(app)
        .post('/api/v1/auth/refresh')
        .set(CSRF)
        .set('cookie', c1.header);
      expect(first.status).toBe(200);
      const second = await request(app)
        .post('/api/v1/auth/refresh')
        .set(CSRF)
        .set('cookie', c1.header);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('REFRESH_RACE');
      // The losing tab must not wipe the new cookie, and the login stays alive.
      expect(refreshCookie(second)).toBeNull();
      const c2 = refreshCookie(first);
      expect(
        (await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', c2.header)).status,
      ).toBe(200);
    });

    it('requires the CSRF header and a valid cookie to refresh', async () => {
      const c = refreshCookie(await login('AAAA', 'ali@alpha.test', PW_ALI));
      expect((await request(app).post('/api/v1/auth/refresh').set('cookie', c.header)).status).toBe(
        403,
      );
      expect((await request(app).post('/api/v1/auth/refresh').set(CSRF)).status).toBe(401);
      const forged = `${REFRESH_COOKIE}=${c.value.slice(0, -4)}AAAA`;
      expect(
        (await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', forged)).status,
      ).toBe(401);
    });

    it('cannot use a refresh token against another company by changing its tenant part', async () => {
      const c = refreshCookie(await login('AAAA', 'ali@alpha.test', PW_ALI));
      const [, id, secret] = c.value.split('.');
      const moved = `${REFRESH_COOKIE}=${ids.beta}.${id}.${secret}`;
      expect(
        (await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', moved)).status,
      ).toBe(401);
    });

    it('logout ends the login for both refresh and access tokens', async () => {
      const res = await login('AAAA', 'ali@alpha.test', PW_ALI);
      const c = refreshCookie(res);
      expect(
        (await request(app).post('/api/v1/auth/logout').set(CSRF).set('cookie', c.header)).status,
      ).toBe(204);
      expect(
        (await request(app).post('/api/v1/auth/refresh').set(CSRF).set('cookie', c.header)).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(res.body.accessToken))).status,
      ).toBe(401);
    });

    it('lists own sessions, revokes one, and logs out everywhere', async () => {
      const a = await login('AAAA', 'ali@alpha.test', PW_ALI);
      const b = await login('AAAA', 'ali@alpha.test', PW_ALI);
      const list = await request(app).get('/api/v1/auth/sessions').set(bearer(a.body.accessToken));
      expect(list.status).toBe(200);
      expect(list.body.data.filter((s) => s.current)).toHaveLength(1);
      const other = list.body.data.find((s) => !s.current);

      expect(
        (
          await request(app)
            .delete(`/api/v1/auth/sessions/${other.id}`)
            .set(bearer(a.body.accessToken))
        ).status,
      ).toBe(204);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(b.body.accessToken))).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(a.body.accessToken))).status,
      ).toBe(200);

      expect(
        (await request(app).post('/api/v1/auth/logout-all').set(bearer(a.body.accessToken))).status,
      ).toBe(204);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(a.body.accessToken))).status,
      ).toBe(401);
    });

    it("cannot revoke another company's session", async () => {
      const a = await login('AAAA', 'ali@alpha.test', PW_ALI);
      const b = await login('BBBB', 'ali@alpha.test', PW_BILAL);
      const bSessions = await request(app)
        .get('/api/v1/auth/sessions')
        .set(bearer(b.body.accessToken));
      const bId = bSessions.body.data[0].id;
      expect(
        (await request(app).delete(`/api/v1/auth/sessions/${bId}`).set(bearer(a.body.accessToken)))
          .status,
      ).toBe(404);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(b.body.accessToken))).status,
      ).toBe(200);
    });

    it('rejects missing, malformed and expired-looking access tokens', async () => {
      expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
      expect(
        (await request(app).get('/api/v1/auth/me').set('authorization', 'Bearer nope')).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/auth/me').set('authorization', 'Basic abc')).status,
      ).toBe(401);
    });
  });

  describe('password change and reset', () => {
    it('changes the password, keeps this login and ends the others', async () => {
      const keep = await login('AAAA', 'reset@alpha.test', PW_ALI);
      const other = await login('AAAA', 'reset@alpha.test', PW_ALI);
      const h = bearer(keep.body.accessToken);

      const wrong = await request(app)
        .post('/api/v1/auth/password/change')
        .set(h)
        .send({ currentPassword: 'nope-nope-nope', newPassword: 'blue-mango-19-chair' });
      expect(wrong.body.error.code).toBe('WRONG_PASSWORD');
      const weak = await request(app)
        .post('/api/v1/auth/password/change')
        .set(h)
        .send({ currentPassword: PW_ALI, newPassword: 'password123' });
      expect(weak.body.error.code).toBe('WEAK_PASSWORD');

      const ok = await request(app)
        .post('/api/v1/auth/password/change')
        .set(h)
        .send({ currentPassword: PW_ALI, newPassword: 'blue-mango-19-chair' });
      expect(ok.status).toBe(204);
      expect((await request(app).get('/api/v1/auth/me').set(h)).status).toBe(200);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(other.body.accessToken))).status,
      ).toBe(401);
      expect((await login('AAAA', 'reset@alpha.test', PW_ALI)).status).toBe(401);
      expect((await login('AAAA', 'reset@alpha.test', 'blue-mango-19-chair')).status).toBe(200);
      expect(await auditActions(ids.reset)).toContain('auth.password_changed');
    });

    it('sends a reset link only for a real account, with the same answer either way', async () => {
      mailer.sent.length = 0;
      const unknown = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ companyCode: 'AAAA', email: 'nobody@alpha.test' });
      const known = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ companyCode: 'AAAA', email: 'reset@alpha.test' });
      expect(unknown.status).toBe(202);
      expect(known.status).toBe(202);
      expect(known.body).toEqual(unknown.body);
      await waitFor(() => mailer.sent.length > 0);
      await new Promise((r) => setTimeout(r, 200));
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].to).toBe('reset@alpha.test');
      expect(mailer.sent[0].text).toMatch(/https:\/\/app\.example\.test\/reset-password#token=/);
    });

    it('resets the password once with the emailed token and ends all logins', async () => {
      mailer.sent.length = 0;
      const before = await login('AAAA', 'reset@alpha.test', 'blue-mango-19-chair');
      await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ companyCode: 'aaaa', email: 'RESET@alpha.test' });
      const token = await resetLinkToken();

      const weak = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token, newPassword: 'password123' });
      expect(weak.body.error.code).toBe('WEAK_PASSWORD');
      const ok = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token, newPassword: 'silver-kite-58-road' });
      expect(ok.status).toBe(204);
      const again = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token, newPassword: 'another-kite-58-road' });
      expect(again.body.error.code).toBe('RESET_LINK_INVALID');

      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(before.body.accessToken))).status,
      ).toBe(401);
      expect((await login('AAAA', 'reset@alpha.test', 'silver-kite-58-road')).status).toBe(200);
      expect(await auditActions(ids.reset)).toEqual(
        expect.arrayContaining(['auth.password_reset_requested', 'auth.password_reset']),
      );
    });

    it('refuses an expired or tampered reset token', async () => {
      mailer.sent.length = 0;
      await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ companyCode: 'AAAA', email: 'reset@alpha.test' });
      const token = await resetLinkToken();
      const tampered = `${token.slice(0, -2)}xx`;
      expect(
        (
          await request(app)
            .post('/api/v1/auth/password/reset')
            .send({ token: tampered, newPassword: 'calm-river-31-hill' })
        ).status,
      ).toBe(400);
      await t
        .ownerDb('password_reset_tokens')
        .update({ expires_at: t.ownerDb.raw("now() - interval '1 minute'") });
      expect(
        (
          await request(app)
            .post('/api/v1/auth/password/reset')
            .send({ token, newPassword: 'calm-river-31-hill' })
        ).status,
      ).toBe(400);
    });
  });

  describe('two-step sign-in (2FA)', () => {
    let secret;
    let recoveryCodes;
    const codeAt = (offset = 0) => hotp(base32Decode(secret), currentStep() + offset);

    it('is turned on only after confirming a code', async () => {
      const s = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      const h = bearer(s.body.accessToken);
      // A stolen access token alone cannot start 2FA setup: the password is needed.
      expect((await request(app).post('/api/v1/auth/2fa/setup').set(h).send({})).status).toBe(400);
      const wrongPw = await request(app)
        .post('/api/v1/auth/2fa/setup')
        .set(h)
        .send({ password: 'wrong-password-1' });
      expect(wrongPw.body.error.code).toBe('WRONG_PASSWORD');
      const setup = await request(app)
        .post('/api/v1/auth/2fa/setup')
        .set(h)
        .send({ password: PW_ALI });
      expect(setup.status).toBe(200);
      secret = setup.body.secret;
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);

      const stored = await t
        .ownerDb('users')
        .where({ id: ids.twostep })
        .first('two_factor_pending_enc');
      expect(stored.two_factor_pending_enc).not.toContain(secret);

      expect(
        (await request(app).post('/api/v1/auth/2fa/enable').set(h).send({ code: '000000' })).status,
      ).toBe(400);
      const on = await request(app)
        .post('/api/v1/auth/2fa/enable')
        .set(h)
        .send({ code: codeAt(0) });
      expect(on.status).toBe(200);
      recoveryCodes = on.body.recoveryCodes;
      expect(recoveryCodes).toHaveLength(10);
      const rows = await t.ownerDb('user_recovery_codes').where({ user_id: ids.twostep });
      expect(rows.map((r) => r.code_hash)).not.toContain(recoveryCodes[0]);
    });

    it('then asks for a code at sign-in and refuses a replayed code', async () => {
      const step1 = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      expect(step1.body).toEqual({ twoFactorRequired: true, challengeToken: expect.any(String) });
      expect(refreshCookie(step1)).toBeNull();

      const bad = await request(app)
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.body.challengeToken, code: '123456' });
      expect(bad.status).toBe(401);

      const code = codeAt(1); // the current step was used to turn 2FA on
      const ok = await request(app)
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.body.challengeToken, code });
      expect(ok.status).toBe(200);
      expect(refreshCookie(ok)).not.toBeNull();

      const step1b = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      const replay = await request(app)
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1b.body.challengeToken, code });
      expect(replay.status).toBe(401);
    });

    it('accepts each recovery code once', async () => {
      const step1 = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      const use = (code) =>
        request(app)
          .post('/api/v1/auth/login/2fa')
          .send({ challengeToken: step1.body.challengeToken, code });
      expect((await use(recoveryCodes[0].toLowerCase())).status).toBe(200);
      expect((await use(recoveryCodes[0])).status).toBe(401);
    });

    it('a challenge token is not an access token', async () => {
      const step1 = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(step1.body.challengeToken))).status,
      ).toBe(401);
    });

    it('locks the 2FA step after 5 wrong codes', async () => {
      const step1 = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      for (let i = 0; i < 5; i += 1) {
        await request(app)
          .post('/api/v1/auth/login/2fa')
          .send({ challengeToken: step1.body.challengeToken, code: '000000' });
      }
      const locked = await request(app)
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.body.challengeToken, code: recoveryCodes[1] });
      expect(locked.status).toBe(429);
    });

    it('can be turned off only with the password and a code', async () => {
      const step1 = await login('AAAA', 'twostep@alpha.test', PW_ALI);
      const s = await request(app)
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.body.challengeToken, code: recoveryCodes[2] });
      const h = bearer(s.body.accessToken);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/2fa/disable')
            .set(h)
            .send({ password: 'wrong-password-1', code: recoveryCodes[3] })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/2fa/disable')
            .set(h)
            .send({ password: PW_ALI, code: recoveryCodes[3] })
        ).status,
      ).toBe(204);
      expect((await login('AAAA', 'twostep@alpha.test', PW_ALI)).body.twoFactorRequired).toBe(
        false,
      );
      expect(await auditActions(ids.twostep)).toEqual(
        expect.arrayContaining(['auth.2fa_enabled', 'auth.2fa_failed', 'auth.2fa_disabled']),
      );
    });
  });

  describe('signup and verification (goal 5)', () => {
    it('rejects bot signup with honeypot', async () => {
      const res = await request(app).post('/api/v1/auth/signup').send({
        fullName: 'Bot Spammer',
        email: 'bot@spam.test',
        phone: '0300 1234567',
        password: 'ValidPassword123!',
        acceptTerms: true,
        honeypot: 'filled by bot',
      });
      expect(res.status).toBe(400);
    });

    it('rejects weak password with user name', async () => {
      const res = await request(app).post('/api/v1/auth/signup').send({
        fullName: 'Hamza Tariq',
        email: 'hamza@test.com',
        phone: '0300 1234567',
        password: 'HamzaTariq123!',
        acceptTerms: true,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('WEAK_PASSWORD');
    });

    it('signs up owner, sends email and SMS OTP, and allows verification', async () => {
      mailer.sent.length = 0;
      sms.sent.length = 0;

      const signupRes = await request(app).post('/api/v1/auth/signup').send({
        fullName: 'Tariq Mehmood',
        email: 'tariq@integrators.test',
        phone: '0300 9876543',
        password: 'SecretBattery1234!',
        acceptTerms: true,
      });

      expect(signupRes.status).toBe(201);
      expect(signupRes.body.companyCode).toBeDefined();
      expect(signupRes.body.accessToken).toBeDefined();
      expect(signupRes.body.user.emailVerified).toBe(false);
      expect(signupRes.body.user.phoneVerified).toBe(false);
      expect(signupRes.body.user.tenantStatus).toBe('draft');
      expect(refreshCookie(signupRes)).not.toBeNull();

      const userToken = signupRes.body.accessToken;
      const userHeaders = bearer(userToken);

      // Verify email and SMS were dispatched
      await waitFor(() => mailer.sent.length > 0);
      await waitFor(() => sms.sent.length > 0);

      const emailText = mailer.sent.at(-1).text;
      const emailCode = /verification code is: ([0-9]{6})/.exec(emailText)[1];
      const smsMsg = sms.sent.at(-1).message;
      const smsCode = /verification code is: ([0-9]{6})/.exec(smsMsg)[1];

      expect(emailCode).toBeDefined();
      expect(smsCode).toBeDefined();

      // Test wrong email code
      const wrongEmailRes = await request(app)
        .post('/api/v1/auth/verify/email')
        .set(userHeaders)
        .send({ code: '000000' });
      expect(wrongEmailRes.status).toBe(400);
      expect(wrongEmailRes.body.error.code).toBe('INVALID_CODE');

      // Test correct email code
      const correctEmailRes = await request(app)
        .post('/api/v1/auth/verify/email')
        .set(userHeaders)
        .send({ code: emailCode });
      expect(correctEmailRes.status).toBe(200);
      expect(correctEmailRes.body.user.emailVerified).toBe(true);

      // Test wrong SMS code
      const wrongSmsRes = await request(app)
        .post('/api/v1/auth/verify/phone')
        .set(userHeaders)
        .send({ code: '999999' });
      expect(wrongSmsRes.status).toBe(400);

      // Test correct SMS code
      const correctSmsRes = await request(app)
        .post('/api/v1/auth/verify/phone')
        .set(userHeaders)
        .send({ code: smsCode });
      expect(correctSmsRes.status).toBe(200);
      expect(correctSmsRes.body.user.phoneVerified).toBe(true);

      // Verify me endpoint returns verified status
      const meRes = await request(app).get('/api/v1/auth/me').set(userHeaders);
      expect(meRes.status).toBe(200);
      expect(meRes.body.user.emailVerified).toBe(true);
      expect(meRes.body.user.phoneVerified).toBe(true);
    });

    it('supports direct email verification link token', async () => {
      mailer.sent.length = 0;
      const signupRes = await request(app).post('/api/v1/auth/signup').send({
        fullName: 'Direct Link User',
        email: 'direct@integrators.test',
        phone: '0301 5554433',
        password: 'SecretBattery999!',
        acceptTerms: true,
      });
      expect(signupRes.status).toBe(201);
      const userHeaders = bearer(signupRes.body.accessToken);

      await waitFor(() => mailer.sent.length > 0);
      const emailText = mailer.sent.at(-1).text;
      const token = /#token=([^\s]+)/.exec(emailText)[1];

      const verifyRes = await request(app)
        .post('/api/v1/auth/verify/email-token')
        .set(userHeaders)
        .send({ token });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.user.emailVerified).toBe(true);
    });

    it('enforces 60-second cooldown on resending codes', async () => {
      const signupRes = await request(app).post('/api/v1/auth/signup').send({
        fullName: 'Cooldown Tester',
        email: 'cooldown@test.com',
        phone: '0302 1112223',
        password: 'SecretBattery888!',
        acceptTerms: true,
      });
      expect(signupRes.status).toBe(201);
      const userHeaders = bearer(signupRes.body.accessToken);

      // Immediately trying to resend triggers 429 RATE_LIMITED
      const resendRes = await request(app)
        .post('/api/v1/auth/verify/resend-email')
        .set(userHeaders);
      expect(resendRes.status).toBe(429);
      expect(resendRes.body.error.code).toBe('RATE_LIMITED');
    });
  });
});
