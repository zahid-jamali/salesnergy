// Salesnergy team login over HTTP against real Postgres: mandatory 2FA, token separation, lockout.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { createSuperUser } from '../../cli/create-superuser.js';
import { hashPassword } from '../auth/password.js';
import { base32Decode, currentStep, generateTotpSecret, hotp } from '../auth/totp.js';
import { twoFactorKey } from '../auth/two-factor-key.js';
import { PLATFORM_REFRESH_COOKIE } from './routes.js';

const PW = 'harbour-violet-63-stone';
const JWT_ACCESS_SECRET = 'platform-int-access-secret-12345';
const secretKey = twoFactorKey({ JWT_ACCESS_SECRET });
const CSRF = { 'x-requested-with': 'salesnergy' };
const bearer = (t) => ({ authorization: `Bearer ${t}` });

/** @param {import('supertest').Response} res */
function cookieOf(res) {
  const raw = [res.headers['set-cookie'] ?? []]
    .flat()
    .find((c) => c.startsWith(`${PLATFORM_REFRESH_COOKIE}=`));
  return raw ? { raw, header: raw.split(';')[0] } : null;
}

describe.skipIf(!hasAdminUrl)('platform login (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let secret;
  let recoveryCodes;
  let superId;
  let companyToken;

  const login = (email, password = PW) =>
    request(app).post('/api/v1/platform/auth/login').send({ email, password });
  const codeAt = (offset) => hotp(base32Decode(secret), currentStep() + offset);
  /** Full sign-in for the (already enrolled) super user with a fresh code offset. */
  const signIn = async (offset) => {
    // Codes are valid one 30-second step either side; forget the last used step so the current code
    // can be used again in this test run (replay protection is tested separately).
    await t
      .ownerDb('platform_users')
      .where({ email: 'boss@salesnergy.test' })
      .update({ two_factor_last_step: null });
    const step1 = await login('boss@salesnergy.test');
    return request(app)
      .post('/api/v1/platform/auth/login/2fa')
      .send({ challengeToken: step1.body.challengeToken, code: codeAt(offset) });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    secret = generateTotpSecret();
    ({ id: superId, recoveryCodes } = await createSuperUser(
      t.ownerDb,
      {
        fullName: 'Boss Admin',
        email: ' Boss@Salesnergy.test ',
        password: PW,
        totpSecret: secret,
        totpCode: codeAt(0),
      },
      { secretKey },
    ));
    await t.ownerDb('platform_users').insert({
      email: 'off@salesnergy.test',
      full_name: 'Disabled Admin',
      password_hash: await hashPassword(PW),
      role: 'platform_manager',
      status: 'disabled',
    });

    // A normal company user, to prove company tokens never work on platform routes.
    const [tenant] = await t
      .ownerDb('tenants')
      .insert({ code: 'CCCC', name: 'Customer Co', status: 'active' })
      .returning('id');
    await t.ownerDb('users').insert({
      tenant_id: tenant.id,
      full_name: 'Company Owner',
      email: 'owner@customer.test',
      password_hash: await hashPassword(PW),
      email_verified_at: t.ownerDb.fn.now(),
      phone_verified_at: t.ownerDb.fn.now(),
    });

    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET,
      JWT_REFRESH_SECRET: 'platform-int-refresh-secret-6789',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    const company = await request(app)
      .post('/api/v1/auth/login')
      .send({ companyCode: 'CCCC', identifier: 'owner@customer.test', password: PW });
    expect(company.status).toBe(200);
    companyToken = company.body.accessToken;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('super user command', () => {
    it('refuses weak passwords, wrong app codes and duplicate emails', async () => {
      const base = { fullName: 'X', email: 'x@salesnergy.test', password: PW, totpSecret: secret };
      await expect(
        createSuperUser(
          t.ownerDb,
          { ...base, password: 'password123', totpCode: codeAt(0) },
          { secretKey },
        ),
      ).rejects.toThrow(/too common/);
      await expect(
        createSuperUser(t.ownerDb, { ...base, totpCode: '000000' }, { secretKey }),
      ).rejects.toThrow(/not correct/);
      await expect(
        createSuperUser(
          t.ownerDb,
          { ...base, email: 'boss@salesnergy.test', totpCode: codeAt(0) },
          { secretKey },
        ),
      ).rejects.toThrow(/already exists/);
    });

    it('enrolls 2FA on the server: secret stored encrypted, recovery codes hashed', async () => {
      const row = await t.ownerDb('platform_users').where({ id: superId }).first();
      expect(row.two_factor_enabled_at).not.toBeNull();
      expect(row.two_factor_secret_enc).not.toContain(secret);
      const codes = await t
        .ownerDb('platform_recovery_codes')
        .where({ user_id: superId })
        .pluck('code_hash');
      expect(codes).toHaveLength(10);
      expect(codes).not.toContain(recoveryCodes[0]);
    });

    it('the company database user cannot create platform users, change their 2FA or read secrets it does not need', async () => {
      await expect(
        t.appDb('platform_users').insert({
          email: 'evil@x.test',
          full_name: 'E',
          password_hash: 'x'.repeat(30),
          role: 'super_user',
        }),
      ).rejects.toThrow(/permission denied/);
      await expect(t.appDb('platform_users').select('password_hash')).rejects.toThrow(
        /permission denied/,
      );
      for (const change of [
        { two_factor_secret_enc: 'attacker' },
        { two_factor_enabled_at: null },
        { role: 'super_user' },
      ]) {
        await expect(
          t.appDb('platform_users').where({ id: superId }).update(change),
        ).rejects.toThrow(/permission denied/);
      }
      await expect(t.appDb('platform_recovery_codes').select('*')).rejects.toThrow(
        /permission denied/,
      );
      await expect(t.appDb('platform_audit_log').select('*')).rejects.toThrow(/permission denied/);
    });
  });

  describe('sign-in', () => {
    it('gives the same answer for a wrong password and an unknown email', async () => {
      const a = await login('boss@salesnergy.test', 'wrong-password-1');
      const b = await login('nobody@salesnergy.test');
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body.error.message).toBe(b.body.error.message);
    });

    it('never gives a session for the password alone', async () => {
      const step1 = await login('BOSS@salesnergy.test');
      expect(step1.status).toBe(200);
      expect(step1.body).toEqual({ step: 'code', challengeToken: expect.any(String) });
      expect(cookieOf(step1)).toBeNull();
      const actions = await t
        .ownerDb('platform_audit_log')
        .where({ entity_id: superId })
        .pluck('action');
      expect(actions).toContain('platform.password_ok');
    });

    it('refuses an account without two-step sign-in instead of letting it be set up over the network', async () => {
      await t.ownerDb('platform_users').insert({
        email: 'new@salesnergy.test',
        full_name: 'New Manager',
        password_hash: await hashPassword(PW),
        role: 'platform_manager',
        presets: ['billing'],
      });
      const res = await login('new@salesnergy.test');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('TWO_FACTOR_NOT_SET_UP');
      for (const path of ['/api/v1/platform/auth/2fa/setup', '/api/v1/platform/auth/2fa/enable']) {
        // Gone: unknown platform paths fall through to the company login check, never a session.
        expect([401, 404]).toContain((await request(app).post(path).send({})).status);
      }
    });

    it('signs in with the app code and sets a safe cookie', async () => {
      const s = await signIn(0);
      expect(s.status).toBe(200);
      expect(s.body.user).toMatchObject({
        role: 'super_user',
      });
      expect(s.body.user.permissions).toContain('platform.payment.verify');
      const c = cookieOf(s);
      expect(c.raw).toMatch(/HttpOnly/i);
      expect(c.raw).toMatch(/SameSite=Strict/i);
      expect(c.raw).toMatch(/Path=\/api\/v1\/platform\/auth/);
      const me = await request(app).get('/api/v1/platform/auth/me').set(bearer(s.body.accessToken));
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe('boss@salesnergy.test');
    });
  });

  describe('later sign-ins need a code', () => {
    it('asks for a code, refuses a replayed one, accepts a recovery code once', async () => {
      const ok = await signIn(1);
      expect(ok.status).toBe(200);
      const step1 = await login('boss@salesnergy.test');
      const replay = await request(app)
        .post('/api/v1/platform/auth/login/2fa')
        .send({ challengeToken: step1.body.challengeToken, code: codeAt(1) });
      expect(replay.status).toBe(401);
      const use = (code) =>
        request(app)
          .post('/api/v1/platform/auth/login/2fa')
          .send({ challengeToken: step1.body.challengeToken, code });
      expect((await use(recoveryCodes[0])).status).toBe(200);
      expect((await use(recoveryCodes[0])).status).toBe(401);
    });

    it('a challenge token is not an access token', async () => {
      const step1 = await login('boss@salesnergy.test');
      expect(
        (await request(app).get('/api/v1/platform/auth/me').set(bearer(step1.body.challengeToken)))
          .status,
      ).toBe(401);
    });

    it('locks 2FA after 5 wrong codes, even with parallel guesses', async () => {
      const step1 = await login('boss@salesnergy.test');
      const burst = await Promise.all(
        Array.from({ length: 12 }, () =>
          request(app)
            .post('/api/v1/platform/auth/login/2fa')
            .send({ challengeToken: step1.body.challengeToken, code: '000000' }),
        ),
      );
      expect(burst.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
      expect(burst.some((r) => r.status === 429)).toBe(true);
    });

    it('refuses a disabled user only after a correct password', async () => {
      expect((await login('off@salesnergy.test')).body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
      expect((await login('off@salesnergy.test', 'wrong-password-1')).body.error.code).toBe(
        'INVALID_LOGIN',
      );
    });
  });

  describe('company and platform tokens never cross over', () => {
    it('a company token is refused on platform routes', async () => {
      expect(
        (await request(app).get('/api/v1/platform/auth/me').set(bearer(companyToken))).status,
      ).toBe(401);
      expect(
        (await request(app).post('/api/v1/platform/auth/logout-all').set(bearer(companyToken)))
          .status,
      ).toBe(401);
    });

    it('a platform token is refused on company routes', async () => {
      const s = await signIn(0);
      expect(s.status).toBe(200);
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(s.body.accessToken))).status,
      ).toBe(401);
      expect((await request(app).get('/api/v1/users').set(bearer(s.body.accessToken))).status).toBe(
        401,
      );
    });
  });

  describe('sessions', () => {
    it('rotates the refresh cookie, and logout ends the login', async () => {
      const s = await signIn(0);
      const r1 = await request(app)
        .post('/api/v1/platform/auth/refresh')
        .set(CSRF)
        .set('cookie', cookieOf(s).header);
      expect(r1.status).toBe(200);
      expect(
        (
          await request(app)
            .post('/api/v1/platform/auth/refresh')
            .set('cookie', cookieOf(r1).header)
        ).status,
      ).toBe(403);
      const out = await request(app)
        .post('/api/v1/platform/auth/logout')
        .set(CSRF)
        .set('cookie', cookieOf(r1).header);
      expect(out.status).toBe(204);
      expect(
        (await request(app).get('/api/v1/platform/auth/me').set(bearer(r1.body.accessToken)))
          .status,
      ).toBe(401);
    });

    it('disabling a user ends their logins at once', async () => {
      const s = await signIn(0);
      await t.ownerDb('platform_users').where({ id: superId }).update({ status: 'disabled' });
      expect(
        (await request(app).get('/api/v1/platform/auth/me').set(bearer(s.body.accessToken))).status,
      ).toBe(401);
      await t.ownerDb('platform_users').where({ id: superId }).update({ status: 'active' });
    });

    it('records sign-ins in the platform audit log', async () => {
      const actions = await t.ownerDb('platform_audit_log').pluck('action');
      expect(actions).toEqual(
        expect.arrayContaining([
          'platform.superuser_created',
          'platform.password_ok',
          'platform.login',
          'platform.2fa_failed',
          'platform.logout',
        ]),
      );
    });
  });
});
