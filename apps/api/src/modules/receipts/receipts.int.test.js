// Goal 20 part 1 over HTTP against real Postgres: receipts (full, partial, withholding, advance,
// exchange gain/loss), over-allocation (incl. concurrent), cheques (PDC, clear, bounce), void, money
// accounts and transfers (no negative cash), locked period, balanced journals, permissions, package
// feature, suspension, tenant isolation and audit.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'receipt-harbour-58-amber';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const IN_TEN_DAYS = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 10 * 86400000)
  .toISOString()
  .slice(0, 10);

describe.skipIf(!hasAdminUrl)('receipts, cheques and money accounts (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let codeA;
  let n = 0;
  const token = {};
  const company = {};
  const id = {};
  const cust = {};
  const money = {};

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

  /** A posted invoice of `who` for `customer`, made through the API from a quotation and order. */
  async function postedInvoice(
    who,
    customer,
    { quantity = '1', unitPrice = '100.00', taxRate = '18', currency = 'PKR', baseRate } = {},
  ) {
    n += 1;
    const deal = ok(
      await api(who, 'post', '/deals', { title: `Deal ${n}`, customerId: customer.id }),
      201,
    );
    const q = ok(await api(who, 'post', '/quotations', { dealId: deal.id, currency }), 201);
    ok(
      await api(who, 'put', `/quotations/${q.id}/versions/${q.latestVersion}`, {
        lockVersion: q.current.lockVersion,
        currency,
        exchangeRates: {},
        validUntil: q.current.validUntil,
        sections: [
          {
            title: 'Goods',
            mode: 'included',
            lines: [{ description: 'Item', quantity, unitPrice, taxRate, currency }],
          },
        ],
      }),
    );
    for (const action of ['submit', 'send']) {
      ok(await api(who, 'post', `/quotations/${q.id}/${action}`, {}));
    }
    ok(await api(who, 'post', `/quotations/${q.id}/accept`, { selectedSectionIds: [] }));
    const draftSo = ok(await api(who, 'post', '/sales-orders', { quotationId: q.id }), 201);
    const so = ok(
      await api(who, 'post', `/sales-orders/${draftSo.id}/confirm`, {
        version: draftSo.version,
        ...(baseRate ? { baseRate } : {}),
      }),
    );
    const inv = ok(await api(who, 'post', '/invoices', { salesOrderId: so.id }), 201);
    return ok(
      await api(who, 'post', `/invoices/${inv.id}/post`, {
        version: inv.version,
        ...(baseRate ? { baseRate } : {}),
      }),
    );
  }

  const receipt = (who, body) =>
    api(who, 'post', '/receipts', {
      customerId: cust.a.id,
      receiptDate: TODAY,
      moneyAccountId: money.cash,
      method: 'cash',
      ...body,
    });
  const postReceipt = (who, rc) =>
    api(who, 'post', `/receipts/${rc.id}/post`, { version: rc.version });
  const invoiceOf = async (invId) => ok(await api('acct', 'get', `/invoices/${invId}`));

  /** Journal lines of an entry as { systemKey or code: [debit, credit] }. */
  async function journalOf(entryId) {
    const rows = await t
      .ownerDb('journal_lines as l')
      .join('gl_accounts as a', 'a.id', 'l.account_id')
      .where('l.journal_entry_id', entryId)
      .select(
        'a.system_key',
        'a.code',
        t.ownerDb.raw('l.debit::text as d'),
        t.ownerDb.raw('l.credit::text as c'),
      );
    return Object.fromEntries(rows.map((r) => [r.system_key ?? r.code, [r.d, r.c]]));
  }

  const balances = async (who = 'acct') =>
    Object.fromEntries(
      ok(await api(who, 'get', '/money-accounts')).map((a) => [a.systemKey ?? a.code, a.balance]),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'receipts-int-access-secret-123',
      JWT_REFRESH_SECRET: 'receipts-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-rct-a@example.com', '+923001116601', 'Rct Alpha Pvt Ltd');
    await newCompany('b', 'owner-rct-b@example.com', '+923001116602', 'Rct Beta Pvt Ltd');
    await newCompany('free', 'owner-rct-f@example.com', '+923001116603', 'Rct Free Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    for (const key of ['a', 'b']) {
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company[key] })
        .update({
          custom_limits: { maxUsers: 10 },
          custom_features: { operations: true, finance: true },
        });
    }
    await member('acct', 'acct-rct@example.com', 'accountant');
    await member('sales', 'sales-rct@example.com', 'sales_executive');
    for (const who of ['a', 'b']) {
      cust[who] = ok(
        await api(who, 'post', '/customers', {
          name: `Receipt Customer ${who}`,
          allowDuplicate: true,
        }),
        201,
      );
    }
    cust.a2 = ok(
      await api('a', 'post', '/customers', { name: 'Second Customer', allowDuplicate: true }),
      201,
    );
    for (const a of ok(await api('acct', 'get', '/money-accounts'))) money[a.systemKey] = a.id;
  }, 120000);

  afterAll(async () => {
    await t?.cleanup?.();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('money accounts', () => {
    it('seeds Cash, Bank and Petty Cash as money accounts and the new system accounts', async () => {
      const list = ok(await api('acct', 'get', '/money-accounts'));
      expect(list.map((a) => [a.code, a.kind])).toEqual([
        ['1000', 'cash'],
        ['1010', 'bank'],
        ['1020', 'petty_cash'],
      ]);
      const keys = (await t.ownerDb('gl_accounts').where({ tenant_id: company.a })).map(
        (a) => a.system_key,
      );
      for (const k of [
        'cheques_in_hand',
        'customer_advances',
        'input_sales_tax',
        'withholding_payable',
        'exchange_gain_loss',
        'petty_cash',
      ]) {
        expect(keys).toContain(k);
      }
    });

    it('flags asset accounts only; system money accounts stay flagged', async () => {
      const bank2 = ok(
        await api('a', 'post', '/gl-accounts', {
          code: '1011',
          name: 'Meezan Bank',
          type: 'asset',
        }),
        201,
      );
      const flagged = ok(
        await api('a', 'patch', `/gl-accounts/${bank2.id}`, {
          version: bank2.version,
          isMoneyAccount: true,
          moneyKind: 'bank',
        }),
      );
      expect(flagged).toMatchObject({ isMoneyAccount: true, moneyKind: 'bank' });
      expect(ok(await api('acct', 'get', '/money-accounts')).map((a) => a.code)).toContain('1011');
      const rent = (await api('a', 'get', '/gl-accounts?search=6100')).body.data[0];
      const bad = await api('a', 'patch', `/gl-accounts/${rent.id}`, {
        version: rent.version,
        isMoneyAccount: true,
        moneyKind: 'cash',
      });
      expect(code(bad)).toBe('MONEY_ACCOUNT_TYPE');
      const cash = (await api('a', 'get', '/gl-accounts?search=1000')).body.data[0];
      const unflag = await api('a', 'patch', `/gl-accounts/${cash.id}`, {
        version: cash.version,
        isMoneyAccount: false,
      });
      expect(code(unflag)).toBe('SYSTEM_ACCOUNT');
      await expect(
        t.ownerDb('gl_accounts').where({ id: cash.id }).update({ money_kind: 'bank' }),
      ).rejects.toThrow(/system accounts/);
    });

    it('moves money between accounts and never takes cash below zero', async () => {
      const before = await balances();
      const empty = await api('acct', 'post', '/money-transfers', {
        fromAccountId: money.petty_cash,
        toAccountId: money.cash,
        amount: new Intl.NumberFormat('en-US', { useGrouping: false }).format(
          Number(before.petty_cash) + 1,
        ),
        date: TODAY,
      });
      expect(empty.status).toBe(409);
      expect(code(empty)).toBe('NOT_ENOUGH_MONEY');

      const key = '11111111-1111-4111-8111-111111111111';
      const body = {
        fromAccountId: money.bank,
        toAccountId: money.petty_cash,
        amount: '500.00',
        date: TODAY,
        memo: 'Petty cash top-up',
        requestKey: key,
      };
      const tr = ok(await api('acct', 'post', '/money-transfers', body), 201);
      expect(tr).toMatchObject({
        amount: '500.00',
        fromAccountCode: '1010',
        toAccountCode: '1020',
      });
      expect(await journalOf(tr.journalEntryId)).toEqual({
        petty_cash: ['500.00', '0.00'],
        bank: ['0.00', '500.00'],
      });
      const again = ok(await api('acct', 'post', '/money-transfers', body), 200);
      expect(again.id).toBe(tr.id);
      const changed = await api('acct', 'post', '/money-transfers', { ...body, amount: '400.00' });
      expect(changed.status).toBe(409);
      expect(code(changed)).toBe('IDEMPOTENCY_CONFLICT');
      expect(await t.ownerDb('money_transfers').where({ request_key: key })).toHaveLength(1);

      // Two withdrawals of 300 from 500 at once: one waits for the other and is refused.
      const results = await Promise.all(
        [1, 2].map(() =>
          api('acct', 'post', '/money-transfers', {
            fromAccountId: money.petty_cash,
            toAccountId: money.cash,
            amount: '300',
            date: TODAY,
          }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const after = await balances();
      expect(Number(after.petty_cash) - Number(before.petty_cash)).toBe(200);
      expect(ok(await api('acct', 'get', '/money-transfers')).length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('receipts', () => {
    it('settles an invoice partly, then fully with withholding tax and an advance', async () => {
      const inv = await postedInvoice('a', cust.a);
      expect(inv.grandTotal ?? inv.totals.grandTotal).toBe('118.00');
      const r1 = ok(
        await receipt('acct', { amount: '50', allocations: [{ invoiceId: inv.id, amount: '50' }] }),
        201,
      );
      expect(r1).toMatchObject({
        status: 'draft',
        currency: 'PKR',
        amount: '50.00',
        allocatedTotal: '50.00',
        unallocatedAmount: '0.00',
        cheque: null,
      });
      expect(r1.number).toMatch(/^RCT-\d{4}-\d+$/);
      expect((await invoiceOf(inv.id)).status).toBe('posted');
      const p1 = ok(await postReceipt('acct', r1));
      expect(p1).toMatchObject({ status: 'posted', version: 2 });
      expect(await journalOf(p1.journalEntryId)).toEqual({
        cash: ['50.00', '0.00'],
        receivable: ['0.00', '50.00'],
      });
      expect(await invoiceOf(inv.id)).toMatchObject({
        status: 'partially_paid',
        paidTotal: '50.00',
        openAmount: '68.00',
      });
      const open = ok(await api('acct', 'get', `/customers/${cust.a.id}/open-invoices`));
      expect(open.find((i) => i.id === inv.id)).toMatchObject({
        openAmount: '68.00',
        baseOpenAmount: '68.00',
      });

      const r2 = ok(
        await receipt('acct', {
          moneyAccountId: money.bank,
          method: 'bank_transfer',
          amount: '100',
          reference: 'IBFT 991',
          allocations: [{ invoiceId: inv.id, amount: '68', withholdingAmount: '5.00' }],
        }),
        201,
      );
      expect(r2).toMatchObject({
        allocatedTotal: '63.00',
        withholdingTotal: '5.00',
        unallocatedAmount: '37.00',
      });
      const p2 = ok(await postReceipt('acct', r2));
      expect(await journalOf(p2.journalEntryId)).toEqual({
        bank: ['100.00', '0.00'],
        withholding_receivable: ['5.00', '0.00'],
        receivable: ['0.00', '68.00'],
        customer_advances: ['0.00', '37.00'],
      });
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'paid', openAmount: '0.00' });
      expect(
        ok(await api('acct', 'get', `/customers/${cust.a.id}/open-invoices`)).find(
          (i) => i.id === inv.id,
        ),
      ).toBeUndefined();

      // Void (reason required) reverses the journal and reopens the invoice.
      expect(
        (await api('acct', 'post', `/receipts/${p2.id}/void`, { version: p2.version })).status,
      ).toBe(400);
      const v = ok(
        await api('acct', 'post', `/receipts/${p2.id}/void`, {
          version: p2.version,
          reason: 'Entered twice',
        }),
      );
      expect(v).toMatchObject({ status: 'void', voidReason: 'Entered twice' });
      const je = await t.ownerDb('journal_entries').where({ id: p2.journalEntryId }).first();
      expect(je.status).toBe('reversed');
      expect(await journalOf(je.reversed_by_id)).toEqual({
        bank: ['0.00', '100.00'],
        withholding_receivable: ['0.00', '5.00'],
        receivable: ['68.00', '0.00'],
        customer_advances: ['37.00', '0.00'],
      });
      expect(await invoiceOf(inv.id)).toMatchObject({
        status: 'partially_paid',
        openAmount: '68.00',
      });
      const again = await api('acct', 'post', `/receipts/${p2.id}/void`, {
        version: v.version,
        reason: 'Again',
      });
      expect(code(again)).toBe('INVALID_STATUS');
      await expect(
        t.ownerDb('receipts').where({ id: p1.id }).update({ amount: '1' }),
      ).rejects.toThrow(/cannot be changed/);
    });

    it('puts a receipt without invoices to customer advances', async () => {
      const r = ok(await receipt('acct', { amount: '250.75' }), 201);
      const p = ok(await postReceipt('acct', r));
      expect(p.unallocatedAmount).toBe('250.75');
      expect(await journalOf(p.journalEntryId)).toEqual({
        cash: ['250.75', '0.00'],
        customer_advances: ['0.00', '250.75'],
      });
    });

    it('books the exchange gain and loss of a foreign-currency invoice exactly', async () => {
      const inv = await postedInvoice('a', cust.a, {
        taxRate: '0',
        currency: 'USD',
        baseRate: '280',
      });
      expect(inv.baseTotals.grandTotal).toBe('28000.00');
      const noRate = await receipt('acct', {
        moneyAccountId: money.bank,
        method: 'bank_transfer',
        amount: '11400',
        allocations: [{ invoiceId: inv.id, amount: '40' }],
      });
      expect(code(noRate)).toBe('RATE_REQUIRED');
      const r1 = ok(
        await receipt('acct', {
          moneyAccountId: money.bank,
          method: 'bank_transfer',
          amount: '11400',
          allocations: [{ invoiceId: inv.id, amount: '40', rate: '285' }],
        }),
        201,
      );
      const p1 = ok(await postReceipt('acct', r1));
      expect(p1.allocations[0]).toMatchObject({
        amount: '40.00',
        baseAmount: '11400.00',
        baseCarryingAmount: '11200.00',
        exchangeDifference: '200.00',
      });
      expect(await journalOf(p1.journalEntryId)).toEqual({
        bank: ['11400.00', '0.00'],
        receivable: ['0.00', '11200.00'],
        exchange_gain_loss: ['0.00', '200.00'],
      });
      // The rest at 275.333333: base 16520.00 against the 16800.00 left, a loss of 280.00.
      const r2 = ok(
        await receipt('acct', {
          moneyAccountId: money.bank,
          method: 'bank_transfer',
          amount: '16520',
          allocations: [{ invoiceId: inv.id, amount: '60', rate: '275.333333' }],
        }),
        201,
      );
      const p2 = ok(await postReceipt('acct', r2));
      expect(await journalOf(p2.journalEntryId)).toEqual({
        bank: ['16520.00', '0.00'],
        exchange_gain_loss: ['280.00', '0.00'],
        receivable: ['0.00', '16800.00'],
      });
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'paid', openAmount: '0.00' });
    });

    it('refuses over-allocation, other customers, and allocations above the amount', async () => {
      const inv = await postedInvoice('a', cust.a);
      const over = await receipt('acct', {
        amount: '200',
        allocations: [{ invoiceId: inv.id, amount: '118.01' }],
      });
      expect(over.status).toBe(409);
      expect(code(over)).toBe('OVER_ALLOCATED');
      const other = await receipt('acct', {
        customerId: cust.a2.id,
        amount: '10',
        allocations: [{ invoiceId: inv.id, amount: '10' }],
      });
      expect(code(other)).toBe('OTHER_CUSTOMER');
      const short = await receipt('acct', {
        amount: '100',
        allocations: [{ invoiceId: inv.id, amount: '118' }],
      });
      expect(code(short)).toBe('OVER_RECEIPT');
      const wrongAccount = await receipt('acct', { moneyAccountId: money.bank, amount: '1' });
      expect(code(wrongAccount)).toBe('MONEY_ACCOUNT_KIND');
    });

    it('two receipts for the whole invoice posted at once: one wins, one is refused', async () => {
      const inv = await postedInvoice('a', cust.a);
      const drafts = [];
      for (let i = 0; i < 2; i += 1) {
        drafts.push(
          ok(
            await receipt('acct', {
              amount: '118',
              allocations: [{ invoiceId: inv.id, amount: '118' }],
            }),
            201,
          ),
        );
      }
      const results = await Promise.all(drafts.map((d) => postReceipt('acct', d)));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(code(results.find((r) => r.status === 409))).toBe('OVER_ALLOCATED');
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'paid', paidTotal: '118.00' });
    });

    it('refuses posting into a locked period', async () => {
      const r = ok(await receipt('acct', { amount: '10', receiptDate: '2026-01-15' }), 201);
      const jan = ok(await api('a', 'post', '/fiscal-periods/lock', { year: 2025, periodNo: 7 }));
      try {
        const res = await postReceipt('acct', r);
        expect(res.status).toBe(409);
        expect(code(res)).toBe('PERIOD_LOCKED');
        expect((await t.ownerDb('receipts').where({ id: r.id }).first()).status).toBe('draft');
      } finally {
        ok(await api('a', 'post', `/fiscal-periods/${jan.id}/unlock`, {}));
      }
    });

    it('a void that would take cash below zero is refused', async () => {
      const r = ok(await receipt('acct', { moneyAccountId: money.petty_cash, amount: '40' }), 201);
      const p = ok(await postReceipt('acct', r));
      const all = (await balances()).petty_cash;
      ok(
        await api('acct', 'post', '/money-transfers', {
          fromAccountId: money.petty_cash,
          toAccountId: money.bank,
          amount: all,
          date: TODAY,
        }),
        201,
      );
      const res = await api('acct', 'post', `/receipts/${p.id}/void`, {
        version: p.version,
        reason: 'Wrong amount',
      });
      expect(res.status).toBe(409);
      expect(code(res)).toBe('NOT_ENOUGH_MONEY');
    });
  });

  describe('credit notes against paid invoices', () => {
    it('a credit note never exceeds what is still open (total - credited - paid)', async () => {
      const inv = await postedInvoice('a', cust.a, { quantity: '2', unitPrice: '100.00' });
      const lineId = (await invoiceOf(inv.id)).lines[0].id;
      const credit = (quantity) =>
        api('a', 'post', '/credit-notes', {
          invoiceId: inv.id,
          reason: 'Returned goods',
          lines: [{ invoiceLineId: lineId, quantity }],
        });
      // Drafted while it all is open, posted after a receipt settles most of it: refused.
      const early = ok(await credit('2'), 201);
      ok(
        await postReceipt(
          'acct',
          ok(
            await receipt('acct', {
              amount: '200',
              allocations: [{ invoiceId: inv.id, amount: '200' }],
            }),
            201,
          ),
        ),
      );
      const late = await api('a', 'post', `/credit-notes/${early.id}/post`, {
        version: early.version,
      });
      expect([late.status, code(late)]).toEqual([409, 'OVER_CREDITED']);
      // 236 total, 200 paid: 36 open, so one unit (118) cannot be credited.
      const res = await credit('1');
      expect([res.status, code(res)]).toEqual([409, 'OVER_CREDITED']);
      expect(res.body.error.details).toMatchObject({ openAmount: '36.00' });
    });

    it('a credit note that settles the rest marks the invoice paid', async () => {
      const inv = await postedInvoice('a', cust.a, { quantity: '2', unitPrice: '100.00' });
      const lineId = (await invoiceOf(inv.id)).lines[0].id;
      const r = ok(
        await receipt('acct', {
          amount: '118',
          allocations: [{ invoiceId: inv.id, amount: '118' }],
        }),
        201,
      );
      ok(await postReceipt('acct', r));
      expect((await invoiceOf(inv.id)).status).toBe('partially_paid');
      const cn = ok(
        await api('a', 'post', '/credit-notes', {
          invoiceId: inv.id,
          reason: 'Returned one',
          lines: [{ invoiceLineId: lineId, quantity: '1' }],
        }),
        201,
      );
      ok(await api('a', 'post', `/credit-notes/${cn.id}/post`, { version: cn.version }));
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'paid', openAmount: '0.00' });
      const rcJournal = (await t.ownerDb('receipts').where({ id: r.id }).first()).journal_entry_id;
      const rev = await api('a', 'post', `/journals/${rcJournal}/reverse`, {});
      expect([rev.status, code(rev)]).toEqual([409, 'DOCUMENT_JOURNAL']);
    });
  });

  describe('cheques', () => {
    const cheque = (inv, chequeDate, amount = '118') =>
      receipt('acct', {
        moneyAccountId: money.bank,
        method: 'cheque',
        amount,
        chequeNumber: '000123',
        chequeBank: 'HBL',
        chequeDate,
        allocations: [{ invoiceId: inv.id, amount }],
      });

    it('holds a post-dated cheque in Cheques in Hand until its date; a bounce reopens the invoice', async () => {
      const inv = await postedInvoice('a', cust.a);
      const p = ok(await postReceipt('acct', ok(await cheque(inv, IN_TEN_DAYS), 201)));
      expect(p.cheque).toMatchObject({ status: 'pending', date: IN_TEN_DAYS, bank: 'HBL' });
      expect(await journalOf(p.journalEntryId)).toEqual({
        cheques_in_hand: ['118.00', '0.00'],
        receivable: ['0.00', '118.00'],
      });
      expect((await invoiceOf(inv.id)).status).toBe('paid');
      const early = await api('acct', 'post', `/receipts/${p.id}/clear`, { version: p.version });
      expect(early.status).toBe(409);
      expect(code(early)).toBe('CHEQUE_NOT_DUE');
      const b = ok(
        await api('acct', 'post', `/receipts/${p.id}/bounce`, {
          version: p.version,
          reason: 'Customer stopped it',
        }),
      );
      expect(b).toMatchObject({ status: 'bounced', bounceReason: 'Customer stopped it' });
      expect(b.cheque.status).toBe('bounced');
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'posted', openAmount: '118.00' });
    });

    it('clears a due cheque into the bank, then a bounce reverses both journals', async () => {
      const inv = await postedInvoice('a', cust.a);
      const p = ok(await postReceipt('acct', ok(await cheque(inv, TODAY), 201)));
      expect(
        code(
          await api('acct', 'post', `/receipts/${p.id}/clear`, {
            version: p.version,
            date: '2100-01-01',
          }),
        ),
      ).toBe('FUTURE_DATE');
      const c = ok(await api('acct', 'post', `/receipts/${p.id}/clear`, { version: p.version }));
      expect(c.cheque).toMatchObject({ status: 'cleared', clearedDate: TODAY });
      expect(await journalOf(c.cheque.clearingJournalId)).toEqual({
        bank: ['118.00', '0.00'],
        cheques_in_hand: ['0.00', '118.00'],
      });
      const twice = await api('acct', 'post', `/receipts/${p.id}/clear`, { version: c.version });
      expect(code(twice)).toBe('INVALID_STATUS');
      ok(
        await api('acct', 'post', `/receipts/${p.id}/bounce`, {
          version: c.version,
          reason: 'Insufficient funds',
        }),
      );
      const entries = await t
        .ownerDb('journal_entries')
        .whereIn('id', [p.journalEntryId, c.cheque.clearingJournalId]);
      expect(entries.map((e) => e.status)).toEqual(['reversed', 'reversed']);
      expect(await invoiceOf(inv.id)).toMatchObject({ status: 'posted', openAmount: '118.00' });
      const nonCheque = ok(
        await postReceipt('acct', ok(await receipt('acct', { amount: '5' }), 201)),
      );
      const res = await api('acct', 'post', `/receipts/${nonCheque.id}/bounce`, {
        version: nonCheque.version,
        reason: 'Not a cheque',
      });
      expect(code(res)).toBe('INVALID_STATUS');
    });
  });

  describe('ledger, access and isolation', () => {
    it('every journal of the company balances', async () => {
      const rows = await t
        .ownerDb('journal_lines')
        .where({ tenant_id: company.a })
        .groupBy('journal_entry_id')
        .select(
          'journal_entry_id',
          t.ownerDb.raw('sum(debit)::text as d'),
          t.ownerDb.raw('sum(credit)::text as c'),
        );
      expect(rows.length).toBeGreaterThan(10);
      for (const r of rows) expect(r.d).toBe(r.c);
    });

    it('needs finance.receipt permissions: a sales executive gets 403', async () => {
      for (const res of [
        await api('sales', 'get', '/receipts'),
        await api('sales', 'get', '/money-accounts'),
        await api('sales', 'get', `/customers/${cust.a.id}/open-invoices`),
        await receipt('sales', { amount: '1' }),
        await api('sales', 'post', '/money-transfers', {
          fromAccountId: money.bank,
          toAccountId: money.cash,
          amount: '1',
          date: TODAY,
        }),
      ]) {
        expect(res.status).toBe(403);
      }
      expect((await api('acct', 'get', '/receipts')).status).toBe(200);
    });

    it('needs the finance package feature', async () => {
      for (const p of ['/receipts', '/money-accounts', '/money-transfers']) {
        const res = await api('free', 'get', p);
        expect(res.status).toBe(403);
        expect(code(res)).toBe('FEATURE_NOT_IN_PACKAGE');
      }
    });

    it('a suspended company can read but not write', async () => {
      const draft = ok(await receipt('acct', { amount: '3' }), 201);
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        expect((await api('acct', 'get', '/receipts')).status).toBe(200);
        expect((await api('acct', 'get', `/receipts/${draft.id}`)).status).toBe(200);
        expect((await api('acct', 'get', '/money-accounts')).status).toBe(200);
        for (const res of [
          await receipt('acct', { amount: '1' }),
          await postReceipt('acct', draft),
          await api('acct', 'post', '/money-transfers', {
            fromAccountId: money.bank,
            toAccountId: money.cash,
            amount: '1',
            date: TODAY,
          }),
        ]) {
          expect(res.status).toBe(403);
          expect(code(res)).toBe('SUBSCRIPTION_SUSPENDED');
        }
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });

    it('keeps companies apart', async () => {
      const inv = await postedInvoice('a', cust.a);
      const r = ok(await receipt('acct', { amount: '10' }), 201);
      expect((await api('b', 'get', `/receipts/${r.id}`)).status).toBe(404);
      expect((await postReceipt('b', r)).status).toBe(404);
      expect(
        (await api('b', 'post', `/receipts/${r.id}/void`, { version: 1, reason: 'Cross' })).status,
      ).toBe(404);
      expect((await api('b', 'get', `/customers/${cust.a.id}/open-invoices`)).status).toBe(404);
      expect(
        (await api('b', 'get', '/receipts')).body.data.find((x) => x.id === r.id),
      ).toBeUndefined();
      const bMoney = ok(await api('b', 'get', '/money-accounts'));
      expect(bMoney.map((a) => a.id)).not.toContain(money.cash);
      const bCash = bMoney.find((a) => a.kind === 'cash').id;
      const crossInvoice = await api('b', 'post', '/receipts', {
        customerId: cust.b.id,
        receiptDate: TODAY,
        moneyAccountId: bCash,
        method: 'cash',
        amount: '10',
        allocations: [{ invoiceId: inv.id, amount: '10' }],
      });
      expect(code(crossInvoice)).toBe('INVOICE_NOT_FOUND');
      const crossCustomer = await api('b', 'post', '/receipts', {
        customerId: cust.a.id,
        receiptDate: TODAY,
        moneyAccountId: bCash,
        method: 'cash',
        amount: '10',
      });
      expect(crossCustomer.status).toBe(404);
      const crossAccount = await api('b', 'post', '/money-transfers', {
        fromAccountId: money.bank,
        toAccountId: bCash,
        amount: '1',
        date: TODAY,
      });
      expect(code(crossAccount)).toBe('MONEY_ACCOUNT_NOT_FOUND');
    });

    it('audits create, post, void and the invoice status changes', async () => {
      const inv = await postedInvoice('a', cust.a);
      const r = ok(
        await receipt('acct', {
          amount: '118',
          allocations: [{ invoiceId: inv.id, amount: '118' }],
        }),
        201,
      );
      const p = ok(await postReceipt('acct', r));
      ok(
        await api('acct', 'post', `/receipts/${p.id}/void`, { version: p.version, reason: 'Test' }),
      );
      const actions = await t
        .ownerDb('audit_log')
        .whereIn('entity_id', [r.id, inv.id])
        .whereNot('action', 'like', 'invoice.created')
        .pluck('action');
      // Actions of one transaction share a timestamp, so compare them sorted.
      expect(actions.sort()).toEqual([
        'invoice.posted',
        'invoice.status_changed',
        'invoice.status_changed',
        'receipt.created',
        'receipt.posted',
        'receipt.voided',
      ]);
      const posted = await t
        .ownerDb('audit_log')
        .where({ entity_id: r.id, action: 'receipt.posted' })
        .first();
      expect(posted).toMatchObject({ actor_user_id: id.acct, tenant_id: company.a });
    });
  });
});
