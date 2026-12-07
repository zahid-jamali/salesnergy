// Goal 19 accounting core over HTTP against real Postgres: seeded chart, account rules, manual journals,
// the database balance and period-lock triggers, idempotent posting, reversals, period lock/unlock,
// ledger running balance, trial balance, permissions, package feature, suspension, tenant isolation
// and audit.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';
import { postEntry } from './posting.js';

const PW = 'ledger-falcon-58-harbour';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!hasAdminUrl)('accounting core (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let codeA;
  let n = 0;
  const token = {};
  const company = {};
  const id = {};
  const acc = { a: {}, b: {} }; // account ids by code, per company

  const api = (who, method, p, body) =>
    request(app)[method](`/api/v1${p}`).set(bearer(token[who])).send(body);
  const code = (res) => res.body.error?.code;
  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body.data;
  };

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
    const fin = await request(app).post('/api/v1/onboarding/finish').set(bearer(token[key]));
    expect(fin.status).toBe(200);
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    id[key] = user.id;
  }

  /** Adds an active member of company A directly (test setup only). */
  async function member(key, email, templateKey) {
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
      })
      .returning('id');
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: r.id });
    id[key] = u.id;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ companyCode: codeA, identifier: email, password: PW });
    token[key] = login.body.accessToken;
  }

  const journal = (who, date, lines, memo = 'Test journal') =>
    api(who, 'post', '/journals', {
      date,
      memo,
      lines: lines.map(([accountId, debit, credit]) => ({
        accountId,
        ...(debit ? { debit } : {}),
        ...(credit ? { credit } : {}),
      })),
    });

  /** A fresh account in company `who` (so ledger numbers are not shared with other tests). */
  async function account(who, type = 'asset') {
    n += 1;
    return ok(
      await api(who, 'post', '/gl-accounts', { code: `T${n}`, name: `Test ${n}`, type }),
      201,
    );
  }

  const periodOf = (tenantId, date) =>
    t
      .ownerDb('fiscal_periods')
      .where({ tenant_id: tenantId })
      .andWhere('start_date', '<=', date)
      .andWhere('end_date', '>=', date)
      .first();

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'accounting-int-access-secret-123',
      JWT_REFRESH_SECRET: 'accounting-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-gl-a@example.com', '+923001114401', 'GL Alpha Pvt Ltd');
    await newCompany('b', 'owner-gl-b@example.com', '+923001114402', 'GL Beta Pvt Ltd');
    await newCompany('free', 'owner-gl-f@example.com', '+923001114403', 'GL Free Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    for (const key of ['a', 'b']) {
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company[key] })
        .update({ custom_limits: { maxUsers: 10 }, custom_features: { finance: true } });
      for (const a of await t.ownerDb('gl_accounts').where({ tenant_id: company[key] })) {
        acc[key][a.code] = a.id;
      }
    }
    await member('acct', 'acct-gl@example.com', 'accountant');
    await member('sales', 'sales-gl@example.com', 'sales_executive');
    await member('auditor', 'auditor-gl@example.com', 'auditor');
  }, 120000);

  afterAll(async () => {
    await t?.cleanup?.();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('chart of accounts', () => {
    it('seeds the default chart with one account per system key when setup finishes', async () => {
      const list = ok(await api('a', 'get', '/gl-accounts'));
      const system = list.filter((a) => a.isSystem);
      expect(system.map((a) => a.systemKey).sort()).toEqual(
        [
          'bank',
          'cash',
          'cogs',
          'inventory',
          'payable',
          'receivable',
          'retained_earnings',
          'rounding',
          'sales',
          'sales_returns',
          'sales_tax_payable',
          'withholding_receivable',
          'petty_cash',
          'cheques_in_hand',
          'input_sales_tax',
          'withholding_payable',
          'customer_advances',
          'exchange_gain_loss',
        ].sort(),
      );
      expect(list.find((a) => a.code === '1100')).toMatchObject({
        name: 'Accounts Receivable',
        type: 'asset',
        systemKey: 'receivable',
      });
      expect(list.find((a) => a.code === '6100')).toMatchObject({ isSystem: false });
      expect(Object.keys(acc.b)).toHaveLength(Object.keys(acc.a).length);
    });

    it('adds and changes accounts; duplicate codes and stale versions are refused', async () => {
      const fuel = ok(
        await api('a', 'post', '/gl-accounts', { code: '6600', name: 'Fuel', type: 'expense' }),
        201,
      );
      expect(fuel).toMatchObject({ code: '6600', isSystem: false, isActive: true, version: 1 });
      const dup = await api('a', 'post', '/gl-accounts', {
        code: '6600',
        name: 'Fuel again',
        type: 'expense',
      });
      expect(dup.status).toBe(409);
      expect(code(dup)).toBe('DUPLICATE_CODE');
      const sub = ok(
        await api('a', 'post', '/gl-accounts', {
          code: '6610',
          name: 'Generator fuel',
          type: 'expense',
          parentId: fuel.id,
        }),
        201,
      );
      expect(sub.parentCode).toBe('6600');
      const wrongParent = await api('a', 'post', '/gl-accounts', {
        code: '1999',
        name: 'Odd',
        type: 'asset',
        parentId: fuel.id,
      });
      expect(code(wrongParent)).toBe('PARENT_TYPE');
      const loop = await api('a', 'patch', `/gl-accounts/${fuel.id}`, {
        version: 1,
        parentId: sub.id,
      });
      expect(code(loop)).toBe('PARENT_LOOP');
      const renamed = ok(
        await api('a', 'patch', `/gl-accounts/${fuel.id}`, { version: 1, name: 'Fuel and oil' }),
      );
      expect(renamed).toMatchObject({ name: 'Fuel and oil', version: 2 });
      const stale = await api('a', 'patch', `/gl-accounts/${fuel.id}`, { version: 1, name: 'X' });
      expect(code(stale)).toBe('VERSION_CONFLICT');
      const audit = await t
        .ownerDb('audit_log')
        .where({ entity_id: fuel.id })
        .orderBy('created_at');
      expect(audit.map((a) => a.action)).toEqual(['gl_account.created', 'gl_account.updated']);
    });

    it('protects system accounts (service and database)', async () => {
      const ar = (await api('a', 'get', '/gl-accounts?search=1100')).body.data[0];
      for (const patch of [{ type: 'expense' }, { isActive: false }]) {
        const res = await api('a', 'patch', `/gl-accounts/${ar.id}`, {
          version: ar.version,
          ...patch,
        });
        expect(res.status).toBe(409);
        expect(code(res)).toBe('SYSTEM_ACCOUNT');
      }
      ok(
        await api('a', 'patch', `/gl-accounts/${ar.id}`, { version: ar.version, name: 'Debtors' }),
      );
      await expect(
        t.ownerDb('gl_accounts').where({ id: ar.id }).update({ type: 'liability' }),
      ).rejects.toThrow(/system accounts/);
    });
  });

  describe('journals', () => {
    it('posts a balanced manual journal with a number, and refuses an unbalanced one', async () => {
      const je = ok(
        await journal('a', '2026-09-10', [
          [acc.a['1010'], '1500.50'],
          [acc.a['3000'], null, '1500.50'],
        ]),
        201,
      );
      expect(je).toMatchObject({ source: 'manual', status: 'posted', total: '1500.50' });
      expect(je.number).toMatch(/^JV-\d{4}-\d{4}$/);
      expect(je.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
        ['1010', '1500.50', '0.00'],
        ['3000', '0.00', '1500.50'],
      ]);
      const bad = await journal('a', '2026-09-10', [
        [acc.a['1010'], '100'],
        [acc.a['3000'], null, '99.99'],
      ]);
      expect(bad.status).toBe(400);
      const got = ok(await api('acct', 'get', `/journals/${je.id}`));
      expect(got.lines).toHaveLength(2);
      const list = await api('acct', 'get', `/journals?search=${je.number}`);
      expect(list.body.data.map((j) => j.id)).toEqual([je.id]);
      const audit = await t.ownerDb('audit_log').where({ entity_id: je.id }).first();
      expect(audit).toMatchObject({ action: 'journal.posted', actor_user_id: id.a });
    });

    it('refuses inactive and unknown accounts', async () => {
      const x = await account('a', 'expense');
      ok(await api('a', 'patch', `/gl-accounts/${x.id}`, { version: 1, isActive: false }));
      const res = await journal('a', '2026-09-11', [
        [x.id, '10'],
        [acc.a['1000'], null, '10'],
      ]);
      expect(code(res)).toBe('ACCOUNT_INACTIVE');
      const unknown = await journal('a', '2026-09-11', [
        [randomUUID(), '10'],
        [acc.a['1000'], null, '10'],
      ]);
      expect(code(unknown)).toBe('ACCOUNT_NOT_FOUND');
    });

    it('the database refuses unbalanced entries and changes to posted lines', async () => {
      await api('a', 'get', '/fiscal-periods?year=2026');
      const period = await periodOf(company.a, '2026-09-15');
      const entry = (number) => ({
        tenant_id: company.a,
        number,
        entry_date: '2026-09-15',
        period_id: period.id,
        memo: 'Direct',
        source: 'manual',
        currency: 'PKR',
        total: '10.00',
      });
      const line = (entryId, position, accountId, debit, credit) => ({
        tenant_id: company.a,
        journal_entry_id: entryId,
        position,
        account_id: accountId,
        debit,
        credit,
        currency: 'PKR',
      });
      await expect(
        t.ownerDb.transaction(async (trx) => {
          const [e] = await trx('journal_entries').insert(entry('X-1')).returning('id');
          await trx('journal_lines').insert([
            line(e.id, 1, acc.a['1000'], '10.00', '0'),
            line(e.id, 2, acc.a['3000'], '0', '9.99'),
          ]);
        }),
      ).rejects.toThrow(/not balanced/);
      await expect(
        t.ownerDb.transaction(async (trx) => {
          await trx('journal_entries').insert(entry('X-2'));
        }),
      ).rejects.toThrow(/not balanced/);
      expect(await t.ownerDb('journal_entries').whereIn('number', ['X-1', 'X-2'])).toHaveLength(0);

      const je = ok(
        await journal('a', '2026-09-15', [
          [acc.a['1000'], '5'],
          [acc.a['3000'], null, '5'],
        ]),
        201,
      );
      await expect(
        t.ownerDb('journal_entries').where({ id: je.id }).update({ memo: 'Edited' }),
      ).rejects.toThrow(/cannot be changed/);
      // The app role has no delete or update grant on journal lines at all.
      await expect(
        runInTenantContext({ tenantId: company.a, userId: id.a }, () =>
          withTenant(t.appDb, (trx) =>
            trx('journal_lines').where({ journal_entry_id: je.id }).del(),
          ),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        runInTenantContext({ tenantId: company.a, userId: id.a }, () =>
          withTenant(t.appDb, (trx) =>
            trx('journal_lines').where({ journal_entry_id: je.id }).update({ debit: '6' }),
          ),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('postEntry is idempotent per source document', async () => {
      const sourceId = randomUUID();
      const input = {
        date: '2026-09-20',
        memo: 'Invoice posting',
        source: 'invoice',
        sourceId,
        lines: [
          { accountId: acc.a['1100'], debit: '1170.00' },
          { accountId: acc.a['4000'], credit: '1000.00' },
          { accountId: acc.a['2100'], credit: '170.00' },
        ],
      };
      const run = () =>
        runInTenantContext({ tenantId: company.a, userId: id.a }, () =>
          withTenant(t.appDb, (trx) =>
            postEntry(trx, { tenantId: company.a, userId: id.a }, input),
          ),
        );
      const first = await run();
      const again = await run();
      expect(first.created).toBe(true);
      expect(again).toEqual({ id: first.id, number: first.number, created: false });
      expect(
        await t.ownerDb('journal_entries').where({ source: 'invoice', source_id: sourceId }),
      ).toHaveLength(1);
    });

    it('reverses a journal once, with debits and credits swapped', async () => {
      const je = ok(
        await journal('acct', '2026-10-01', [
          [acc.a['6100'], '25000'],
          [acc.a['1010'], null, '25000'],
        ]),
        201,
      );
      const early = await api('acct', 'post', `/journals/${je.id}/reverse`, { date: '2026-09-30' });
      expect(code(early)).toBe('REVERSAL_DATE');
      const rev = ok(
        await api('acct', 'post', `/journals/${je.id}/reverse`, { date: '2026-10-02' }),
        201,
      );
      expect(rev).toMatchObject({ source: 'reversal', reversalOfId: je.id, total: '25000.00' });
      expect(rev.memo).toBe(`Reversal of ${je.number}`);
      expect(rev.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
        ['6100', '0.00', '25000.00'],
        ['1010', '25000.00', '0.00'],
      ]);
      const orig = ok(await api('acct', 'get', `/journals/${je.id}`));
      expect(orig).toMatchObject({ status: 'reversed', reversedById: rev.id });
      const twice = await api('acct', 'post', `/journals/${je.id}/reverse`, {});
      expect(code(twice)).toBe('ALREADY_REVERSED');
      const revRev = await api('acct', 'post', `/journals/${rev.id}/reverse`, {});
      expect(code(revRev)).toBe('CANNOT_REVERSE');
      const audit = await t
        .ownerDb('audit_log')
        .where({ entity_id: je.id, action: 'journal.reversed' })
        .first();
      expect(audit.new_values.reversalId).toBe(rev.id);
    });
  });

  describe('fiscal periods', () => {
    it('lists a year without writing, creates it on lock, and refuses postings into a locked period', async () => {
      const periods = ok(await api('acct', 'get', '/fiscal-periods?year=2024'));
      expect(periods).toHaveLength(12);
      expect(periods[0]).toMatchObject({
        id: null,
        periodNo: 1,
        startDate: '2024-07-01',
        status: 'open',
      });
      expect(periods[11]).toMatchObject({ startDate: '2025-06-01', endDate: '2025-06-30' });
      expect(periods[7]).toMatchObject({ startDate: '2025-02-01', endDate: '2025-02-28' });
      expect(
        await t.ownerDb('fiscal_periods').where({ tenant_id: company.a, fiscal_year: 2024 }),
      ).toHaveLength(0);

      const ref = { year: 2024, periodNo: 7 };
      expect((await api('acct', 'post', '/fiscal-periods/lock', ref)).status).toBe(403);
      const jan = ok(await api('a', 'post', '/fiscal-periods/lock', ref));
      expect(jan).toMatchObject({ startDate: '2025-01-01', status: 'locked', lockedBy: id.a });
      const listed = ok(await api('acct', 'get', '/fiscal-periods?year=2024'));
      expect(listed.every((p) => p.id)).toBe(true);
      const locked = listed.find((p) => p.id === jan.id);
      expect(locked).toMatchObject({ status: 'locked', lockedBy: id.a });
      expect(code(await api('a', 'post', `/fiscal-periods/${jan.id}/lock`))).toBe('INVALID_STATUS');

      const res = await journal('acct', '2025-01-15', [
        [acc.a['1000'], '10'],
        [acc.a['3000'], null, '10'],
      ]);
      expect(res.status).toBe(409);
      expect(code(res)).toBe('PERIOD_LOCKED');
      // The database refuses it too.
      await expect(
        t.ownerDb('journal_entries').insert({
          tenant_id: company.a,
          number: 'X-LOCK',
          entry_date: '2025-01-15',
          period_id: jan.id,
          memo: 'Direct',
          source: 'manual',
          currency: 'PKR',
          total: '10.00',
        }),
      ).rejects.toThrow(/locked/);

      expect((await api('acct', 'post', `/fiscal-periods/${jan.id}/unlock`)).status).toBe(403);
      ok(await api('a', 'post', `/fiscal-periods/${jan.id}/unlock`));
      ok(
        await journal('acct', '2025-01-15', [
          [acc.a['1000'], '10'],
          [acc.a['3000'], null, '10'],
        ]),
        201,
      );
      const audit = await t.ownerDb('audit_log').where({ entity_id: jan.id }).orderBy('created_at');
      expect(audit.map((a) => a.action)).toEqual([
        'fiscal_period.locked',
        'fiscal_period.unlocked',
      ]);
    });
  });

  describe('system accounts, reversals and dates', () => {
    it('manual journals cannot use accounts that documents post to', async () => {
      for (const c of ['1100', '2000', '2100', '4000', '4100', '1150', '1200']) {
        const res = await journal('acct', '2026-10-05', [
          [acc.a[c], '10'],
          [acc.a['1000'], null, '10'],
        ]);
        expect(res.status).toBe(409);
        expect(code(res)).toBe('SYSTEM_ACCOUNT_MANUAL');
      }
      // Cash, bank, COGS, retained earnings and rounding stay allowed.
      ok(
        await journal('acct', '2026-10-05', [
          [acc.a['5000'], '10'],
          [acc.a['1010'], null, '10'],
        ]),
        201,
      );
    });

    it('a reversal works on an account deactivated since', async () => {
      const x = await account('a', 'expense');
      const je = ok(
        await journal('acct', '2026-10-06', [
          [x.id, '40'],
          [acc.a['1010'], null, '40'],
        ]),
        201,
      );
      ok(await api('a', 'patch', `/gl-accounts/${x.id}`, { version: x.version, isActive: false }));
      const rev = ok(await api('acct', 'post', `/journals/${je.id}/reverse`, {}), 201);
      expect(rev.total).toBe('40.00');
    });

    it('a manual journal never takes cash below zero, now or on a backdated day', async () => {
      const x = await account('a', 'expense');
      const bal = await t.ownerDb.raw(
        `select coalesce(sum(debit - credit), 0)::text as b from journal_lines where account_id = ?`,
        [acc.a['1000']],
      );
      const over = (Number(bal.rows[0].b) + 1).toFixed(2);
      const res = await journal('acct', '2026-10-07', [
        [x.id, over],
        [acc.a['1000'], null, over],
      ]);
      expect([res.status, code(res)]).toEqual([409, 'NOT_ENOUGH_MONEY']);
      // Cash put in today cannot pay for something on a day before it.
      ok(
        await journal('acct', '2026-10-09', [
          [acc.a['1000'], '500'],
          [acc.a['1010'], null, '500'],
        ]),
        201,
      );
      const early = await journal('acct', '2026-10-08', [
        [x.id, over],
        [acc.a['1000'], null, over],
      ]);
      expect([early.status, code(early)]).toEqual([409, 'NOT_ENOUGH_MONEY']);
      ok(
        await journal('acct', '2026-10-09', [
          [x.id, over],
          [acc.a['1000'], null, over],
        ]),
        201,
      );
    });

    it('refuses dates outside 2000-2100 with a clear 400', async () => {
      const early = await journal('acct', '1999-12-31', [
        [acc.a['5000'], '10'],
        [acc.a['1010'], null, '10'],
      ]);
      expect(early.status).toBe(400);
      // 2000-03-01 is in the financial year that starts in July 1999.
      const edge = await journal('acct', '2000-03-01', [
        [acc.a['5000'], '10'],
        [acc.a['1010'], null, '10'],
      ]);
      expect(edge.status).toBe(400);
      expect(code(edge)).toBe('DATE_OUT_OF_RANGE');
    });
  });

  describe('ledger and trial balance', () => {
    it('gives an exact running balance with an opening balance', async () => {
      const x = await account('a', 'asset');
      ok(
        await journal('a', '2026-08-01', [
          [x.id, '100.10'],
          [acc.a['3000'], null, '100.10'],
        ]),
        201,
      );
      ok(
        await journal('a', '2026-08-05', [
          [x.id, '0.20'],
          [acc.a['3000'], null, '0.20'],
        ]),
        201,
      );
      ok(
        await journal('a', '2026-08-10', [
          [acc.a['6300'], '50.05'],
          [x.id, null, '50.05'],
        ]),
        201,
      );
      const all = ok(await api('acct', 'get', `/ledger?accountId=${x.id}`));
      expect(all.lines.map((l) => l.balance)).toEqual(['100.10', '100.30', '50.25']);
      const part = await api(
        'acct',
        'get',
        `/ledger?accountId=${x.id}&from=2026-08-02&to=2026-08-31`,
      );
      const data = ok(part);
      expect(data).toMatchObject({
        openingBalance: '100.10',
        totalDebit: '0.20',
        totalCredit: '50.05',
        closingBalance: '50.25',
      });
      expect(data.lines.map((l) => [l.debit, l.credit, l.balance])).toEqual([
        ['0.20', '0.00', '100.30'],
        ['0.00', '50.05', '50.25'],
      ]);
      expect(part.body.page.total).toBe(2);
      const page2 = ok(await api('acct', 'get', `/ledger?accountId=${x.id}&pageSize=2&page=2`));
      expect(page2.lines.map((l) => l.balance)).toEqual(['50.25']);

      const tb = ok(await api('auditor', 'get', '/trial-balance?asOf=2026-08-05'));
      expect(tb.balanced).toBe(true);
      expect(tb.totalDebit).toBe(tb.totalCredit);
      expect(tb.accounts.find((r) => r.accountId === x.id)).toMatchObject({
        debit: '100.30',
        credit: '0.00',
      });
      const tbLater = ok(await api('auditor', 'get', '/trial-balance?asOf=2026-12-31'));
      expect(tbLater.balanced).toBe(true);
      expect(tbLater.accounts.find((r) => r.accountId === x.id).debit).toBe('50.25');
    });

    it('trial balance of a company with only its own postings is exact', async () => {
      ok(
        await journal('b', '2026-08-01', [
          [acc.b['1010'], '0.10'],
          [acc.b['3000'], null, '0.10'],
        ]),
        201,
      );
      ok(
        await journal('b', '2026-08-02', [
          [acc.b['6500'], '0.20'],
          [acc.b['1010'], null, '0.20'],
        ]),
        201,
      );
      const tb = ok(await api('b', 'get', '/trial-balance?asOf=2026-08-31'));
      expect(tb.accounts.map((r) => [r.code, r.debit, r.credit])).toEqual([
        ['1010', '0.00', '0.10'],
        ['3000', '0.00', '0.10'],
        ['6500', '0.20', '0.00'],
      ]);
      expect(tb).toMatchObject({ totalDebit: '0.20', totalCredit: '0.20', balanced: true });
    });
  });

  describe('access', () => {
    it('checks finance permissions on the server', async () => {
      for (const p of ['/gl-accounts', '/journals', '/fiscal-periods', '/trial-balance']) {
        expect((await api('sales', 'get', p)).status).toBe(403);
      }
      const res = await journal('sales', '2026-09-01', [
        [acc.a['1000'], '1'],
        [acc.a['3000'], null, '1'],
      ]);
      expect(res.status).toBe(403);
      const add = await api('acct', 'post', '/gl-accounts', {
        code: '7000',
        name: 'Nope',
        type: 'expense',
      });
      expect(add.status).toBe(403);
      expect((await api('auditor', 'get', '/journals')).status).toBe(200);
      const auditorPost = await journal('auditor', '2026-09-01', [
        [acc.a['1000'], '1'],
        [acc.a['3000'], null, '1'],
      ]);
      expect(auditorPost.status).toBe(403);
    });

    it('needs the finance package feature', async () => {
      const res = await api('free', 'get', '/gl-accounts');
      expect(res.status).toBe(403);
      expect(code(res)).toBe('FEATURE_NOT_IN_PACKAGE');
    });

    it('a suspended company can read but not write', async () => {
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        expect((await api('acct', 'get', '/journals')).status).toBe(200);
        expect((await api('acct', 'get', '/gl-accounts')).status).toBe(200);
        const res = await journal('acct', '2026-09-01', [
          [acc.a['1000'], '1'],
          [acc.a['3000'], null, '1'],
        ]);
        expect(res.status).toBe(403);
        expect(code(res)).toBe('SUBSCRIPTION_SUSPENDED');
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });

    it('reuses a manual journal on concurrent retries and rejects changed input', async () => {
      const key = randomUUID();
      const body = {
        date: '2026-09-05',
        memo: 'Retried journal',
        lines: [
          { accountId: acc.a['1000'], debit: '3.01' },
          { accountId: acc.a['3000'], credit: '3.01' },
        ],
      };
      const post = (input) =>
        request(app)
          .post('/api/v1/journals')
          .set(bearer(token.a))
          .set('Idempotency-Key', key)
          .send(input);
      const [one, two] = (await Promise.all([post(body), post(body)])).map((res) => ok(res, 201));
      expect(one.id).toBe(two.id);
      expect((await post({ ...body, memo: 'Changed journal' })).status).toBe(409);
      await request(app)
        .post('/api/v1/journals')
        .set(bearer(token.b))
        .set('Idempotency-Key', key)
        .send(body)
        .expect(400);
    });

    it('keeps cents when ledger totals exceed the limit of an individual posting', async () => {
      const amount = '6000000000000000.01';
      for (const date of ['2090-01-03', '2090-01-04']) {
        ok(
          await journal('b', date, [
            [acc.b['1000'], amount],
            [acc.b['3000'], null, amount],
          ]),
          201,
        );
      }
      const ledger = ok(
        await api('b', 'get', `/ledger?accountId=${acc.b['1000']}&from=2090-01-03&to=2090-01-04`),
      );
      expect(ledger.totalDebit).toBe('12000000000000000.02');
      const following = ok(
        await api('b', 'get', `/ledger?accountId=${acc.b['1000']}&from=2090-01-05`),
      );
      expect(following.openingBalance).toBe(ledger.closingBalance);
    });

    it('keeps companies apart', async () => {
      const je = ok(
        await journal('a', '2026-09-05', [
          [acc.a['1000'], '7'],
          [acc.a['3000'], null, '7'],
        ]),
        201,
      );
      expect((await api('b', 'get', `/journals/${je.id}`)).status).toBe(404);
      expect((await api('b', 'post', `/journals/${je.id}/reverse`, {})).status).toBe(404);
      expect((await api('b', 'get', `/ledger?accountId=${acc.a['1000']}`)).status).toBe(404);
      const cross = await journal('b', '2026-09-05', [
        [acc.a['1000'], '7'],
        [acc.b['3000'], null, '7'],
      ]);
      expect(code(cross)).toBe('ACCOUNT_NOT_FOUND');
      const patch = await api('b', 'patch', `/gl-accounts/${acc.a['6200']}`, {
        version: 1,
        name: 'Hijack',
      });
      expect(patch.status).toBe(404);
      const aPeriod = await periodOf(company.a, '2026-09-05');
      expect((await api('b', 'post', `/fiscal-periods/${aPeriod.id}/lock`)).status).toBe(404);
      const bJournals = ok(await api('b', 'get', '/journals?pageSize=100'));
      expect(bJournals.some((j) => j.id === je.id)).toBe(false);
      const bAccounts = ok(await api('b', 'get', '/gl-accounts'));
      expect(bAccounts.some((a) => a.id === acc.a['1000'])).toBe(false);
    });
  });
});
