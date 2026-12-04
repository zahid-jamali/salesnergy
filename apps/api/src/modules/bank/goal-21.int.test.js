import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const password = 'lantern-river-21-finch';
const from = '2026-10-01';
const to = '2026-10-31';
const date = '2026-10-12';
const range = { from, to };
const header = (token) => ({ authorization: `Bearer ${token}` });
const good = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

describe.skipIf(!hasAdminUrl)('Goal 21 bank and financial reports (real Postgres)', () => {
  let db;
  let app;
  let statement;
  const companies = {};
  const accounts = {};
  const users = {};
  const customers = {};
  let vendor;

  function api(who, method, path) {
    const call = request(app)[method](`/api/v1${path}`);
    return who ? call.set(header(users[who])) : call;
  }

  async function newCompany(who, number) {
    const email = `reports-${who}@example.com`;
    const signup = await api(null, 'post', '/auth/signup').send({
      fullName: `Finance ${who} Tester`,
      email,
      phone: `+92300111900${number}`,
      password,
      acceptTerms: true,
    });
    expect(signup.status, JSON.stringify(signup.body.error)).toBe(201);
    expect(signup.body.accessToken).toBeTruthy();
    users[who] = signup.body.accessToken;
    await api(who, 'put', '/onboarding/step/1')
      .send({ legalName: `Finance ${who} Company` })
      .expect(200);
    await api(who, 'put', '/onboarding/step/2')
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' })
      .expect(200);
    await api(who, 'post', '/onboarding/finish').expect(200);
    const user = await db.ownerDb('users').where({ email }).first();
    companies[who] = user.tenant_id;
    if (who === 'free') return;
    await db
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: user.tenant_id })
      .update({
        custom_features: { operations: true, finance: true },
      });
    const list = await db.ownerDb('gl_accounts').where({ tenant_id: user.tenant_id });
    accounts[who] = Object.fromEntries(list.map((r) => [r.system_key ?? r.code, r.id]));
    customers[who] = good(
      await api(who, 'post', '/customers').send({ name: `Customer ${who}` }),
      201,
    );
  }

  async function member(who, templateKey) {
    const tenant_id = companies.a;
    const email = `${who}-reports@example.com`;
    const role = await db.ownerDb('roles').where({ tenant_id, template_key: templateKey }).first();
    const [user] = await db
      .ownerDb('users')
      .insert({
        tenant_id,
        email,
        full_name: who,
        password_hash: await hashPassword(password),
        email_verified_at: new Date(),
        phone_verified_at: new Date(),
      })
      .returning('id');
    await db.ownerDb('user_roles').insert({ tenant_id, user_id: user.id, role_id: role.id });
    const tenant = await db.ownerDb('tenants').where({ id: tenant_id }).first();
    const login = await api(null, 'post', '/auth/login').send({
      companyCode: tenant.code,
      identifier: email,
      password,
    });
    expect(login.body.accessToken).toBeTruthy();
    users[who] = login.body.accessToken;
  }

  const line = (description, amount, transactionDate = date) => ({
    date: transactionDate,
    description,
    amount,
  });
  const draft = (who, lines, closingBalance, dates = range) => ({
    bankAccountId: accounts[who].bank,
    periodStart: dates.from,
    periodEnd: dates.to,
    openingBalance: '0.00',
    closingBalance,
    lines,
  });
  const report = (who, path, query = range) => api(who, 'get', `/reports/${path}`).query(query);
  async function journal(who, amount, memo, journalDate = date) {
    return good(
      await api(who, 'post', '/journals').send({
        date: journalDate,
        memo,
        lines: [
          { accountId: accounts[who].bank, debit: amount },
          { accountId: accounts[who].retained_earnings, credit: amount },
        ],
      }),
      201,
    );
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: db.appUrl,
      JWT_ACCESS_SECRET: 'goal-21-example-access-fixture',
      JWT_REFRESH_SECRET: 'goal-21-example-refresh-fixture',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: db.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 1);
    await newCompany('b', 2);
    await newCompany('free', 3);
    await member('accountant', 'accountant');
    await member('auditor', 'auditor');
    await member('sales', 'sales_executive');
    vendor = good(await api('a', 'post', '/vendors').send({ name: 'Reports vendor' }), 201);
  }, 120_000);

  afterAll(async () => db?.cleanup());

  it('matches exact book amounts, prevents duplicate matches and locks closed statements', async () => {
    await journal('a', '10.10', 'First credit');
    await journal('a', '10.10', 'Second credit');
    await journal('a', '10.10', 'After statement close date', '2026-11-01');
    const book = good(
      await api('accountant', 'get', `/bank-accounts/${accounts.a.bank}/unreconciled`),
    );
    statement = good(
      await api('accountant', 'post', '/bank-statements').send(
        draft('a', [line('Deposit', '10.10'), line('Bank charge', '-0.10')], '10.00'),
      ),
      201,
    );
    const path = `/bank-statements/${statement.id}`;
    const [deposit, fee] = statement.lines;
    expect(deposit.suggestions).toHaveLength(2);
    await api('accountant', 'post', `${path}/close`).expect(409);
    const attempt = (id) =>
      api('accountant', 'post', `${path}/matches`).send({
        statementLineId: deposit.id,
        journalLineIds: [id],
      });
    await attempt(book.find((r) => r.date === '2026-11-01').id).expect(409);
    const chosen = deposit.suggestions[0].id;
    const results = await Promise.all([attempt(chosen), attempt(chosen)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const matchId = results.find((r) => r.status === 201).body.data.lines[0].match.id;
    expect(
      (await api('accountant', 'delete', `${path}/matches/${matchId}`).expect(200)).body.data
        .lines[0].match,
    ).toBeNull();
    await attempt(chosen).expect(201);
    await api('accountant', 'post', `${path}/lines/${fee.id}/adjust`)
      .send({ accountId: accounts.a.receivable })
      .expect(400);
    const adjust = () =>
      api('accountant', 'post', `${path}/lines/${fee.id}/adjust`).send({
        accountId: accounts.a['6300'],
      });
    const adjusted = good(await adjust());
    expect(adjusted.lines[1].match).toMatchObject({ kind: 'adjustment' });
    expect(adjusted.lines[1].match.journalLines[0].amount).toBe('-0.10');
    await adjust().expect(409);
    await api('accountant', 'delete', `${path}/matches/${adjusted.lines[1].match.id}`).expect(409);
    await api('a', 'post', `/journals/${adjusted.lines[1].match.journalEntryId}/reverse`)
      .send({})
      .expect(409);
    const closed = good(await api('accountant', 'post', `${path}/close`));
    expect(closed).toMatchObject({
      status: 'closed',
      difference: '0.00',
      bookBalance: '20.10',
      unmatchedCount: 0,
    });
    await api('accountant', 'post', `${path}/lines`).send(line('New row', '1')).expect(409);
    await api('accountant', 'delete', `${path}/matches/${closed.lines[0].match.id}`).expect(409);
    const audit = await db.ownerDb('audit_log').where({ entity_id: statement.id }).pluck('action');
    expect(audit).toEqual(
      expect.arrayContaining(['bank_statement.adjusted', 'bank_statement.closed']),
    );
  });

  it('imports CSV atomically and validates content, limits and dates', async () => {
    const fields = {
      bankAccountId: accounts.a.bank,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      closingBalance: '11.00',
    };
    const upload = (payload, name = 'bank.csv') => {
      const call = api('accountant', 'post', '/bank-statements');
      for (const [key, value] of Object.entries(fields)) call.field(key, value);
      return call.attach('file', payload, name);
    };
    const valid = Buffer.from(
      '\uFEFFdate,description,reference,amount\r\n2026-11-03,"= Example, Inc.",+REF,1.00\r\n',
    );
    await upload(valid, 'bank.png').expect(400);
    await upload(Buffer.alloc(2 * 1024 * 1024 + 1, 'a')).expect(413);
    await upload(Buffer.from('date,description,amount\n2026-11-31,Invalid date,1\n')).expect(400);
    await upload(Buffer.from('date,description,amount\n2026-10-12,Outside,1\n')).expect(400);
    const saved = good(await upload(valid), 201);
    expect(saved).toMatchObject({ openingBalance: '10.00', source: 'csv', fileName: 'bank.csv' });
    expect(saved.lines).toMatchObject([
      { description: 'Example, Inc.', reference: 'REF', amount: '1.00' },
    ]);
    const added = good(
      await api('accountant', 'post', `/bank-statements/${saved.id}/lines`).send(
        line('Second CSV row', '-1', '2026-11-03'),
      ),
      201,
    );
    expect(added.lines).toHaveLength(2);
    const all = good(
      await api('accountant', 'get', '/bank-statements').query({ bankAccountId: accounts.a.bank }),
    );
    expect(all.map((r) => r.id)).toEqual([saved.id, statement.id]);
  });

  it('keeps bank and report data inside its tenant and enforces permissions and entitlement', async () => {
    await report(null, 'day-book').expect(401);
    await report('sales', 'day-book').expect(403);
    await report('free', 'day-book').expect(403);
    await api('free', 'get', '/bank-statements').expect(403);
    await api('auditor', 'get', '/bank-statements').expect(403);
    await api('auditor', 'get', '/bank-reconciliation/options').expect(403);
    await api('auditor', 'get', '/reports/options')
      .query({ kind: 'customer', search: 'Customer a' })
      .expect(200);
    const path = `/bank-statements/${statement.id}`;
    await api('b', 'get', path).expect(404);
    await api('b', 'get', `/bank-accounts/${accounts.a.bank}/unreconciled`).expect(404);
    await api('b', 'post', `${path}/close`).expect(404);
    await api('b', 'post', `${path}/lines`).send(line('External', '1')).expect(404);
    await api('b', 'post', `${path}/matches`)
      .send({ statementLineId: statement.lines[0].id, journalLineIds: [randomUUID()] })
      .expect(404);
    await api('b', 'delete', `${path}/matches/${randomUUID()}`).expect(404);
    await api('b', 'post', `${path}/lines/${statement.lines[0].id}/adjust`)
      .send({ accountId: accounts.b['6300'] })
      .expect(404);
    expect(good(await api('b', 'get', '/bank-statements'))).toEqual([]);
    await report('b', 'customer-statement', { ...range, customerId: customers.a.id }).expect(404);
    await report('b', 'vendor-statement', { ...range, vendorId: vendor.id, format: 'csv' }).expect(
      404,
    );
    await report('b', 'cash-book', { ...range, accountId: accounts.a.bank, format: 'csv' }).expect(
      404,
    );
    expect(good(await report('b', 'day-book')).lines).toEqual([]);
    const csv = await report('b', 'day-book', { ...range, format: 'csv' }).expect(200);
    expect(csv.text).not.toContain('First credit');
    await report('auditor', 'day-book').expect(200);
    const subscription = db.ownerDb('tenant_subscriptions').where({ tenant_id: companies.a });
    const { status } = await subscription.clone().first('status');
    await subscription.clone().update({ status: 'suspended' });
    try {
      await report('auditor', 'day-book').expect(200);
      expect(good(await api('accountant', 'get', '/bank-reconciliation/options')).readOnly).toBe(
        true,
      );
      await api('accountant', 'post', '/bank-statements')
        .send(draft('a', [], '0'))
        .expect(403);
    } finally {
      await subscription.clone().update({ status });
    }
  });

  it('enforces forced RLS for all reconciliation tables using the real app role', async () => {
    const tables = ['bank_statements', 'bank_statement_lines', 'bank_matches', 'bank_match_lines'];
    for (const name of tables) {
      const table = await db.ownerDb('pg_class').where({ relname: name }).first();
      expect(table).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
      expect(await db.ownerDb(name)).not.toHaveLength(0);
      expect(await db.appDb(name)).toEqual([]);
      await runInTenantContext({ tenantId: companies.b }, () =>
        withTenant(db.appDb, async (trx) => {
          expect(await trx(name)).toEqual([]);
          if (name === 'bank_statements') {
            expect(await trx(name).where({ id: statement.id }).update({ version: 2 })).toBe(0);
          }
          if (name === 'bank_matches' || name === 'bank_match_lines') {
            expect(await trx(name).where({ tenant_id: companies.a }).del()).toBe(0);
          }
        }),
      );
    }
    await expect(
      runInTenantContext({ tenantId: companies.b }, () =>
        withTenant(db.appDb, (trx) =>
          trx('bank_statement_lines').insert({
            tenant_id: companies.a,
            statement_id: statement.id,
            line_no: 500,
            txn_date: date,
            description: 'Cross tenant',
            amount: '1',
          }),
        ),
      ),
    ).rejects.toThrow();
  });

  it('balances statements, ties reports to the ledger and exports each report safely', async () => {
    await journal('a', '2.00', ' =1+1');
    const trial = good(await report('auditor', 'trial-balance', { asOf: to }));
    expect(trial.balanced).toBe(true);
    expect(trial.totalDebit).toBe(trial.totalCredit);
    const balance = good(await report('auditor', 'balance-sheet', { asOf: to }));
    expect(balance).toMatchObject({
      balanced: true,
      totalAssets: '22.10',
      totalLiabilitiesAndEquity: '22.10',
    });
    const pnl = good(
      await report('auditor', 'profit-and-loss', {
        ...range,
        compareFrom: '2026-09-01',
        compareTo: '2026-09-30',
      }),
    );
    expect(pnl).toMatchObject({
      totalExpense: '0.10',
      netProfit: '-0.10',
      compare: { netProfit: '0.00' },
    });
    const book = good(
      await report('auditor', 'cash-book', { ...range, accountId: accounts.a.bank }),
    );
    const flow = good(await report('auditor', 'cash-flow'));
    expect(book.closingBalance).toBe(
      trial.accounts.find((a) => a.accountId === accounts.a.bank).debit,
    );
    expect(flow.closingBalance).toBe(book.closingBalance);
    expect(
      good(await report('auditor', 'day-book')).lines.some((l) => l.source === 'bank_adjustment'),
    ).toBe(true);
    const paths = {
      'trial-balance': { asOf: to },
      'balance-sheet': { asOf: to },
      'profit-and-loss': range,
      'cash-flow': range,
      'ar-ageing': { asOf: to },
      'ap-ageing': { asOf: to },
      'customer-statement': { ...range, customerId: customers.a.id },
      'vendor-statement': { ...range, vendorId: vendor.id },
      'cash-book': { ...range, accountId: accounts.a.bank },
      'day-book': range,
      'sales-tax': range,
      withholding: range,
    };
    for (const [name, query] of Object.entries(paths)) {
      const csv = await report('auditor', name, { ...query, format: 'csv' }).expect(200);
      expect(csv.headers['content-type']).toMatch(/^text\/csv/);
      expect(csv.headers['content-disposition']).toContain('attachment;');
      expect(csv.headers['cache-control']).toBe('no-store');
      expect(csv.text.startsWith('\uFEFF')).toBe(true);
      if (name === 'day-book') expect(csv.text).toContain("'=1+1");
    }
    await report('auditor', 'day-book', { from: to, to: from }).expect(400);
  });

  it('reports unpaid balances, tax and withholding from posted documents on their journal dates', async () => {
    const newBill = (number) =>
      api('accountant', 'post', '/bills').send({
        vendorId: vendor.id,
        vendorBillNumber: number,
        billDate: date,
        dueDate: '2026-10-15',
        lines: [
          {
            description: 'Supplies',
            accountId: accounts.a['6300'],
            quantity: '1',
            unitPrice: '100',
            taxRate: '18',
          },
        ],
      });
    const post = (path, doc, action = 'post', extra = {}) =>
      api('accountant', 'post', `/${path}/${doc.id}/${action}`).send({
        version: doc.version,
        ...extra,
      });
    const draftBill = good(await newBill('GOAL21-POSTED'), 201);
    const bill = good(await post('bills', draftBill));
    const voidDraft = good(await newBill('GOAL21-VOID'), 201);
    const voidBill = good(await post('bills', voidDraft));
    await post('bills', voidBill, 'void', { reason: 'Duplicated deposit slip' }).expect(200);
    await newBill('GOAL21-DRAFT').expect(201);
    const payment = good(
      await api('accountant', 'post', '/vendor-payments').send({
        vendorId: vendor.id,
        paymentDate: '2026-10-20',
        moneyAccountId: accounts.a.bank,
        method: 'bank_transfer',
        amount: '45',
        allocations: [{ billId: bill.id, amount: '50', withholdingAmount: '5' }],
      }),
      201,
    );
    const postedPayment = good(await post('vendor-payments', payment));
    await post('vendor-payments', postedPayment, 'void', { reason: 'Transfer returned' }).expect(
      200,
    );
    const oct = good(await report('auditor', 'sales-tax'));
    expect(oct.totals.inputTax).toBe('36.00');
    expect(oct.totals.inputTax).toBe(oct.ledger.inputTax);
    const later = { from: '2026-11-01', to: '2100-12-31' };
    const reversed = good(await report('auditor', 'sales-tax', later));
    expect(reversed.totals.inputTax).toBe('-18.00');
    expect(reversed.totals.inputTax).toBe(reversed.ledger.inputTax);
    const historical = good(await report('auditor', 'ap-ageing', { asOf: to }));
    expect(historical.parties).toMatchObject([
      { partyName: vendor.name, days1to30: '186.00', total: '186.00' },
    ]);
    const current = good(await report('auditor', 'ap-ageing', { asOf: later.to }));
    expect(current.parties).toMatchObject([{ partyName: vendor.name, over90: '118.00' }]);
    const statement = good(
      await report('auditor', 'vendor-statement', { ...range, vendorId: vendor.id }),
    );
    expect(statement.closingBalance).toBe(historical.totals.total);
    expect(good(await report('auditor', 'withholding')).payable).toMatchObject([
      { partyName: vendor.name, amount: '5.00' },
    ]);
    expect(good(await report('auditor', 'withholding', later)).payable).toMatchObject([
      { partyName: vendor.name, amount: '-5.00' },
    ]);
  });

  it('calculates customer ageing, invoice tax and customer statements using a posted invoice', async () => {
    const deal = good(
      await api('a', 'post', '/deals').send({ title: 'Reports sale', customerId: customers.a.id }),
      201,
    );
    const quote = good(
      await api('a', 'post', '/quotations').send({ dealId: deal.id, currency: 'PKR' }),
      201,
    );
    await api('a', 'put', `/quotations/${quote.id}/versions/${quote.latestVersion}`)
      .send({
        lockVersion: quote.current.lockVersion,
        currency: 'PKR',
        exchangeRates: {},
        validUntil: quote.current.validUntil,
        sections: [
          {
            title: 'Goods',
            mode: 'included',
            lines: [
              {
                description: 'Item',
                quantity: '1',
                unitPrice: '100',
                taxRate: '18',
                currency: 'PKR',
              },
            ],
          },
        ],
      })
      .expect(200);
    for (const action of ['submit', 'send'])
      await api('a', 'post', `/quotations/${quote.id}/${action}`).send({}).expect(200);
    await api('a', 'post', `/quotations/${quote.id}/accept`)
      .send({ selectedSectionIds: [] })
      .expect(200);
    const draftOrder = good(
      await api('a', 'post', '/sales-orders').send({ quotationId: quote.id }),
      201,
    );
    const order = good(
      await api('a', 'post', `/sales-orders/${draftOrder.id}/confirm`).send({
        version: draftOrder.version,
      }),
    );
    const draftInvoice = good(
      await api('a', 'post', '/invoices').send({ salesOrderId: order.id }),
      201,
    );
    const invoice = good(
      await api('a', 'patch', `/invoices/${draftInvoice.id}`).send({
        version: draftInvoice.version,
        invoiceDate: date,
        dueDate: '2026-10-15',
      }),
    );
    await api('a', 'post', `/invoices/${invoice.id}/post`)
      .send({ version: invoice.version })
      .expect(200);
    const ageing = good(await report('auditor', 'ar-ageing', { asOf: to }));
    expect(ageing.parties).toMatchObject([
      { partyName: customers.a.name, days1to30: '118.00', total: '118.00' },
    ]);
    const statement = good(
      await report('auditor', 'customer-statement', { ...range, customerId: customers.a.id }),
    );
    expect(statement.closingBalance).toBe(ageing.totals.total);
    const tax = good(await report('auditor', 'sales-tax'));
    expect(tax.totals.outputTax).toBe('18.00');
    expect(tax.totals.outputTax).toBe(tax.ledger.outputTax);
  });

  it('keeps exact cents when reports aggregate beyond a single posting amount', async () => {
    await journal('b', '9000000000000000.01', 'Large opening amount');
    await journal('b', '9000000000000000.02', 'Large second amount');
    const total = '18000000000000000.03';
    expect(good(await report('b', 'trial-balance', { asOf: to }))).toMatchObject({
      totalDebit: total,
      totalCredit: total,
    });
    expect(good(await report('b', 'balance-sheet', { asOf: to }))).toMatchObject({
      balanced: true,
      totalAssets: total,
    });
    expect(good(await report('b', 'cash-flow')).closingBalance).toBe(total);
  });
});
