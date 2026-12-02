// Users and teams (goal 12) over HTTP against real Postgres: invitations, seats, editing, deactivating.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'lantern-orchid-42-river';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!hasAdminUrl)('users and teams (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const mailer = createMemoryMailer();
  const token = {};
  const company = {};
  const role = {};
  const id = {};
  let codeA;

  const api = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(bearer(token[who])).send(body);
  const lastInviteToken = () => decodeURIComponent(/#token=(\S+)/.exec(mailer.sent.at(-1).text)[1]);
  const accept = (tok, password = 'meadow-violin-58-river') =>
    request(app).post('/api/v1/invitations/accept').send({ token: tok, password });
  const login = (identifier, password) =>
    request(app).post('/api/v1/auth/login').send({ companyCode: codeA, identifier, password });

  async function newCompany(key, email, phone, legalName) {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ fullName: `${key} Owner`, email, phone, password: PW, acceptTerms: true });
    token[key] = signup.body.accessToken;
    await request(app).put('/api/v1/onboarding/step/1').set(bearer(token[key])).send({ legalName });
    await request(app)
      .put('/api/v1/onboarding/step/2')
      .set(bearer(token[key]))
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' });
    if (key === 'a') {
      // Two invitations typed in the wizard: they go out when the wizard finishes.
      await request(app)
        .put('/api/v1/onboarding/step/8')
        .set(bearer(token[key]))
        .send({ invites: [{ email: 'wiz@alpha.test', role: 'sales_manager' }] });
    }
    const fin = await request(app).post('/api/v1/onboarding/finish').set(bearer(token[key]));
    expect(fin.status).toBe(200);
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    id[`${key}Owner`] = user.id;
    return fin.body;
  }

  /** Adds an active member directly (test setup only). */
  async function member(key, email, templateKey, extra = {}) {
    const r = await t
      .ownerDb('roles')
      .where({ tenant_id: company.a, template_key: templateKey })
      .first('id');
    const [u] = await t
      .ownerDb('users')
      .insert({
        tenant_id: company.a,
        full_name: key,
        email,
        password_hash: await hashPassword(PW),
        email_verified_at: new Date(),
        phone_verified_at: new Date(),
        ...extra,
      })
      .returning('id');
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: r.id });
    id[key] = u.id;
    token[key] = (await login(email, PW)).body.accessToken;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'team-int-access-secret-1234567',
      JWT_REFRESH_SECRET: 'team-int-refresh-secret-7654321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer,
      sms: createMemorySmsProvider(),
    });
    const fin = await newCompany('a', 'owner@alpha.test', '0300 1112233', 'Alpha Traders Pvt Ltd');
    expect(fin.invites.sent).toEqual(['wiz@alpha.test']);
    await newCompany('b', 'owner@beta.test', '0300 4445566', 'Beta Systems Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    for (const key of ['company_manager', 'sales_manager', 'sales_executive', 'auditor']) {
      role[key] = (
        await t.ownerDb('roles').where({ tenant_id: company.a, template_key: key }).first('id')
      ).id;
    }
    // Room for the tests: the Free package allows 2 seats; give company A 10.
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.a })
      .update({ custom_limits: { maxUsers: 10 } });
    await member('cm', 'cm@alpha.test', 'company_manager');
    await member('smgr', 'smgr@alpha.test', 'sales_manager');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('invitations', () => {
    it('sent the wizard invitation with the right role', async () => {
      const wiz = await t.ownerDb('users').where({ email: 'wiz@alpha.test' }).first();
      expect(wiz.status).toBe('invited');
      const roles = await t.ownerDb('user_roles').where({ user_id: wiz.id }).pluck('role_id');
      expect(roles).toEqual([role.sales_manager]);
    });

    it('needs the user management permission', async () => {
      await member('exec', 'exec@alpha.test', 'sales_executive');
      const res = await api('exec', 'post', '/users', { fullName: 'X', email: 'x@alpha.test' });
      expect(res.status).toBe(403);
    });

    it('invites by email; the person chooses their own password and joins', async () => {
      mailer.sent.length = 0;
      const res = await api('cm', 'post', '/users', {
        fullName: 'Sara Ahmed',
        email: 'Sara@Alpha.test',
        roleIds: [role.sales_executive],
        reportsToId: id.smgr,
      });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        email: 'sara@alpha.test',
        status: 'invited',
        reportsToId: id.smgr,
      });
      expect(JSON.stringify(res.body)).not.toMatch(/password|token/i);
      expect(mailer.sent[0].to).toBe('sara@alpha.test');
      expect(mailer.sent[0].text).toContain(`company code is ${codeA}`);
      const tok = lastInviteToken();

      // Cannot sign in before accepting.
      expect((await login('sara@alpha.test', 'meadow-violin-58-river')).status).toBe(401);
      expect((await accept(tok, 'password123')).body.error.code).toBe('WEAK_PASSWORD');
      const ok = await accept(tok);
      expect(ok.status).toBe(200);
      expect(ok.body.data).toEqual({ companyCode: codeA, email: 'sara@alpha.test' });
      expect((await accept(tok)).body.error.code).toBe('INVITATION_INVALID');
      expect((await login('sara@alpha.test', 'meadow-violin-58-river')).status).toBe(200);
      id.sara = res.body.data.id;
      token.sara = (await login('sara@alpha.test', 'meadow-violin-58-river')).body.accessToken;
    });

    it('refuses a tampered, expired, replaced or cancelled link', async () => {
      const res = await api('cm', 'post', '/users', { fullName: 'Late', email: 'late@alpha.test' });
      const first = lastInviteToken();
      expect((await accept(`${first.slice(0, -3)}xyz`)).status).toBe(400);
      // Sending again replaces the old link.
      expect((await api('cm', 'post', `/users/${res.body.data.id}/invitation`)).status).toBe(204);
      expect((await accept(first)).status).toBe(400);
      const second = lastInviteToken();
      await t
        .ownerDb('user_invitations')
        .where({ user_id: res.body.data.id })
        .update({ expires_at: new Date(Date.now() - 1000) });
      expect((await accept(second)).status).toBe(400);
      // Cancelling frees the seat and kills the link.
      await api('cm', 'post', `/users/${res.body.data.id}/invitation`);
      const third = lastInviteToken();
      expect((await api('cm', 'delete', `/users/${res.body.data.id}/invitation`)).status).toBe(204);
      expect((await accept(third)).status).toBe(400);
    });

    it('a team manager can only add people to their own team, with roles they may give', async () => {
      const mine = await api('smgr', 'post', '/users', {
        fullName: 'Team New',
        email: 'teamnew@alpha.test',
      });
      // The Sales Manager template cannot manage users at all.
      expect(mine.status).toBe(403);
      // Give the sales manager a role that may invite team members, but not manage roles.
      const inviter = await api('a', 'post', '/roles', {
        name: 'Team inviter',
        grants: [
          { key: 'company.user.manage', scope: 'team' },
          { key: 'company.user.view', scope: 'team' },
        ],
      });
      await api('a', 'put', `/users/${id.smgr}/roles`, {
        roleIds: [role.sales_manager, inviter.body.data.id],
      });
      const ok = await api('smgr', 'post', '/users', {
        fullName: 'Team New',
        email: 'teamnew@alpha.test',
      });
      expect(ok.status).toBe(201);
      expect(ok.body.data.reportsToId).toBe(id.smgr);
      const elsewhere = await api('smgr', 'post', '/users', {
        fullName: 'X',
        email: 'x2@alpha.test',
        reportsToId: id.cm,
      });
      expect(elsewhere.status).toBe(403);
      const withRole = await api('smgr', 'post', '/users', {
        fullName: 'X',
        email: 'x3@alpha.test',
        roleIds: [role.auditor],
      });
      expect(withRole.status).toBe(403);
      await api('a', 'delete', `/users/${ok.body.data.id}/invitation`);
    });

    it('nobody but an owner gives the owner role through an invitation', async () => {
      const ownerRole = (
        await t.ownerDb('roles').where({ tenant_id: company.a, is_owner: true }).first('id')
      ).id;
      const res = await api('cm', 'post', '/users', {
        fullName: 'X',
        email: 'x4@alpha.test',
        roleIds: [ownerRole],
      });
      expect(res.status).toBe(403);
    });
  });

  describe('seats', () => {
    it('counts active people and open invitations, and stops at the package limit even in parallel', async () => {
      const seats = await api('cm', 'get', '/users/seats');
      expect(seats.body.data.maxUsers).toBe(10);
      const free = seats.body.data.availableSeats;
      const tries = await Promise.all(
        Array.from({ length: free + 3 }, (_, i) =>
          api('cm', 'post', '/users', { fullName: `P${i}`, email: `p${i}@alpha.test` }),
        ),
      );
      expect(tries.filter((r) => r.status === 201)).toHaveLength(free);
      expect(
        tries
          .filter((r) => r.status === 403)
          .every((r) => r.body.error.code === 'USER_LIMIT_REACHED'),
      ).toBe(true);
      expect((await api('cm', 'get', '/users/seats')).body.data.availableSeats).toBe(0);
      // Cancel them again for the next tests.
      for (const r of tries.filter((x) => x.status === 201)) {
        await api('cm', 'delete', `/users/${r.body.data.id}/invitation`);
      }
    });
  });

  describe('changing where someone signs in', () => {
    it('a corrected email cancels the old invitation link and sends a new one', async () => {
      const inv = await api('cm', 'post', '/users', { fullName: 'Typo', email: 'typo@alpha.test' });
      const old = lastInviteToken();
      const fix = await api('cm', 'patch', `/users/${inv.body.data.id}`, {
        email: 'real@alpha.test',
      });
      expect(fix.status).toBe(200);
      expect(mailer.sent.at(-1).to).toBe('real@alpha.test');
      expect((await accept(old)).status).toBe(400);
      const nope = await api('cm', 'patch', `/users/${inv.body.data.id}`, { email: null });
      expect(nope.status).toBe(400);
      expect((await accept(lastInviteToken())).status).toBe(200);
      await api('cm', 'patch', `/users/${inv.body.data.id}/status`, { status: 'disabled' });
    });

    it('a changed email ends password reset links sent to the old one', async () => {
      await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ companyCode: codeA, email: 'exec@alpha.test' });
      const reset = lastInviteToken();
      expect(
        (await api('cm', 'patch', `/users/${id.exec}`, { email: 'exec2@alpha.test' })).status,
      ).toBe(200);
      const res = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token: reset, newPassword: 'harbor-quartz-71-meadow' });
      expect(res.status).toBe(400);
    });

    it('only company-wide managers move other people to a new email', async () => {
      const mine = await api('smgr', 'post', '/users', {
        fullName: 'Team Two',
        email: 'team2@alpha.test',
      });
      expect(mine.status).toBe(201);
      const move = await api('smgr', 'patch', `/users/${mine.body.data.id}`, {
        email: 'elsewhere@alpha.test',
      });
      expect(move.status).toBe(403);
      const rename = await api('smgr', 'patch', `/users/${mine.body.data.id}`, {
        fullName: 'Team 2',
      });
      expect(rename.status).toBe(200);
      await api('smgr', 'delete', `/users/${mine.body.data.id}/invitation`);
    });

    it('limits how often one invitation is sent again, and refuses links in names', async () => {
      const inv = await api('cm', 'post', '/users', { fullName: 'Many', email: 'many@alpha.test' });
      for (let i = 0; i < 3; i += 1) {
        expect((await api('cm', 'post', `/users/${inv.body.data.id}/invitation`)).status).toBe(204);
      }
      expect((await api('cm', 'post', `/users/${inv.body.data.id}/invitation`)).status).toBe(429);
      await api('cm', 'delete', `/users/${inv.body.data.id}/invitation`);
      const spam = await api('cm', 'post', '/users', {
        fullName: 'Win a prize at https://evil.test',
        email: 'spam@alpha.test',
      });
      expect(spam.status).toBe(400);
    });
  });

  describe('editing and deactivating', () => {
    it('edits name, email and phone, and signs the person out when the email changes', async () => {
      const before = await login('sara@alpha.test', 'meadow-violin-58-river');
      const res = await api('cm', 'patch', `/users/${id.sara}`, {
        fullName: 'Sara A.',
        email: 'sara.a@alpha.test',
      });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ fullName: 'Sara A.', email: 'sara.a@alpha.test' });
      // The new email is not proven yet, so it is confirmed again at the next sign-in.
      expect(
        (await t.ownerDb('users').where({ id: id.sara }).first()).email_verified_at,
      ).toBeNull();
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(before.body.accessToken))).status,
      ).toBe(401);
      const dup = await api('cm', 'patch', `/users/${id.sara}`, { email: 'cm@alpha.test' });
      expect(dup.status).toBe(409);
    });

    it('nobody edits or deactivates someone with more access, and only owners act on owners', async () => {
      token.sara = (await login('sara.a@alpha.test', 'meadow-violin-58-river')).body.accessToken;
      expect((await api('sara', 'patch', `/users/${id.cm}`, { fullName: 'Hacked' })).status).toBe(
        403,
      );
      const inviterOnly = await api('smgr', 'patch', `/users/${id.cm}`, { fullName: 'Hacked' });
      expect([403, 404]).toContain(inviterOnly.status);
      expect((await api('cm', 'patch', `/users/${id.aOwner}`, { fullName: 'Hacked' })).status).toBe(
        403,
      );
      expect(
        (await api('cm', 'patch', `/users/${id.aOwner}/status`, { status: 'disabled' })).status,
      ).toBe(403);
    });

    it('deactivates (signs out, frees the seat) and reactivates', async () => {
      const s = await login('sara.a@alpha.test', 'meadow-violin-58-river');
      const used = (await api('cm', 'get', '/users/seats')).body.data.usedSeats;
      const off = await api('cm', 'patch', `/users/${id.sara}/status`, { status: 'disabled' });
      expect(off.body.data.status).toBe('disabled');
      expect(
        (await request(app).get('/api/v1/auth/me').set(bearer(s.body.accessToken))).status,
      ).toBe(401);
      expect((await login('sara.a@alpha.test', 'meadow-violin-58-river')).body.error.code).toBe(
        'ACCOUNT_NOT_ACTIVE',
      );
      expect((await api('cm', 'get', '/users/seats')).body.data.usedSeats).toBe(used - 1);
      expect(
        (await api('cm', 'patch', `/users/${id.sara}/status`, { status: 'active' })).body.data
          .status,
      ).toBe('active');
    });

    it('nobody deactivates themselves and the company keeps an owner', async () => {
      expect(
        (await api('a', 'patch', `/users/${id.aOwner}/status`, { status: 'disabled' })).status,
      ).toBe(403);
    });

    it("cannot see or change another company's people", async () => {
      expect((await api('a', 'patch', `/users/${id.bOwner}`, { fullName: 'X' })).status).toBe(404);
      expect(
        (await api('a', 'patch', `/users/${id.bOwner}/status`, { status: 'disabled' })).status,
      ).toBe(404);
      expect((await api('a', 'post', `/users/${id.bOwner}/invitation`)).status).toBe(404);
    });

    it('recorded every step', async () => {
      const actions = await t.ownerDb('audit_log').where({ tenant_id: company.a }).pluck('action');
      expect(actions).toEqual(
        expect.arrayContaining([
          'user.invited',
          'user.joined',
          'user.invitation_resent',
          'user.invitation_cancelled',
          'user.updated',
          'user.deactivated',
          'user.reactivated',
        ]),
      );
    });
  });
});
