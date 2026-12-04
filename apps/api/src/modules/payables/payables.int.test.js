// Goal 20 part 2 over HTTP against real Postgres: vendor bills (direct and from a goods receipt, with
// over-billing incl. concurrent), approval limit and self-approval, balanced exact postings, vendor
// payments (partial, full, withholding, over-allocation incl. concurrent), no negative cash, expenses with
// a private receipt file, void rules, locked period, permissions, package feature, suspension, tenant
// isolation and audit.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'payable-harbour-58-amber';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

describe.skipIf(!hasAdminUrl)('bills, vendor payments and expenses (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let codeA;
  let n = 0;
  const token = {};
  const company = {};
  const id = {};
  const money = {};
  const acc = {};
  const vend = {};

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

  const setLimit = (limit) =>
    t
      .ownerDb('purchase_settings')
      .insert({ tenant_id: company.a, approval_limit: limit })
      .onConflict('tenant_id')
      .merge(['approval_limit']);

  const line = (o = {}) => ({
    description: 'Office supplies',
    accountId: acc.office,
    quantity: '1',
    unitPrice: '100.00',
    taxRate: '0',
    ...o,
  });

  const bill = (who, body = {}) => {
    n += 1;
    return api(who, 'post', '/bills', {
      vendorId: vend.a,
      vendorBillNumber: `VB-${n}`,
      billDate: TODAY,
      lines: [line()],
      ...body,
    });
  };
  const act = (who, doc, path, name, body = {}) =>
    api(who, 'post', `/${path}/${doc.id}/${name}`, { version: doc.version, ...body });

  /** A posted bill of `amount` (no tax) for vendor a. */
  const postedBill = async (amount, vendorId = vend.a) => {
    const b = ok(await bill('acct', { vendorId, lines: [line({ unitPrice: amount })] }), 201);
    return ok(await act('acct', b, 'bills', 'post'));
  };

  const payment = (who, body) =>
    api(who, 'post', '/vendor-payments', {
      vendorId: vend.a,
      paymentDate: TODAY,
      moneyAccountId: money.bank,
      method: 'bank_transfer',
      ...body,
    });

  const expense = (who, body = {}) =>
    api(who, 'post', '/expenses', {
      expenseDate: TODAY,
      moneyAccountId: money.petty_cash,
      payee: 'Stationers',
      lines: [{ accountId: acc.office, amount: '100.00', taxRate: '18' }],
      ...body,
    });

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

  const balances = async () =>
    Object.fromEntries(
      ok(await api('acct', 'get', '/money-accounts')).map((a) => [
        a.systemKey ?? a.code,
        a.balance,
      ]),
    );

  const upload = (who) =>
    request(app)
      .post('/api/v1/files/upload')
      .set(bearer(token[who]))
      .attach('file', PNG, 'receipt.png');

  /** A sent PO of `quantity` units at 100 for vendor a, with `received` units received. */
  async function receivedPo(quantity, received) {
    n += 1;
    const p = ok(
      await api('a', 'post', '/products', {
        sku: `PAY-SKU-${n}`,
        name: `Switch ${n}`,
        unit: 'pcs',
        salePrice: '150.00',
        costPrice: '100.00',
        currency: 'PKR',
      }),
      201,
    );
    let po = ok(
      await api('opsExec', 'post', '/purchase-orders', {
        currency: 'PKR',
        vendorId: vend.a,
        lines: [
          { productId: p.id, description: 'Switch', quantity, unitCost: '100.00', taxRate: '0' },
        ],
      }),
      201,
    );
    po = ok(await act('opsExec', po, 'purchase-orders', 'submit'));
    po = ok(await act('opsMgr', po, 'purchase-orders', 'approve'));
    po = ok(await act('opsExec', po, 'purchase-orders', 'send'));
    const g = ok(
      await api('opsExec', 'post', `/purchase-orders/${po.id}/receipts`, {
        version: po.version,
        receivedDate: TODAY,
        lines: [{ purchaseOrderLineId: po.lines[0].id, quantity: received }],
      }),
      201,
    );
    const gr = ok(await api('a', 'get', `/goods-receipts/${g.receiptId}`));
    return { po: g.purchaseOrder, gr, poLineId: po.lines[0].id, grLineId: gr.lines[0].id };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'payables-int-access-secret-123',
      JWT_REFRESH_SECRET: 'payables-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-pay-a@example.com', '+923001117701', 'Pay Alpha Pvt Ltd');
    await newCompany('b', 'owner-pay-b@example.com', '+923001117702', 'Pay Beta Pvt Ltd');
    await newCompany('free', 'owner-pay-f@example.com', '+923001117703', 'Pay Free Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    for (const key of ['a', 'b']) {
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company[key] })
        .update({
          custom_limits: { maxUsers: 12 },
          custom_features: { operations: true, finance: true },
        });
    }
    await member('acct', 'acct-pay@example.com', 'accountant');
    await member('fm', 'fm-pay@example.com', 'finance_manager');
    await member('fm2', 'fm2-pay@example.com', 'finance_manager');
    await member('sales', 'sales-pay@example.com', 'sales_executive');
    await member('opsMgr', 'opsmgr-pay@example.com', 'operations_manager');
    await member('opsExec', 'opsexec-pay@example.com', 'operations_executive');
    for (const a of ok(await api('acct', 'get', '/money-accounts'))) money[a.systemKey] = a.id;
    const accounts = await t.ownerDb('gl_accounts').where({ tenant_id: company.a });
    const byCode = (c) => accounts.find((a) => a.code === c).id;
    Object.assign(acc, {
      office: byCode('6300'),
      utilities: byCode('6200'),
      inventory: accounts.find((a) => a.system_key === 'inventory').id,
      payable: accounts.find((a) => a.system_key === 'payable').id,
    });
    for (const key of ['a', 'a2', 'b']) {
      vend[key] = ok(
        await api(key === 'b' ? 'b' : 'a', 'post', '/vendors', {
          name: `Pay Vendor ${key}`,
          confirmDuplicate: true,
        }),
        201,
      ).id;
    }
  }, 180000);

  afterAll(async () => {
    await t?.cleanup?.();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('bills', () => {
    it('posts a direct bill with exact amounts: Dr expenses and input tax, Cr payable', async () => {
      const b = ok(
        await bill('acct', {
          dueDate: TODAY,
          lines: [
            line({ quantity: '3', unitPrice: '33.33', taxRate: '18' }),
            line({ accountId: acc.utilities, quantity: '1.5', unitPrice: '10.01' }),
          ],
        }),
        201,
      );
      expect(b).toMatchObject({
        number: expect.stringMatching(/^BILL-\d{4}-\d{4}$/),
        status: 'draft',
        subtotal: '115.01',
        taxTotal: '18.00',
        grandTotal: '133.01',
        needsApproval: false,
      });
      expect(b.lines.map((l) => [l.netAmount, l.taxAmount, l.totalAmount])).toEqual([
        ['99.99', '18.00', '117.99'],
        ['15.02', '0.00', '15.02'],
      ]);
      const p = ok(await act('acct', b, 'bills', 'post'));
      expect(p).toMatchObject({ status: 'posted', openAmount: '133.01', paidTotal: '0.00' });
      expect(await journalOf(p.journalEntryId)).toEqual({
        6300: ['99.99', '0.00'],
        6200: ['15.02', '0.00'],
        input_sales_tax: ['18.00', '0.00'],
        payable: ['0.00', '133.01'],
      });
      const edit = await api('acct', 'patch', `/bills/${p.id}`, { version: p.version, notes: 'x' });
      expect([edit.status, code(edit)]).toEqual([409, 'INVALID_STATUS']);
      await expect(
        t.ownerDb('bills').where({ id: p.id }).update({ grand_total: '1.00', subtotal: '1.00' }),
      ).rejects.toThrow(/cannot be changed/);
    });

    it('keeps the vendor bill number unique per vendor; edits a draft with new lines', async () => {
      const b = ok(await bill('acct', { vendorBillNumber: 'INV-77' }), 201);
      const dup = await bill('acct', { vendorBillNumber: ' inv-77 ' });
      expect([dup.status, code(dup)]).toEqual([409, 'DUPLICATE_VENDOR_BILL']);
      ok(await bill('acct', { vendorId: vend.a2, vendorBillNumber: 'INV-77' }), 201);
      const edited = ok(
        await api('acct', 'patch', `/bills/${b.id}`, {
          version: b.version,
          lines: [line({ unitPrice: '50.00' }), line({ unitPrice: '25.50' })],
        }),
      );
      expect(edited).toMatchObject({ grandTotal: '75.50', version: 2 });
      expect(edited.lines).toHaveLength(2);
      const stale = await api('acct', 'patch', `/bills/${b.id}`, { version: 1, notes: 'old' });
      expect(code(stale)).toBe('VERSION_CONFLICT');
      ok(await act('acct', edited, 'bills', 'void', { reason: 'Entered twice' }));
      ok(await bill('acct', { vendorBillNumber: 'INV-77' }), 201);
    });

    it('refuses money and control accounts on lines', async () => {
      for (const accountId of [money.cash, acc.payable]) {
        const res = await bill('acct', { lines: [line({ accountId })] });
        expect([res.status, code(res)]).toEqual([400, 'ACCOUNT_NOT_ALLOWED']);
      }
    });

    it('bills a goods receipt up to the received quantity, never over (also at once)', async () => {
      const r = await receivedPo('5', '3');
      const b = ok(
        await bill('acct', {
          goodsReceiptId: r.gr.id,
          lines: [
            line({
              accountId: acc.inventory,
              quantity: '3',
              goodsReceiptLineId: r.grLineId,
            }),
          ],
        }),
        201,
      );
      expect(b).toMatchObject({
        purchaseOrderId: r.po.id,
        goodsReceiptId: r.gr.id,
        grandTotal: '300.00',
      });
      expect(b.lines[0]).toMatchObject({
        purchaseOrderLineId: r.poLineId,
        goodsReceiptLineId: r.grLineId,
      });
      const over = await bill('acct', {
        lines: [line({ accountId: acc.inventory, purchaseOrderLineId: r.poLineId })],
      });
      expect([over.status, code(over)]).toEqual([409, 'OVER_BILLED']);
      const p = ok(await act('acct', b, 'bills', 'post'));
      expect(await journalOf(p.journalEntryId)).toEqual({
        inventory: ['300.00', '0.00'],
        payable: ['0.00', '300.00'],
      });
      const otherVendor = await bill('acct', {
        vendorId: vend.a2,
        lines: [line({ purchaseOrderLineId: r.poLineId })],
      });
      expect(code(otherVendor)).toBe('OTHER_VENDOR');

      // Two more received; two bills for 2 each at the same time: only one gets them.
      const g2 = ok(
        await api('opsExec', 'post', `/purchase-orders/${r.po.id}/receipts`, {
          version: r.po.version,
          receivedDate: TODAY,
          lines: [{ purchaseOrderLineId: r.poLineId, quantity: '2' }],
        }),
        201,
      );
      const gr2 = ok(await api('a', 'get', `/goods-receipts/${g2.receiptId}`));
      const results = await Promise.all(
        [1, 2].map(() =>
          bill('acct', {
            lines: [line({ quantity: '2', goodsReceiptLineId: gr2.lines[0].id })],
          }),
        ),
      );
      expect(results.map((x) => x.status).sort()).toEqual([201, 409]);
      expect(code(results.find((x) => x.status === 409))).toBe('OVER_BILLED');
    });

    it('needs approval above the limit, by someone else with the approve permission', async () => {
      await setLimit('1000.00');
      try {
        const b = ok(
          await bill('fm', { lines: [line({ unitPrice: '1000.00', taxRate: '18' })] }),
          201,
        );
        expect(b.needsApproval).toBe(true);
        const direct = await act('fm', b, 'bills', 'post');
        expect([direct.status, code(direct)]).toEqual([409, 'APPROVAL_REQUIRED']);
        const s = ok(await act('fm', b, 'bills', 'submit'));
        const self = await act('fm', s, 'bills', 'approve');
        expect([self.status, code(self)]).toEqual([403, 'SELF_APPROVAL']);
        const byAcct = await act('acct', s, 'bills', 'approve');
        expect(byAcct.status).toBe(403);
        const ap = ok(await act('fm2', s, 'bills', 'approve'));
        expect(ap).toMatchObject({ status: 'approved', approvedBy: id.fm2 });
        expect(ok(await act('fm', ap, 'bills', 'post')).status).toBe('posted');

        const small = ok(await bill('acct', { lines: [line({ unitPrice: '1000.00' })] }), 201);
        expect(ok(await act('acct', small, 'bills', 'post')).status).toBe('posted');

        const e = ok(
          await expense('fm', {
            moneyAccountId: money.bank,
            lines: [{ accountId: acc.office, amount: '2000.00' }],
          }),
          201,
        );
        expect(code(await act('fm', e, 'expenses', 'post'))).toBe('APPROVAL_REQUIRED');
        const es = ok(await act('fm', e, 'expenses', 'submit'));
        expect(code(await act('fm', es, 'expenses', 'approve'))).toBe('SELF_APPROVAL');
        const ea = ok(await act('fm2', es, 'expenses', 'approve'));
        expect(ok(await act('fm', ea, 'expenses', 'post')).status).toBe('posted');
      } finally {
        await setLimit(null);
      }
    });

    it('refuses posting into a locked period', async () => {
      const b = ok(await bill('acct', { billDate: '2026-01-15' }), 201);
      const jan = ok(await api('a', 'post', '/fiscal-periods/lock', { year: 2025, periodNo: 7 }));
      try {
        const res = await act('acct', b, 'bills', 'post');
        expect([res.status, code(res)]).toEqual([409, 'PERIOD_LOCKED']);
        expect((await t.ownerDb('bills').where({ id: b.id }).first()).status).toBe('draft');
      } finally {
        ok(await api('a', 'post', `/fiscal-periods/${jan.id}/unlock`, {}));
      }
    });
  });

  describe('vendor payments', () => {
    it('pays partly with withholding, then fully; void reopens the bill', async () => {
      const b = await postedBill('1000.00');
      const open = ok(await api('acct', 'get', `/vendors/${vend.a}/open-bills`));
      expect(open.find((x) => x.id === b.id)).toMatchObject({ openAmount: '1000.00' });

      const mismatch = await payment('acct', {
        amount: '400',
        allocations: [{ billId: b.id, amount: '400', withholdingAmount: '20' }],
      });
      expect([mismatch.status, code(mismatch)]).toEqual([400, 'AMOUNT_MISMATCH']);

      const p1 = ok(
        await payment('acct', {
          amount: '380',
          allocations: [{ billId: b.id, amount: '400', withholdingAmount: '20' }],
        }),
        201,
      );
      expect(p1).toMatchObject({
        number: expect.stringMatching(/^PAY-\d{4}-\d{4}$/),
        status: 'draft',
        allocatedTotal: '400.00',
        withholdingTotal: '20.00',
      });
      const pp1 = ok(await act('acct', p1, 'vendor-payments', 'post'));
      expect(await journalOf(pp1.journalEntryId)).toEqual({
        payable: ['400.00', '0.00'],
        bank: ['0.00', '380.00'],
        withholding_payable: ['0.00', '20.00'],
      });
      expect(ok(await api('acct', 'get', `/bills/${b.id}`))).toMatchObject({
        status: 'partially_paid',
        paidTotal: '400.00',
        openAmount: '600.00',
        version: b.version + 1,
      });

      const over = await payment('acct', {
        amount: '601',
        allocations: [{ billId: b.id, amount: '601' }],
      });
      expect([over.status, code(over)]).toEqual([409, 'OVER_ALLOCATED']);

      const p2 = ok(
        await payment('acct', { amount: '600', allocations: [{ billId: b.id, amount: '600' }] }),
        201,
      );
      const pp2 = ok(await act('acct', p2, 'vendor-payments', 'post'));
      const paid = ok(await api('acct', 'get', `/bills/${b.id}`));
      expect(paid).toMatchObject({ status: 'paid', openAmount: '0.00' });
      expect(paid.allocations.map((x) => x.paymentNumber).sort()).toEqual(
        [pp1.number, pp2.number].sort(),
      );
      expect(
        ok(await api('acct', 'get', `/vendors/${vend.a}/open-bills`)).find((x) => x.id === b.id),
      ).toBeUndefined();

      const voidBill = await act('acct', paid, 'bills', 'void', { reason: 'Wrong vendor' });
      expect([voidBill.status, code(voidBill)]).toEqual([409, 'BILL_HAS_PAYMENTS']);

      const v = ok(
        await act('acct', pp2, 'vendor-payments', 'void', { reason: 'Bounced transfer' }),
      );
      expect(v).toMatchObject({ status: 'void', voidReason: 'Bounced transfer' });
      expect(
        (await t.ownerDb('journal_entries').where({ id: pp2.journalEntryId }).first()).status,
      ).toBe('reversed');
      expect(ok(await api('acct', 'get', `/bills/${b.id}`))).toMatchObject({
        status: 'partially_paid',
        openAmount: '600.00',
      });
      const again = await act('acct', v, 'vendor-payments', 'void', { reason: 'Again' });
      expect(code(again)).toBe('INVALID_STATUS');
    });

    it('two payments posted at once never over-settle a bill', async () => {
      const b = await postedBill('1000.00');
      const drafts = [];
      for (let i = 0; i < 2; i += 1) {
        drafts.push(
          ok(
            await payment('acct', {
              amount: '600',
              allocations: [{ billId: b.id, amount: '600' }],
            }),
            201,
          ),
        );
      }
      const results = await Promise.all(
        drafts.map((d) => act('acct', d, 'vendor-payments', 'post')),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(code(results.find((r) => r.status === 409))).toBe('OVER_ALLOCATED');
      expect(ok(await api('acct', 'get', `/bills/${b.id}`)).paidTotal).toBe('600.00');
    });

    it('never takes cash below zero; refuses a draft or other vendor bill', async () => {
      const b = await postedBill('50.00');
      const cashBalance = (await balances()).cash;
      const tooMuch = new (await import('decimal.js')).default(cashBalance).plus(10).toFixed(2);
      const big = await postedBill(tooMuch);
      const p = ok(
        await payment('acct', {
          moneyAccountId: money.cash,
          method: 'cash',
          amount: tooMuch,
          allocations: [{ billId: big.id, amount: tooMuch }],
        }),
        201,
      );
      const res = await act('acct', p, 'vendor-payments', 'post');
      expect([res.status, code(res)]).toEqual([409, 'NOT_ENOUGH_MONEY']);
      const wrongKind = await payment('acct', {
        moneyAccountId: money.cash,
        amount: '50',
        allocations: [{ billId: b.id, amount: '50' }],
      });
      expect(code(wrongKind)).toBe('MONEY_ACCOUNT_KIND');
      const draft = ok(await bill('acct'), 201);
      const notPosted = await payment('acct', {
        amount: '100',
        allocations: [{ billId: draft.id, amount: '100' }],
      });
      expect(code(notPosted)).toBe('BILL_NOT_POSTED');
      const other = await payment('acct', {
        vendorId: vend.a2,
        amount: '50',
        allocations: [{ billId: b.id, amount: '50' }],
      });
      expect(code(other)).toBe('OTHER_VENDOR');
    });
  });

  describe('expenses', () => {
    it('posts from petty cash with a private receipt file; never below zero', async () => {
      const before = await balances();
      const tooMuch = await expense('acct', {
        lines: [{ accountId: acc.office, amount: '100000.00' }],
      });
      const big = ok(tooMuch, 201);
      const refused = await act('acct', big, 'expenses', 'post');
      expect([refused.status, code(refused)]).toEqual([409, 'NOT_ENOUGH_MONEY']);
      ok(
        await api('acct', 'post', '/money-transfers', {
          fromAccountId: money.bank,
          toAccountId: money.petty_cash,
          amount: '500',
          date: TODAY,
        }),
        201,
      );

      const fileId = (await upload('acct')).body.file.id;
      const e = ok(await expense('acct', { receiptFileId: fileId, reference: 'R-1' }), 201);
      expect(e).toMatchObject({
        number: expect.stringMatching(/^EXP-\d{4}-\d{4}$/),
        subtotal: '100.00',
        taxTotal: '18.00',
        grandTotal: '118.00',
        receiptFileId: fileId,
        receiptFileName: 'receipt.png',
      });
      expect(await t.ownerDb('tenant_files').where({ id: fileId }).first()).toMatchObject({
        module: 'expense',
        record_id: e.id,
        visibility: 'private',
      });
      expect((await api('fm', 'get', `/files/${fileId}`)).status).toBe(200);
      expect((await api('sales', 'get', `/files/${fileId}`)).status).toBe(404);
      expect((await api('b', 'get', `/files/${fileId}`)).status).toBe(404);
      const reused = await expense('acct', { receiptFileId: fileId });
      expect([reused.status, code(reused)]).toEqual([409, 'FILE_BELONGS_ELSEWHERE']);
      const fmFile = (await upload('fm')).body.file.id;
      const notMine = await expense('acct', { receiptFileId: fmFile });
      expect([notMine.status, code(notMine)]).toEqual([403, 'FORBIDDEN']);

      const del = await api('acct', 'delete', `/files/${fileId}`);
      expect([del.status, code(del)]).toEqual([409, 'FILE_IN_USE']);
      const yesterday = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86400000)
        .toISOString()
        .slice(0, 10);
      const backdated = ok(
        await expense('acct', {
          expenseDate: yesterday,
          lines: [
            {
              accountId: acc.office,
              amount: (Number(before.petty_cash) + 1).toFixed(2),
            },
          ],
        }),
        201,
      );
      const late = await act('acct', backdated, 'expenses', 'post');
      expect([late.status, code(late)]).toEqual([409, 'NOT_ENOUGH_MONEY']);
      const p = ok(await act('acct', e, 'expenses', 'post'));
      expect(await journalOf(p.journalEntryId)).toEqual({
        6300: ['100.00', '0.00'],
        input_sales_tax: ['18.00', '0.00'],
        petty_cash: ['0.00', '118.00'],
      });
      const after = await balances();
      expect(after.petty_cash).toBe(
        (Number(before.petty_cash) * 100 + 50000 - 11800) / 100 === 0
          ? '0.00'
          : ((Number(before.petty_cash) * 100 + 50000 - 11800) / 100).toFixed(2),
      );
      const v = ok(await act('acct', p, 'expenses', 'void', { reason: 'Refunded by shop' }));
      expect(v.status).toBe('void');
      expect((await balances()).petty_cash).toBe(
        ((Number(before.petty_cash) * 100 + 50000) / 100).toFixed(2),
      );
    });

    it('edits a draft (lines, account) and voids a draft without a journal', async () => {
      const e = ok(await expense('acct'), 201);
      const edited = ok(
        await api('acct', 'patch', `/expenses/${e.id}`, {
          version: e.version,
          moneyAccountId: money.bank,
          lines: [
            { accountId: acc.office, amount: '10.00', taxRate: '0' },
            { accountId: acc.utilities, amount: '5.55', taxRate: '16' },
          ],
        }),
      );
      expect(edited).toMatchObject({ moneyAccountId: money.bank, grandTotal: '16.44' });
      const v = ok(await act('acct', edited, 'expenses', 'void', { reason: 'Not needed' }));
      expect(v).toMatchObject({ status: 'void', journalEntryId: null });
      const post = await act('acct', v, 'expenses', 'post');
      expect(code(post)).toBe('INVALID_STATUS');
    });
  });

  describe('void, access and isolation', () => {
    it('voids a posted bill with a reversal; a void bill stays void', async () => {
      const b = await postedBill('70.00');
      const v = ok(await act('acct', b, 'bills', 'void', { reason: 'Duplicate entry' }));
      expect(v).toMatchObject({ status: 'void', voidReason: 'Duplicate entry' });
      const je = await t.ownerDb('journal_entries').where({ id: b.journalEntryId }).first();
      expect(je.status).toBe('reversed');
      const again = await act('acct', v, 'bills', 'void', { reason: 'Again' });
      expect(code(again)).toBe('INVALID_STATUS');
      const noReason = await act('acct', b, 'bills', 'void', {});
      expect(noReason.status).toBe(400);
    });

    it('document journals are reversed only by voiding the document', async () => {
      const b = await postedBill('30.00');
      const e = ok(
        await act(
          'acct',
          ok(await expense('acct', { moneyAccountId: money.bank }), 201),
          'expenses',
          'post',
        ),
      );
      for (const je of [b.journalEntryId, e.journalEntryId]) {
        const res = await api('a', 'post', `/journals/${je}/reverse`, {});
        expect([res.status, code(res)]).toEqual([409, 'DOCUMENT_JOURNAL']);
        await expect(
          t
            .ownerDb('journal_entries')
            .where({ id: je })
            .update({ status: 'reversed', reversed_at: new Date() }),
        ).rejects.toMatchObject({ constraint: 'journal_entries_immutable' });
      }
      expect(ok(await act('acct', b, 'bills', 'void', { reason: 'Wrong bill' })).status).toBe(
        'void',
      );
    });

    it('a money account in use or overdrawn keeps its kind', async () => {
      const bank2 = ok(
        await api('a', 'post', '/gl-accounts', { code: '1013', name: 'HBL Bank', type: 'asset' }),
        201,
      );
      const flagged = ok(
        await api('a', 'patch', `/gl-accounts/${bank2.id}`, {
          version: bank2.version,
          isMoneyAccount: true,
          moneyKind: 'bank',
        }),
      );
      const draft = ok(await expense('acct', { moneyAccountId: bank2.id }), 201);
      const res = await api('a', 'patch', `/gl-accounts/${bank2.id}`, {
        version: flagged.version,
        isMoneyAccount: true,
        moneyKind: 'petty_cash',
      });
      expect([res.status, code(res)]).toEqual([409, 'MONEY_ACCOUNT_IN_USE']);
      ok(await act('acct', draft, 'expenses', 'post'));
      // Now overdrawn (a bank may be): it cannot become cash.
      const again = await api('a', 'patch', `/gl-accounts/${bank2.id}`, {
        version: flagged.version,
        isMoneyAccount: true,
        moneyKind: 'cash',
      });
      expect([again.status, code(again)]).toEqual([409, 'MONEY_ACCOUNT_IN_USE']);
    });

    it('checks permissions: sales executives get 403, accountants cannot approve', async () => {
      for (const [m, p] of [
        ['get', '/bills'],
        ['get', '/vendor-payments'],
        ['get', '/expenses'],
        ['get', `/vendors/${vend.a}/open-bills`],
      ]) {
        expect((await api('sales', m, p)).status).toBe(403);
      }
      expect((await bill('sales')).status).toBe(403);
      expect((await expense('sales')).status).toBe(403);
      const b = ok(await bill('fm'), 201);
      const s = ok(await act('fm', b, 'bills', 'submit'));
      const res = await act('acct', s, 'bills', 'approve');
      expect([res.status, code(res)]).toEqual([403, 'FORBIDDEN']);
    });

    it('lists money accounts for any one of the receipt, payable or expense view keys', async () => {
      expect((await api('sales', 'get', '/money-accounts')).status).toBe(403);
      const role = await t
        .ownerDb('user_roles')
        .where({ tenant_id: company.a, user_id: id.opsExec })
        .first('role_id');
      await t.ownerDb('role_permissions').insert({
        tenant_id: company.a,
        role_id: role.role_id,
        permission_key: 'finance.expense.view',
        effect: 'allow',
      });
      try {
        expect((await api('opsExec', 'get', '/money-accounts')).status).toBe(200);
        expect((await api('opsExec', 'get', '/receipts')).status).toBe(403);
      } finally {
        await t
          .ownerDb('role_permissions')
          .where({ role_id: role.role_id, permission_key: 'finance.expense.view' })
          .del();
      }
    });

    it('needs the finance package feature', async () => {
      for (const p of ['/bills', '/vendor-payments', '/expenses']) {
        const res = await api('free', 'get', p);
        expect([res.status, code(res)]).toEqual([403, 'FEATURE_NOT_IN_PACKAGE']);
      }
    });

    it('a suspended company can read but not write', async () => {
      const draft = ok(await bill('acct'), 201);
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        expect((await api('acct', 'get', '/bills')).status).toBe(200);
        expect((await api('acct', 'get', `/bills/${draft.id}`)).status).toBe(200);
        expect((await api('acct', 'get', '/expenses')).status).toBe(200);
        for (const res of [
          await bill('acct'),
          await act('acct', draft, 'bills', 'post'),
          await expense('acct'),
        ]) {
          expect([res.status, code(res)]).toEqual([403, 'SUBSCRIPTION_SUSPENDED']);
        }
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });

    it('keeps companies apart', async () => {
      const b = await postedBill('20.00');
      const e = ok(await expense('acct', { moneyAccountId: money.bank }), 201);
      expect((await api('b', 'get', `/bills/${b.id}`)).status).toBe(404);
      expect((await act('b', b, 'bills', 'void', { reason: 'Cross' })).status).toBe(404);
      expect((await api('b', 'get', `/expenses/${e.id}`)).status).toBe(404);
      expect((await api('b', 'get', `/vendors/${vend.a}/open-bills`)).status).toBe(404);
      expect(
        (await api('b', 'get', '/bills')).body.data.find((x) => x.id === b.id),
      ).toBeUndefined();
      const bMoney = ok(await api('b', 'get', '/money-accounts'));
      const bBank = bMoney.find((a) => a.kind === 'bank').id;
      const bOffice = (
        await t.ownerDb('gl_accounts').where({ tenant_id: company.b, code: '6300' }).first()
      ).id;
      const crossVendor = await api('b', 'post', '/bills', {
        vendorId: vend.a,
        vendorBillNumber: 'X-1',
        billDate: TODAY,
        lines: [line({ accountId: bOffice })],
      });
      expect(crossVendor.status).toBe(404);
      const crossAccount = await api('b', 'post', '/bills', {
        vendorId: vend.b,
        vendorBillNumber: 'X-2',
        billDate: TODAY,
        lines: [line({ accountId: acc.office })],
      });
      expect(code(crossAccount)).toBe('ACCOUNT_NOT_FOUND');
      const crossBill = await api('b', 'post', '/vendor-payments', {
        vendorId: vend.b,
        paymentDate: TODAY,
        moneyAccountId: bBank,
        method: 'bank_transfer',
        amount: '20',
        allocations: [{ billId: b.id, amount: '20' }],
      });
      expect(code(crossBill)).toBe('BILL_NOT_FOUND');
      const crossMoney = await api('b', 'post', '/expenses', {
        expenseDate: TODAY,
        moneyAccountId: money.bank,
        payee: 'X',
        lines: [{ accountId: bOffice, amount: '1.00' }],
      });
      expect(code(crossMoney)).toBe('MONEY_ACCOUNT_NOT_FOUND');
    });

    it('audits bill and payment life and the bill status change', async () => {
      const b = await postedBill('10.00');
      const p = ok(
        await payment('acct', { amount: '10', allocations: [{ billId: b.id, amount: '10' }] }),
        201,
      );
      ok(await act('acct', p, 'vendor-payments', 'post'));
      const actions = await t
        .ownerDb('audit_log')
        .whereIn('entity_id', [b.id, p.id])
        .pluck('action');
      expect(actions.sort()).toEqual([
        'bill.created',
        'bill.posted',
        'bill.status_changed',
        'vendor_payment.created',
        'vendor_payment.posted',
      ]);
      const posted = await t
        .ownerDb('audit_log')
        .where({ entity_id: p.id, action: 'vendor_payment.posted' })
        .first();
      expect(posted).toMatchObject({ actor_user_id: id.acct, tenant_id: company.a });
    });
  });
});
