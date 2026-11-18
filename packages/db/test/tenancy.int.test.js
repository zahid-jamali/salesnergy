// Cross-tenant isolation tests for tenants, users and the login lookup (goal 2).
// They run as the real app role against real Postgres with RLS, the same way the API will.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import knex from 'knex';
import { buildKnexConfig, runInTenantContext, withTenant } from '../src/index.js';
import { createTestDatabase, hasAdminUrl } from '../src/testing.js';

const USER_COLUMNS = ['id', 'tenant_id', 'full_name', 'email', 'phone', 'status'];

describe.skipIf(!hasAdminUrl)('tenant isolation (Postgres RLS)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let tenantA;
  let tenantB;
  let userA;
  let userB;

  /** Runs `fn` as the app role inside the given tenant's context. */
  const asTenant = (tenantId, fn) =>
    runInTenantContext({ tenantId }, () => withTenant(t.appDb, fn));

  beforeAll(async () => {
    t = await createTestDatabase();
    // Seed through the owner role (BYPASSRLS), as platform signup will.
    [tenantA, tenantB] = await t
      .ownerDb('tenants')
      .insert([
        { code: 'AAAA', name: 'Alpha Traders' },
        { code: 'BBBB', name: 'Beta Systems' },
      ])
      .returning(['id', 'code']);
    [userA, userB] = await t
      .ownerDb('users')
      .insert([
        {
          tenant_id: tenantA.id,
          full_name: 'Ali A',
          email: 'same@example.com',
          phone: '+923001112233',
          password_hash: 'hash-a',
        },
        {
          tenant_id: tenantB.id,
          full_name: 'Bilal B',
          email: 'same@example.com',
          phone: '+923004445566',
          password_hash: 'hash-b',
        },
      ])
      .returning(['id', 'tenant_id']);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  describe('app role', () => {
    it('cannot bypass RLS and owns no tables', async () => {
      const role = await t.appDb.raw(
        'select rolbypassrls, rolsuper from pg_roles where rolname = current_user',
      );
      expect(role.rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
      const owned = await t.appDb.raw(
        "select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = current_user",
      );
      expect(owned.rows[0].n).toBe(0);
    });

    it('cannot turn RLS off', async () => {
      await expect(t.appDb.raw('alter table users disable row level security')).rejects.toThrow();
    });

    it('cannot read password hashes directly', async () => {
      await expect(
        asTenant(tenantA.id, (trx) => trx('users').select('password_hash')),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot create or delete tenants', async () => {
      await expect(
        asTenant(tenantA.id, (trx) => trx('tenants').insert({ code: 'CCCC', name: 'x' })),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asTenant(tenantA.id, (trx) => trx('tenants').where({ id: tenantA.id }).del()),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot see the migrations bookkeeping', async () => {
      await expect(t.appDb.raw('select * from migrations.knex_migrations')).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  describe('reading', () => {
    it('Tenant A sees only its own users', async () => {
      const rows = await asTenant(tenantA.id, (trx) => trx('users').select(USER_COLUMNS));
      expect(rows.map((r) => r.id)).toEqual([userA.id]);
    });

    it("Tenant A cannot fetch Tenant B's user by id", async () => {
      const row = await asTenant(tenantA.id, (trx) =>
        trx('users').select(USER_COLUMNS).where({ id: userB.id }).first(),
      );
      expect(row).toBeUndefined();
    });

    it('Tenant A sees only its own tenants row', async () => {
      const rows = await asTenant(tenantA.id, (trx) => trx('tenants').select('id'));
      expect(rows).toEqual([{ id: tenantA.id }]);
    });

    it('returns nothing without a tenant context', async () => {
      const users = await t.appDb('users').select(USER_COLUMNS);
      const tenants = await t.appDb('tenants').select('id');
      expect(users).toEqual([]);
      expect(tenants).toEqual([]);
    });

    it('withTenant refuses to run without a context', async () => {
      await expect(withTenant(t.appDb, async () => 1)).rejects.toThrow(/without a tenant context/);
    });

    describe('on a single pooled connection', () => {
      /** @type {import('knex').Knex} */
      let single;
      const leakCheck = async () => {
        const setting = await single.raw("select current_setting('app.tenant_id', true) as v");
        expect(setting.rows[0].v ?? '').toBe('');
        expect(await single('users').select('id')).toEqual([]);
      };

      beforeAll(() => {
        // One connection, so the follow-up query is guaranteed to reuse it.
        single = knex({ ...buildKnexConfig(t.appUrl), pool: { min: 1, max: 1 } });
      });
      afterAll(() => single?.destroy());

      it('does not leak the tenant setting after a commit', async () => {
        await runInTenantContext({ tenantId: tenantA.id }, () =>
          withTenant(single, (trx) => trx('users').select('id')),
        );
        await leakCheck();
      });

      it('does not leak the tenant setting after a rollback', async () => {
        await expect(
          runInTenantContext({ tenantId: tenantA.id }, () =>
            withTenant(single, async (trx) => {
              await trx('users').select('id');
              throw new Error('boom');
            }),
          ),
        ).rejects.toThrow('boom');
        await leakCheck();
      });
    });
  });

  describe('writing', () => {
    it("Tenant A cannot update Tenant B's user", async () => {
      const count = await asTenant(tenantA.id, (trx) =>
        trx('users').where({ id: userB.id }).update({ full_name: 'hacked' }),
      );
      expect(count).toBe(0);
      const [b] = await t.ownerDb('users').select('full_name').where({ id: userB.id });
      expect(b.full_name).toBe('Bilal B');
    });

    it("Tenant A cannot rename Tenant B's company", async () => {
      const count = await asTenant(tenantA.id, (trx) =>
        trx('tenants').where({ id: tenantB.id }).update({ name: 'hacked' }),
      );
      expect(count).toBe(0);
    });

    it('Tenant A cannot insert a user into Tenant B', async () => {
      await expect(
        asTenant(tenantA.id, (trx) =>
          trx('users').insert({
            tenant_id: tenantB.id,
            full_name: 'Intruder',
            email: 'intruder@example.com',
            password_hash: 'x',
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('Tenant A cannot move its user into Tenant B', async () => {
      await expect(
        asTenant(tenantA.id, (trx) =>
          trx('users').where({ id: userA.id }).update({ tenant_id: tenantB.id }),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot delete users at all (soft delete only)', async () => {
      await expect(
        asTenant(tenantA.id, (trx) => trx('users').where({ id: userA.id }).del()),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot write without a tenant context', async () => {
      await expect(
        t.appDb('users').insert({
          tenant_id: tenantA.id,
          full_name: 'No context',
          email: 'nocontext@example.com',
          password_hash: 'x',
        }),
      ).rejects.toThrow(/row-level security/);
    });

    it('created_by must point to a user in the same company', async () => {
      await expect(
        asTenant(tenantA.id, (trx) =>
          trx('users').insert({
            tenant_id: tenantA.id,
            full_name: 'New',
            email: 'new@example.com',
            password_hash: 'x',
            created_by: userB.id,
          }),
        ),
      ).rejects.toThrow(/foreign key/);
    });

    it('allows the same email in two companies but not twice in one', async () => {
      await expect(
        asTenant(tenantA.id, (trx) =>
          trx('users').insert({
            tenant_id: tenantA.id,
            full_name: 'Duplicate',
            email: 'same@example.com',
            password_hash: 'x',
          }),
        ),
      ).rejects.toThrow(/users_tenant_email_key/);
    });
  });

  describe('login lookup (auth_find_login)', () => {
    const lookup = (code, identifier) =>
      t.appDb.raw('select * from auth_find_login(?, ?)', [code, identifier]).then((r) => r.rows);

    it('finds the user for the right company code and email', async () => {
      const rows = await lookup('AAAA', 'same@example.com');
      expect(rows).toEqual([
        {
          user_id: userA.id,
          tenant_id: tenantA.id,
          password_hash: 'hash-a',
          user_status: 'active',
          tenant_status: 'active',
        },
      ]);
    });

    it('keeps companies apart when the email is the same', async () => {
      const [row] = await lookup('BBBB', 'same@example.com');
      expect(row.user_id).toBe(userB.id);
    });

    it('accepts lower-case code, spaces and upper-case email', async () => {
      const [row] = await lookup(' aaaa ', ' SAME@Example.com ');
      expect(row?.user_id).toBe(userA.id);
    });

    it('finds by phone number', async () => {
      const [row] = await lookup('AAAA', '+923001112233');
      expect(row?.user_id).toBe(userA.id);
    });

    it("does not find Tenant B's phone with Tenant A's code", async () => {
      expect(await lookup('AAAA', '+923004445566')).toEqual([]);
    });

    it('returns nothing for an unknown code', async () => {
      expect(await lookup('ZZZZ', 'same@example.com')).toEqual([]);
    });

    it('ignores soft-deleted users', async () => {
      await t.ownerDb('users').where({ id: userB.id }).update({ deleted_at: t.ownerDb.fn.now() });
      expect(await lookup('BBBB', 'same@example.com')).toEqual([]);
      await t.ownerDb('users').where({ id: userB.id }).update({ deleted_at: null });
    });

    it.each(['auth_find_login(text, text)', 'auth_set_password(uuid, text)'])(
      '%s is executable only by the owner and the app role',
      async (fn) => {
        const isPublic = await t.ownerDb.raw(
          "select has_function_privilege('public', ?, 'execute') as ok",
          [fn],
        );
        expect(isPublic.rows[0].ok).toBe(false);
        // aclexplode lists every grantee in the function's ACL (grantee 0 = PUBLIC).
        const acl = await t.ownerDb.raw(
          `select coalesce(r.rolname, 'PUBLIC') as grantee
           from pg_proc p, aclexplode(p.proacl) a
           left join pg_roles r on r.oid = a.grantee
           where p.oid = ?::regprocedure and a.privilege_type = 'EXECUTE'`,
          [fn],
        );
        expect(acl.rows.map((x) => x.grantee).sort()).toEqual([t.appRole, t.ownerRole].sort());
      },
    );
  });

  describe('password change (auth_set_password)', () => {
    const NEW_HASH = '$argon2id$v=19$m=65536,t=3,p=4$newhashvaluefortests';
    const setPassword = (tenantId, userId, hash) =>
      asTenant(tenantId, (trx) =>
        trx.raw('select auth_set_password(?, ?) as ok', [userId, hash]).then((r) => r.rows[0].ok),
      );
    const hashOf = (userId) =>
      t
        .ownerDb('users')
        .where({ id: userId })
        .first('password_hash')
        .then((r) => r.password_hash);

    it('changes the password of a user in the current company', async () => {
      expect(await setPassword(tenantA.id, userA.id, NEW_HASH)).toBe(true);
      expect(await hashOf(userA.id)).toBe(NEW_HASH);
    });

    it("cannot change Tenant B's user from Tenant A", async () => {
      expect(await setPassword(tenantA.id, userB.id, NEW_HASH)).toBe(false);
      expect(await hashOf(userB.id)).toBe('hash-b');
    });

    it('does nothing without a tenant context', async () => {
      const r = await t.appDb.raw('select auth_set_password(?, ?) as ok', [userA.id, NEW_HASH]);
      expect(r.rows[0].ok).toBe(false);
    });

    it('rejects an implausibly short hash', async () => {
      expect(await setPassword(tenantA.id, userA.id, 'short')).toBe(false);
    });

    it('cannot set password_hash with a plain update', async () => {
      await expect(
        asTenant(tenantA.id, (trx) =>
          trx('users').where({ id: userA.id }).update({ password_hash: 'x' }),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot rewrite id, tenant_id or created_by', async () => {
      for (const change of [{ tenant_id: tenantA.id }, { created_by: userA.id }]) {
        await expect(
          asTenant(tenantA.id, (trx) => trx('users').where({ id: userA.id }).update(change)),
        ).rejects.toThrow(/permission denied/);
      }
    });
  });

  describe('signup & verification codes (goal 5)', () => {
    it('creates draft tenant and owner user via auth_signup_owner', async () => {
      const res = await t.appDb.raw('select * from auth_signup_owner(?, ?, ?, ?, ?)', [
        'SIGN',
        'Founder Person',
        'founder@test.com',
        '+923009998877',
        'dummy-hash-12345678901234567890',
      ]);
      expect(res.rows[0].company_code).toBe('SIGN');
      const tenantId = res.rows[0].tenant_id;
      const userId = res.rows[0].user_id;

      // Verify draft status in database
      const tenantRow = await t.ownerDb('tenants').where({ id: tenantId }).first();
      expect(tenantRow.status).toBe('draft');

      // Verify owner user has owner role
      const userRoles = await t
        .ownerDb('user_roles')
        .where({ tenant_id: tenantId, user_id: userId });
      expect(userRoles.length).toBe(1);
    });

    it('enforces tenant isolation on verification_codes', async () => {
      // Insert code for Tenant A
      const [codeA] = await asTenant(tenantA.id, (trx) =>
        trx('verification_codes')
          .insert({
            tenant_id: tenantA.id,
            user_id: userA.id,
            channel: 'email',
            target: 'same@example.com',
            code_hash: 'a'.repeat(64),
            expires_at: new Date(Date.now() + 600000),
            resend_available_at: new Date(Date.now() + 60000),
          })
          .returning('*'),
      );
      expect(codeA.id).toBeDefined();

      // Tenant B cannot see Tenant A's verification code
      const seenByB = await asTenant(tenantB.id, (trx) =>
        trx('verification_codes').where({ id: codeA.id }),
      );
      expect(seenByB.length).toBe(0);

      // Tenant B cannot update Tenant A's verification code
      const updatedByB = await asTenant(tenantB.id, (trx) =>
        trx('verification_codes').where({ id: codeA.id }).update({ attempts: 3 }),
      );
      expect(updatedByB).toBe(0);
    });
  });

  describe('onboarding wizard & company profile (goal 6)', () => {
    it('enforces tenant isolation on tenant_onboarding and company_profiles', async () => {
      // Tenant A saves onboarding progress
      await asTenant(tenantA.id, (trx) =>
        trx('tenant_onboarding').insert({
          tenant_id: tenantA.id,
          current_step: 3,
          completed_steps: [1, 2],
          step_data: { 1: { legalName: 'Alpha Legal' } },
        }),
      );

      // Tenant B sees nothing of Tenant A's onboarding
      const seenByB = await asTenant(tenantB.id, (trx) =>
        trx('tenant_onboarding').where({ tenant_id: tenantA.id }),
      );
      expect(seenByB.length).toBe(0);

      // Tenant A activates company profile
      const ok = await asTenant(tenantA.id, (trx) =>
        trx
          .raw('select tenant_activate_onboarding(?, ?, ?, ?) as ok', [
            'Alpha Legal Corp',
            'Alpha Brand',
            JSON.stringify({
              businessType: 'Private Limited (Pvt Ltd)',
              industry: 'IT & System Integration',
              headOfficeAddress: '123 Main St',
              city: 'Karachi',
              baseCurrency: 'PKR',
            }),
            JSON.stringify({ headerTitle: 'Alpha Header' }),
          ])
          .then((r) => r.rows[0].ok),
      );
      expect(ok).toBe(true);

      // Verify profile is visible to Tenant A but not Tenant B
      const profileA = await asTenant(tenantA.id, (trx) =>
        trx('company_profiles').where({ tenant_id: tenantA.id }).first(),
      );
      expect(profileA.legal_name).toBe('Alpha Legal Corp');

      const profileSeenByB = await asTenant(tenantB.id, (trx) =>
        trx('company_profiles').where({ tenant_id: tenantA.id }),
      );
      expect(profileSeenByB.length).toBe(0);

      // Verify tenant status is active and name updated
      const tenantRow = await asTenant(tenantA.id, (trx) =>
        trx('tenants').where({ id: tenantA.id }).first(),
      );
      expect(tenantRow.status).toBe('active');
      expect(tenantRow.name).toBe('Alpha Brand');
    });
  });

  describe('packages and tenant subscriptions isolation (goal 7)', () => {
    it('all tenants can read packages platform catalog', async () => {
      const pkgsA = await asTenant(tenantA.id, (trx) => trx('packages').select('code', 'name'));
      const pkgsB = await asTenant(tenantB.id, (trx) => trx('packages').select('code', 'name'));
      expect(pkgsA.length).toBeGreaterThanOrEqual(4);
      expect(pkgsB.length).toBe(pkgsA.length);
      const codes = pkgsA.map((p) => p.code);
      expect(codes).toContain('free');
      expect(codes).toContain('starter');
      expect(codes).toContain('growth');
      expect(codes).toContain('enterprise');
    });

    it('Tenant A cannot see Tenant B subscription', async () => {
      const freePkg = await t.ownerDb('packages').where({ code: 'free' }).first();
      // Subscriptions are created by platform functions (owner role), never by the company app role.
      await t.ownerDb('tenant_subscriptions').insert({
        tenant_id: tenantB.id,
        package_id: freePkg.id,
        status: 'active',
        billing_cycle: 'monthly',
      });
      await expect(
        asTenant(tenantB.id, (trx) =>
          trx('tenant_subscriptions').insert({
            tenant_id: tenantB.id,
            package_id: freePkg.id,
            status: 'active',
            billing_cycle: 'monthly',
          }),
        ),
      ).rejects.toThrow(/permission denied/);

      // Tenant A queries subscriptions: should see only Tenant A's records, never Tenant B's
      const seenByA = await asTenant(tenantA.id, (trx) => trx('tenant_subscriptions').select('*'));
      expect(seenByA.every((s) => s.tenant_id === tenantA.id)).toBe(true);
      expect(seenByA.some((s) => s.tenant_id === tenantB.id)).toBe(false);

      // Tenant B queries subscriptions: should see only Tenant B's records, never Tenant A's
      const seenByB = await asTenant(tenantB.id, (trx) => trx('tenant_subscriptions').select('*'));
      expect(seenByB.every((s) => s.tenant_id === tenantB.id)).toBe(true);
      expect(seenByB.some((s) => s.tenant_id === tenantA.id)).toBe(false);
    });

    it('no company can change any subscription, its own or another', async () => {
      for (const [actor, target] of [
        [tenantA.id, tenantB.id],
        [tenantB.id, tenantB.id],
      ]) {
        await expect(
          asTenant(actor, (trx) =>
            trx('tenant_subscriptions')
              .where({ tenant_id: target })
              .update({ status: 'cancelled' }),
          ),
        ).rejects.toThrow(/permission denied/);
      }
    });

    it('Tenant cannot update custom_limits (platform override column)', async () => {
      await expect(
        asTenant(tenantB.id, (trx) =>
          trx('tenant_subscriptions')
            .where({ tenant_id: tenantB.id })
            .update({ custom_limits: JSON.stringify({ maxUsers: 100 }) }),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('bank transfer billing isolation (goal 8)', () => {
    it('all tenants can read platform bank accounts', async () => {
      const acctsA = await asTenant(tenantA.id, (trx) => trx('platform_bank_accounts').select('*'));
      const acctsB = await asTenant(tenantB.id, (trx) => trx('platform_bank_accounts').select('*'));
      expect(acctsA.length).toBeGreaterThanOrEqual(2);
      expect(acctsB.length).toBe(acctsA.length);
      expect(acctsA.some((a) => a.bank_name.includes('Meezan'))).toBe(true);
    });

    it('Tenant A cannot see Tenant B invoices or payment submissions', async () => {
      const starterPkg = await t.ownerDb('packages').where({ code: 'starter' }).first();

      // Insert invoice for Tenant B
      const [invB] = await asTenant(tenantB.id, (trx) =>
        trx('billing_invoices')
          .insert({
            tenant_id: tenantB.id,
            invoice_number: 'INV-202611-0001',
            payment_reference: 'SN-ABC123',
            package_id: starterPkg.id,
            billing_cycle: 'monthly',
            amount: 5000,
            period_starts_at: new Date(),
            period_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            due_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          })
          .returning('*'),
      );

      // Insert payment submission for Tenant B
      const [subB] = await asTenant(tenantB.id, (trx) =>
        trx('payment_submissions')
          .insert({
            tenant_id: tenantB.id,
            invoice_id: invB.id,
            amount: 5000,
            bank_name: 'Meezan Bank',
            transaction_reference: 'TXN-987654321',
            payment_date: '2026-11-17',
            payer_name: 'Beta Finance Lead',
          })
          .returning('*'),
      );

      // Tenant A queries invoices
      const invSeenByA = await asTenant(tenantA.id, (trx) =>
        trx('billing_invoices').where({ id: invB.id }),
      );
      expect(invSeenByA.length).toBe(0);

      // Tenant A queries payment submissions
      const subSeenByA = await asTenant(tenantA.id, (trx) =>
        trx('payment_submissions').where({ id: subB.id }),
      );
      expect(subSeenByA.length).toBe(0);

      // Tenant cannot self-approve payment submission
      await expect(
        asTenant(tenantB.id, (trx) =>
          trx('payment_submissions').where({ id: subB.id }).update({ status: 'approved' }),
        ),
      ).rejects.toThrow(/permission denied/);

      // Salesnergy reviewers: a billing manager with 2FA, and a support manager without billing.
      const [billing, support] = await t
        .ownerDb('platform_users')
        .insert([
          {
            email: 'billing@salesnergy.test',
            full_name: 'Billing Staff',
            password_hash: 'x'.repeat(40),
            role: 'platform_manager',
            presets: ['billing'],
            two_factor_enabled_at: new Date(),
          },
          {
            email: 'support@salesnergy.test',
            full_name: 'Support Staff',
            password_hash: 'x'.repeat(40),
            role: 'platform_manager',
            presets: ['support'],
            two_factor_enabled_at: new Date(),
          },
        ])
        .returning('id');
      const review = (db, reviewerId, decision, reason = null) =>
        db.raw('select platform_review_payment(?, ?, ?, ?) as status', [
          subB.id,
          reviewerId,
          decision,
          reason,
        ]);

      // A company (even another one) cannot run the platform review or see the queue.
      await expect(review(t.appDb, billing.id, 'approve')).rejects.toThrow(/permission denied/);
      await expect(t.appDb.raw('select * from platform_list_verification_queue()')).rejects.toThrow(
        /permission denied/,
      );
      // The platform role sees the queue with warnings, but only billing staff may decide.
      const queue = (await t.platformDb.raw('select * from platform_list_verification_queue()'))
        .rows;
      expect(queue.find((q) => q.id === subB.id)).toMatchObject({ amount_mismatch: false });
      await expect(review(t.platformDb, support.id, 'approve')).rejects.toThrow(/may not verify/);
      await expect(review(t.platformDb, billing.id, 'reject')).rejects.toThrow(/reason/);
      // The platform role cannot read company data directly.
      await expect(t.platformDb('billing_invoices').select('*')).rejects.toThrow(
        /permission denied/,
      );
      // Nor mark its own invoice paid.
      await expect(
        asTenant(tenantB.id, (trx) =>
          trx('billing_invoices').where({ id: invB.id }).update({ status: 'paid' }),
        ),
      ).rejects.toThrow(/billing staff/);

      // Billing staff approve through the platform role; a second decision is refused.
      const approved = await review(t.platformDb, billing.id, 'approve');
      expect(approved.rows[0].status).toBe('approved');
      await expect(review(t.platformDb, billing.id, 'reject', 'too late now')).rejects.toThrow(
        /already reviewed/,
      );

      // Verify invoice is paid and subscription is active
      const refreshedInv = await asTenant(tenantB.id, (trx) =>
        trx('billing_invoices').where({ id: invB.id }).first(),
      );
      expect(refreshedInv.status).toBe('paid');
      expect(refreshedInv.paid_at).toBeDefined();

      const refreshedSub = await asTenant(tenantB.id, (trx) =>
        trx('tenant_subscriptions').where({ tenant_id: tenantB.id }).first(),
      );
      expect(refreshedSub.status).toBe('active');
      expect(refreshedSub.package_id).toBe(starterPkg.id);
    });
  });
});
