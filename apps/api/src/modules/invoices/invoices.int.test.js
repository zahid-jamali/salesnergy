// Goal 19 invoicing over HTTP against real Postgres: invoices from sales orders (partial, rest,
// over-invoicing, concurrency) and delivery notes, posting with exact balanced journals (foreign
// currency and rounding), immutability, cancel, order status sync, credit notes, tax lines, period lock,
// print, permissions, package feature, suspension, tenant isolation and audit.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { hashPassword } from '../auth/password.js';

const PW = 'invoice-meadow-73-copper';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

describe.skipIf(!hasAdminUrl)('invoices and credit notes (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let codeA;
  let n = 0;
  const token = {};
  const company = {};
  const id = {};
  const cust = {};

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

  async function product(who, stock) {
    n += 1;
    const [p] = await t
      .ownerDb('products')
      .insert({ tenant_id: company[who], name: `Product ${n}`, sale_price: '100', currency: 'PKR' })
      .returning('id');
    await t.ownerDb('stock_movements').insert({
      tenant_id: company[who],
      product_id: p.id,
      movement_type: 'receipt',
      quantity_delta: stock,
    });
    return p.id;
  }

  /**
   * A confirmed sales order of `who` made through the API from an accepted quotation.
   * @param {string} who
   * @param {Array<{ quantity: string, unitPrice?: string, taxRate?: string, productId?: string }>} lines
   */
  async function salesOrder(who, lines, { currency = 'PKR', baseRate, draft = false } = {}) {
    n += 1;
    const deal = ok(
      await api(who, 'post', '/deals', { title: `Deal ${n}`, customerId: cust[who].id }),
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
            lines: lines.map((l, i) => ({
              productId: l.productId,
              description: `Item ${i + 1}`,
              quantity: l.quantity,
              unitPrice: l.unitPrice ?? '100.00',
              taxRate: l.taxRate ?? '18',
              currency,
            })),
          },
        ],
      }),
    );
    for (const action of ['submit', 'send']) {
      ok(await api(who, 'post', `/quotations/${q.id}/${action}`, {}));
    }
    ok(await api(who, 'post', `/quotations/${q.id}/accept`, { selectedSectionIds: [] }));
    const so = ok(await api(who, 'post', '/sales-orders', { quotationId: q.id }), 201);
    if (draft) return so;
    return ok(
      await api(who, 'post', `/sales-orders/${so.id}/confirm`, {
        version: so.version,
        ...(baseRate ? { baseRate } : {}),
      }),
    );
  }

  const invoice = (who, so, lines) =>
    api(who, 'post', '/invoices', {
      salesOrderId: so.id,
      ...(lines
        ? {
            lines: lines.map(([i, quantity]) => ({ salesOrderLineId: so.lines[i].id, quantity })),
          }
        : {}),
    });
  const post = (who, inv, extra = {}) =>
    api(who, 'post', `/invoices/${inv.id}/post`, { version: inv.version, ...extra });

  /** Journal lines of an entry as { systemKey: [debit, credit] }. */
  async function journalOf(entryId) {
    const rows = await t
      .ownerDb('journal_lines as l')
      .join('gl_accounts as a', 'a.id', 'l.account_id')
      .where('l.journal_entry_id', entryId)
      .select(
        'a.system_key',
        t.ownerDb.raw('l.debit::text as d'),
        t.ownerDb.raw('l.credit::text as c'),
      );
    return Object.fromEntries(rows.map((r) => [r.system_key, [r.d, r.c]]));
  }

  const orderRow = (soId) => t.ownerDb('sales_orders').where({ id: soId }).first();

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'invoices-int-access-secret-123',
      JWT_REFRESH_SECRET: 'invoices-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-inv-a@example.com', '+923001115501', 'Inv Alpha Pvt Ltd');
    await newCompany('b', 'owner-inv-b@example.com', '+923001115502', 'Inv Beta Pvt Ltd');
    await newCompany('free', 'owner-inv-f@example.com', '+923001115503', 'Inv Free Pvt Ltd');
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
    await member('acct', 'acct-inv@example.com', 'accountant');
    await member('sales', 'sales-inv@example.com', 'sales_executive');
    await member('smgr', 'smgr-inv@example.com', 'sales_manager');
    for (const who of ['a', 'b']) {
      cust[who] = ok(
        await api(who, 'post', '/customers', {
          name: `Invoice Customer ${who}`,
          allowDuplicate: true,
        }),
        201,
      );
    }
  }, 120000);

  afterAll(async () => {
    await t?.cleanup?.();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('invoices from sales orders', () => {
    it('invoices part, then the rest, and refuses over-invoicing', async () => {
      const so = await salesOrder('a', [{ quantity: '3' }, { quantity: '1', taxRate: '0' }]);
      const first = ok(await invoice('acct', so, [[0, '1']]), 201);
      expect(first).toMatchObject({
        status: 'draft',
        currency: 'PKR',
        invoiceDate: TODAY,
        salesOrderNumber: so.number,
        customerName: cust.a.name,
        totals: { subtotal: '100.00', net: '100.00', tax: '18.00', grandTotal: '118.00' },
        baseTotals: null,
        openAmount: null,
      });
      expect(first.number).toMatch(/^INV-\d{4}-\d+$/);
      expect(first.lines).toHaveLength(1);
      expect(first.lines[0]).toMatchObject({
        quantity: '1.000',
        taxRate: '18.00',
        netAmount: '100.00',
        taxAmount: '18.00',
        totalAmount: '118.00',
        creditedQuantity: '0.000',
      });
      expect(first.totals.total).toBe('118.00');
      const detail = ok(await api('a', 'get', `/sales-orders/${so.id}`));
      expect(detail.lines.map((l) => l.invoicedQuantity)).toEqual(['1.000', '0.000']);

      const over = await invoice('acct', so, [[0, '3']]);
      expect(over.status).toBe(409);
      expect(code(over)).toBe('OVER_INVOICED');

      const rest = ok(await invoice('acct', so), 201);
      expect(rest.lines.map((l) => l.quantity)).toEqual(['2.000', '1.000']);
      expect(rest.totals).toMatchObject({ net: '300.00', tax: '36.00', grandTotal: '336.00' });
      expect(code(await invoice('acct', so))).toBe('NOTHING_TO_INVOICE');

      // Cancelling a draft frees its quantity again.
      ok(await api('acct', 'post', `/invoices/${first.id}/cancel`, { version: first.version }));
      const again = ok(await invoice('acct', so), 201);
      expect(again.lines.map((l) => l.quantity)).toEqual(['1.000']);
    });

    it('refuses draft orders and lines of another order', async () => {
      const draft = await salesOrder('a', [{ quantity: '1' }], { draft: true });
      const res = await invoice('acct', draft);
      expect(res.status).toBe(409);
      expect(code(res)).toBe('INVALID_STATUS');
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const bad = await api('acct', 'post', '/invoices', {
        salesOrderId: so.id,
        lines: [{ salesOrderLineId: draft.lines[0].id, quantity: '1' }],
      });
      expect(code(bad)).toBe('LINE_NOT_FOUND');
    });

    it('makes concurrent invoices one after the other, never over-invoicing', async () => {
      const so = await salesOrder('a', [{ quantity: '2' }]);
      const results = await Promise.all([1, 2, 3].map(() => invoice('acct', so)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      const sum = await t
        .ownerDb('invoice_lines as l')
        .join('invoices as i', 'i.id', 'l.invoice_id')
        .where('i.sales_order_id', so.id)
        .first(t.ownerDb.raw('sum(l.quantity)::text as q'));
      expect(sum.q).toBe('2.000');
    });

    it('invoices a delivery note once, with its delivered quantities', async () => {
      const p = await product('a', '5');
      const so = await salesOrder('a', [{ productId: p, quantity: '3' }]);
      const dn = ok(
        await api('a', 'post', '/delivery-notes', {
          salesOrderId: so.id,
          deliveryDate: TODAY,
          lines: [{ salesOrderLineId: so.lines[0].id, quantity: '2' }],
        }),
        201,
      );
      const inv = ok(await api('acct', 'post', '/invoices', { deliveryNoteId: dn.id }), 201);
      expect(inv).toMatchObject({ deliveryNoteId: dn.id, deliveryNoteNumber: dn.number });
      expect(inv.lines.map((l) => l.quantity)).toEqual(['2.000']);
      const twice = await api('acct', 'post', '/invoices', { deliveryNoteId: dn.id });
      expect(twice.status).toBe(409);
      expect(code(twice)).toBe('ALREADY_INVOICED');
      const rest = ok(await invoice('acct', so), 201);
      expect(rest.lines.map((l) => l.quantity)).toEqual(['1.000']);
    });

    it('edits draft dates and notes with a version; due date not before the invoice date', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const inv = ok(await invoice('acct', so), 201);
      const edited = ok(
        await api('acct', 'patch', `/invoices/${inv.id}`, {
          version: inv.version,
          dueDate: '2099-01-31',
          notes: 'Pay by cheque',
        }),
      );
      expect(edited).toMatchObject({ dueDate: '2099-01-31', notes: 'Pay by cheque', version: 2 });
      const stale = await api('acct', 'patch', `/invoices/${inv.id}`, {
        version: 1,
        notes: 'x',
      });
      expect(code(stale)).toBe('VERSION_CONFLICT');
      const bad = await api('acct', 'patch', `/invoices/${inv.id}`, {
        version: 2,
        dueDate: '2000-01-01',
      });
      expect(code(bad)).toBe('INVALID_DUE_DATE');
    });
  });

  describe('posting', () => {
    it('posts a balanced journal with exact amounts, tax lines, and locks the invoice', async () => {
      const so = await salesOrder('a', [
        { quantity: '3', unitPrice: '100.00', taxRate: '18' },
        { quantity: '1', unitPrice: '50.00', taxRate: '0' },
      ]);
      const inv = ok(await invoice('acct', so), 201);
      const posted = ok(await post('acct', inv));
      expect(posted).toMatchObject({
        status: 'posted',
        baseRate: '1.000000',
        baseTotals: { net: '350.00', tax: '54.00', grandTotal: '404.00' },
        openAmount: '404.00',
        creditedTotal: '0.00',
        version: inv.version + 1,
      });
      expect(posted.journalNumber).toMatch(/^JV-/);
      expect(await journalOf(posted.journalEntryId)).toEqual({
        receivable: ['404.00', '0.00'],
        sales: ['0.00', '350.00'],
        sales_tax_payable: ['0.00', '54.00'],
      });
      const je = await t.ownerDb('journal_entries').where({ id: posted.journalEntryId }).first();
      expect(je).toMatchObject({ source: 'invoice', source_id: inv.id });
      expect(posted.taxLines).toEqual([
        { taxRate: '0.00', taxable: '50.00', tax: '0.00', baseTaxable: '50.00', baseTax: '0.00' },
        {
          taxRate: '18.00',
          taxable: '300.00',
          tax: '54.00',
          baseTaxable: '300.00',
          baseTax: '54.00',
        },
      ]);

      // Locked: no edit, post, cancel; the database refuses changes too.
      for (const res of [
        await api('acct', 'patch', `/invoices/${inv.id}`, { version: posted.version, notes: 'x' }),
        await post('acct', posted),
        await api('acct', 'post', `/invoices/${inv.id}/cancel`, { version: posted.version }),
      ]) {
        expect(res.status).toBe(409);
        expect(code(res)).toBe('INVALID_STATUS');
      }
      await expect(
        t.ownerDb('invoices').where({ id: inv.id }).update({ notes: 'tampered' }),
      ).rejects.toThrow(/cannot be changed/);
      await expect(
        t.ownerDb('invoices').where({ id: inv.id }).update({ status: 'draft' }),
      ).rejects.toThrow(/cannot be changed/);
    });

    it('converts a foreign-currency invoice with the rate, rounding difference included', async () => {
      const so = await salesOrder('a', [{ quantity: '2', unitPrice: '100.05', taxRate: '18' }], {
        currency: 'USD',
        baseRate: '280',
      });
      const inv = ok(await invoice('acct', so), 201);
      expect(inv.totals).toMatchObject({ net: '200.10', tax: '36.02', grandTotal: '236.12' });
      const noRate = await post('acct', inv);
      expect(noRate.status).toBe(400);
      expect(code(noRate)).toBe('BASE_RATE_REQUIRED');
      const posted = ok(await post('acct', inv, { baseRate: '280.125' }));
      expect(posted).toMatchObject({
        currency: 'USD',
        baseCurrency: 'PKR',
        baseRate: '280.125000',
        baseTotals: { net: '56053.01', tax: '10090.10', grandTotal: '66143.12' },
      });
      expect(await journalOf(posted.journalEntryId)).toEqual({
        receivable: ['66143.12', '0.00'],
        sales: ['0.00', '56053.01'],
        sales_tax_payable: ['0.00', '10090.10'],
        rounding: ['0.00', '0.01'],
      });
    });

    it('moves the order to invoiced once posted invoices cover it', async () => {
      const so = await salesOrder('a', [{ quantity: '2' }]);
      const a = ok(await invoice('acct', so, [[0, '1']]), 201);
      ok(await post('acct', a));
      expect((await orderRow(so.id)).status).toBe('confirmed');
      const b = ok(await invoice('acct', so), 201);
      expect((await orderRow(so.id)).status).toBe('confirmed');
      ok(await post('acct', b));
      const row = await orderRow(so.id);
      expect(row).toMatchObject({ status: 'invoiced', version: so.version + 1 });
      const audits = await t
        .ownerDb('audit_log')
        .where({ entity_id: so.id, action: 'sales_order.status_changed' });
      expect(audits.map((x) => x.new_values)).toEqual([
        expect.objectContaining({ status: 'invoiced', cause: 'invoice' }),
      ]);
      expect(code(await invoice('acct', so))).toBe('NOTHING_TO_INVOICE');
    });

    it('cancels drafts only, and refuses posting into a locked period', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const inv = ok(await invoice('acct', so), 201);
      const dated = ok(
        await api('acct', 'patch', `/invoices/${inv.id}`, {
          version: inv.version,
          invoiceDate: '2026-01-15',
        }),
      );
      const jan = ok(await api('a', 'post', '/fiscal-periods/lock', { year: 2025, periodNo: 7 }));
      expect(jan.startDate).toBe('2026-01-01');
      try {
        const res = await post('acct', dated);
        expect(res.status).toBe(409);
        expect(code(res)).toBe('PERIOD_LOCKED');
        expect((await t.ownerDb('invoices').where({ id: inv.id }).first()).status).toBe('draft');
      } finally {
        ok(await api('a', 'post', `/fiscal-periods/${jan.id}/unlock`, {}));
      }
      const cancelled = ok(
        await api('acct', 'post', `/invoices/${inv.id}/cancel`, {
          version: dated.version,
          reason: 'Wrong customer',
        }),
      );
      expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong customer' });
      const res = await post('acct', cancelled);
      expect(code(res)).toBe('INVALID_STATUS');
    });
  });

  describe('review fixes', () => {
    it('splits 1 + 1 + 1 of 200.00 for 3 exactly, on invoices and credit notes', async () => {
      // 0.3 x 666.67 = 200.00 for the line; pieces of 0.1 each.
      const lines = [{ quantity: '0.3', unitPrice: '666.67', taxRate: '0' }];
      const so = await salesOrder('a', lines);
      expect(so.lines[0].amounts.gross).toBe('200.00');
      const parts = [];
      for (let i = 0; i < 3; i += 1) {
        const inv = ok(await invoice('acct', so, [[0, '0.1']]), 201);
        parts.push(inv.lines[0].amounts.gross);
      }
      expect(parts).toEqual(['66.67', '66.67', '66.66']);

      const so3 = await salesOrder('a', lines);
      const inv = ok(await post('acct', ok(await invoice('acct', so3), 201)));
      const make = async () =>
        ok(
          await api('acct', 'post', '/credit-notes', {
            invoiceId: inv.id,
            lines: [{ invoiceLineId: inv.lines[0].id, quantity: '0.1' }],
            reason: 'Returned',
          }),
          201,
        );
      // Three drafts made up front: each is worked out again when it posts.
      const drafts = [await make(), await make(), await make()];
      expect(drafts.map((d) => d.totals.grandTotal)).toEqual(['66.67', '66.67', '66.67']);
      const credited = [];
      for (const d of drafts) {
        const p = ok(await api('acct', 'post', `/credit-notes/${d.id}/post`, { version: 1 }));
        credited.push(p.totals.grandTotal);
      }
      expect(credited).toEqual(['66.67', '66.67', '66.66']);
      expect(ok(await api('acct', 'get', `/invoices/${inv.id}`)).openAmount).toBe('0.00');
    });

    it('invoice journals cannot be reversed; posted documents take no new lines', async () => {
      const so = await salesOrder('a', [{ quantity: '2' }]);
      const inv = ok(await post('acct', ok(await invoice('acct', so), 201)));
      const rev = await api('a', 'post', `/journals/${inv.journalEntryId}/reverse`, {});
      expect(rev.status).toBe(409);
      expect(code(rev)).toBe('USE_CREDIT_NOTE');
      await expect(
        t.ownerDb('journal_entries').where({ id: inv.journalEntryId }).update({
          status: 'reversed',
          reversed_by_id: inv.journalEntryId,
          reversed_at: new Date(),
        }),
      ).rejects.toThrow(/cannot be changed/);
      const line = await t.ownerDb('invoice_lines').where({ invoice_id: inv.id }).first();
      const copy = { ...line };
      delete copy.id;
      await expect(
        t.ownerDb('invoice_lines').insert({ ...copy, position: 99, credited_quantity: 0 }),
      ).rejects.toThrow(/draft/);
      await t.ownerDb('invoice_lines').where({ id: line.id }).update({ credited_quantity: 1 });
      await expect(
        t.ownerDb('invoice_lines').where({ id: line.id }).update({ credited_quantity: 0 }),
      ).rejects.toThrow(/only gain/);
      await expect(
        t.ownerDb('invoice_lines').where({ id: line.id }).update({ quantity: 5 }),
      ).rejects.toThrow(/only gain/);
    });

    it('tax lines add up to the journal tax in the base currency', async () => {
      // Two rates, each rounding the same way: 3 x 0.05 at 18% and 5% with rate 0.5.
      const so = await salesOrder(
        'a',
        [
          { quantity: '1', unitPrice: '0.17', taxRate: '18' },
          { quantity: '1', unitPrice: '0.10', taxRate: '5' },
        ],
        { currency: 'USD', baseRate: '1' },
      );
      const inv = ok(await post('acct', ok(await invoice('acct', so), 201), { baseRate: '0.5' }));
      const j = await journalOf(inv.journalEntryId);
      const sum = (k) => inv.taxLines.reduce((a, l) => a + Math.round(Number(l[k]) * 100), 0) / 100;
      expect(sum('baseTax').toFixed(2)).toBe(j.sales_tax_payable[1]);
      expect(sum('baseTaxable').toFixed(2)).toBe(j.sales[1]);
    });

    it('company base currency and year start are fixed once the books have postings', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      ok(await post('acct', ok(await invoice('acct', so), 201)));
      const current = ok(await api('a', 'get', '/settings/company'));
      for (const change of [{ baseCurrency: 'USD' }, { fiscalYearStartMonth: 1 }]) {
        const res = await api('a', 'put', '/settings/company', { ...current, ...change });
        expect(res.status).toBe(409);
        expect(code(res)).toBe('ACCOUNTING_STARTED');
      }
      ok(
        await api('a', 'put', '/settings/company', {
          ...current,
          brandName: 'Inv Alpha',
          city: 'Multan',
        }),
      );
    });

    it('refuses dates outside 2000-2100', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const res = await api('acct', 'post', '/invoices', {
        salesOrderId: so.id,
        invoiceDate: '2101-01-01',
      });
      expect(res.status).toBe(400);
    });
  });

  describe('credit notes', () => {
    it('credits up to the invoiced quantity, posts the reverse journal and lowers the open amount', async () => {
      const so = await salesOrder('a', [{ quantity: '3', taxRate: '18' }]);
      const draft = ok(await invoice('acct', so), 201);
      const early = await api('acct', 'post', '/credit-notes', {
        invoiceId: draft.id,
        lines: [{ invoiceLineId: draft.lines[0].id, quantity: '1' }],
        reason: 'Returned',
      });
      expect(code(early)).toBe('INVOICE_NOT_POSTED');
      const inv = ok(await post('acct', draft));
      const line = inv.lines[0].id;
      const tooMuch = await api('acct', 'post', '/credit-notes', {
        invoiceId: inv.id,
        lines: [{ invoiceLineId: line, quantity: '4' }],
        reason: 'Returned',
      });
      expect(code(tooMuch)).toBe('OVER_CREDITED');

      const cn = ok(
        await api('acct', 'post', '/credit-notes', {
          invoiceId: inv.id,
          lines: [{ invoiceLineId: line, quantity: '1' }],
          reason: 'One unit damaged',
        }),
        201,
      );
      expect(cn).toMatchObject({
        status: 'draft',
        invoiceNumber: inv.number,
        totals: { net: '100.00', tax: '18.00', grandTotal: '118.00' },
      });
      expect(cn.number).toMatch(/^CN-/);
      // Two drafts for 2 each: the second post finds only 0 left after the first.
      const cn2 = ok(
        await api('acct', 'post', '/credit-notes', {
          invoiceId: inv.id,
          lines: [{ invoiceLineId: line, quantity: '2' }],
          reason: 'Rest returned',
        }),
        201,
      );
      const cn3 = ok(
        await api('acct', 'post', '/credit-notes', {
          invoiceId: inv.id,
          lines: [{ invoiceLineId: line, quantity: '1' }],
          reason: 'Duplicate claim',
        }),
        201,
      );
      const posted = ok(await api('acct', 'post', `/credit-notes/${cn.id}/post`, { version: 1 }));
      expect(posted).toMatchObject({
        status: 'posted',
        baseTotals: { net: '100.00', tax: '18.00', grandTotal: '118.00' },
      });
      expect(await journalOf(posted.journalEntryId)).toEqual({
        sales_returns: ['100.00', '0.00'],
        sales_tax_payable: ['18.00', '0.00'],
        receivable: ['0.00', '118.00'],
      });
      expect(posted.taxLines).toEqual([
        {
          taxRate: '18.00',
          taxable: '100.00',
          tax: '18.00',
          baseTaxable: '100.00',
          baseTax: '18.00',
        },
      ]);
      ok(await api('acct', 'post', `/credit-notes/${cn2.id}/post`, { version: 1 }));
      const over = await api('acct', 'post', `/credit-notes/${cn3.id}/post`, { version: 1 });
      expect(over.status).toBe(409);
      expect(code(over)).toBe('OVER_CREDITED');
      const again = await api('acct', 'post', `/credit-notes/${cn.id}/post`, { version: 2 });
      expect(code(again)).toBe('INVALID_STATUS');

      const after = ok(await api('acct', 'get', `/invoices/${inv.id}`));
      expect(after).toMatchObject({ creditedTotal: '354.00', openAmount: '0.00' });
      expect(after.lines[0].creditedQuantity).toBe('3.000');
      expect(after.creditNotes.map((c) => c.status)).toEqual(['posted', 'posted', 'draft']);
      const kinds = await t
        .ownerDb('document_tax_lines')
        .where({ tenant_id: company.a })
        .whereIn('credit_note_id', [cn.id, cn2.id])
        .pluck('kind');
      expect(kinds).toEqual(['credit_note', 'credit_note']);
      const list = ok(await api('acct', 'get', `/credit-notes?invoiceId=${inv.id}`));
      expect(list).toHaveLength(3);
    });

    it('credits a foreign-currency invoice at the invoice rate', async () => {
      const so = await salesOrder('a', [{ quantity: '2', unitPrice: '10.15', taxRate: '18' }], {
        currency: 'USD',
        baseRate: '280',
      });
      const inv = ok(
        await post('acct', ok(await invoice('acct', so), 201), { baseRate: '280.125' }),
      );
      const cn = ok(
        await api('acct', 'post', '/credit-notes', {
          invoiceId: inv.id,
          lines: [{ invoiceLineId: inv.lines[0].id, quantity: '2' }],
          reason: 'Returned',
        }),
        201,
      );
      const posted = ok(await api('acct', 'post', `/credit-notes/${cn.id}/post`, { version: 1 }));
      // 20.30 / 3.65 / 23.95 USD x 280.125: 5686.54 + 1022.46 = 6709.00 vs 6708.99 receivable.
      expect(posted.baseTotals).toEqual({ net: '5686.54', tax: '1022.46', grandTotal: '6708.99' });
      expect(await journalOf(posted.journalEntryId)).toEqual({
        sales_returns: ['5686.54', '0.00'],
        sales_tax_payable: ['1022.46', '0.00'],
        receivable: ['0.00', '6708.99'],
        rounding: ['0.00', '0.01'],
      });
    });
  });

  describe('print', () => {
    it('prints posted invoices only, with company and the invoice template', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const inv = ok(await invoice('acct', so), 201);
      const draft = await api('acct', 'get', `/invoices/${inv.id}/print`);
      expect(draft.status).toBe(409);
      expect(code(draft)).toBe('NOT_PRINTABLE');
      ok(await post('acct', inv));
      const data = ok(await api('acct', 'get', `/invoices/${inv.id}/print`));
      expect(data.company).toBeTruthy();
      expect(data.template).toBeTruthy();
      expect(data.invoice).toMatchObject({ id: inv.id, status: 'posted' });
      expect((await api('sales', 'get', `/invoices/${inv.id}/print`)).status).toBe(403);
      expect((await api('b', 'get', `/invoices/${inv.id}/print`)).status).toBe(404);
    });
  });

  describe('access', () => {
    it('needs finance.invoice permissions: sales executives and managers get 403', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const inv = ok(await invoice('acct', so), 201);
      for (const res of [
        await invoice('sales', so),
        await api('sales', 'get', '/invoices'),
        await post('sales', inv),
        await invoice('smgr', so),
        await post('smgr', inv),
        await api('smgr', 'post', '/credit-notes', {
          invoiceId: inv.id,
          lines: [{ invoiceLineId: inv.lines[0].id, quantity: '1' }],
          reason: 'Returned',
        }),
      ]) {
        expect(res.status).toBe(403);
      }
      expect((await api('smgr', 'get', `/invoices/${inv.id}`)).status).toBe(403);
      expect((await api('smgr', 'get', '/credit-notes')).status).toBe(403);
      expect((await api('acct', 'get', `/invoices/${inv.id}`)).status).toBe(200);
    });

    it('needs the finance package feature', async () => {
      for (const p of ['/invoices', '/credit-notes']) {
        const res = await api('free', 'get', p);
        expect(res.status).toBe(403);
        expect(code(res)).toBe('FEATURE_NOT_IN_PACKAGE');
      }
    });

    it('a suspended company can read but not write', async () => {
      const so = await salesOrder('a', [{ quantity: '1' }]);
      const inv = ok(await invoice('acct', so), 201);
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        expect((await api('acct', 'get', '/invoices')).status).toBe(200);
        expect((await api('acct', 'get', `/invoices/${inv.id}`)).status).toBe(200);
        for (const res of [
          await invoice('acct', so),
          await post('acct', inv),
          await api('acct', 'post', `/invoices/${inv.id}/cancel`, { version: inv.version }),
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
      const so = await salesOrder('a', [{ quantity: '2' }]);
      const inv = ok(await post('acct', ok(await invoice('acct', so, [[0, '1']]), 201)));
      expect((await api('b', 'get', `/invoices/${inv.id}`)).status).toBe(404);
      expect((await invoice('b', so)).status).toBe(404);
      expect((await post('b', inv)).status).toBe(404);
      const cn = await api('b', 'post', '/credit-notes', {
        invoiceId: inv.id,
        lines: [{ invoiceLineId: inv.lines[0].id, quantity: '1' }],
        reason: 'Cross company',
      });
      expect(cn.status).toBe(404);
      const list = (await api('b', 'get', '/invoices')).body;
      expect(list.data.find((x) => x.id === inv.id)).toBeUndefined();
      const soB = await salesOrder('b', [{ quantity: '1' }]);
      const invB = ok(await invoice('b', soB), 201);
      expect((await api('acct', 'get', `/invoices/${invB.id}`)).status).toBe(404);
      const crossLine = await api('acct', 'post', '/invoices', {
        salesOrderId: so.id,
        lines: [{ salesOrderLineId: soB.lines[0].id, quantity: '1' }],
      });
      expect(code(crossLine)).toBe('LINE_NOT_FOUND');
    });

    it('audits create, edit, post, cancel and credit notes', async () => {
      const so = await salesOrder('a', [{ quantity: '2' }]);
      const inv = ok(await invoice('acct', so, [[0, '1']]), 201);
      const posted = ok(await post('acct', inv));
      const other = ok(await invoice('acct', so), 201);
      const edited = ok(
        await api('acct', 'patch', `/invoices/${other.id}`, { version: 1, notes: 'Hold' }),
      );
      ok(await api('acct', 'post', `/invoices/${other.id}/cancel`, { version: edited.version }));
      const cn = ok(
        await api('acct', 'post', '/credit-notes', {
          invoiceId: posted.id,
          lines: [{ invoiceLineId: posted.lines[0].id, quantity: '1' }],
          reason: 'Returned',
        }),
        201,
      );
      ok(await api('acct', 'post', `/credit-notes/${cn.id}/post`, { version: 1 }));
      const actions = await t
        .ownerDb('audit_log')
        .whereIn('entity_id', [inv.id, other.id, cn.id])
        .orderBy('created_at')
        .pluck('action');
      expect(actions).toEqual([
        'invoice.created',
        'invoice.posted',
        'invoice.created',
        'invoice.updated',
        'invoice.cancelled',
        'credit_note.created',
        'credit_note.posted',
      ]);
      const postedAudit = await t
        .ownerDb('audit_log')
        .where({ entity_id: inv.id, action: 'invoice.posted' })
        .first();
      expect(postedAudit).toMatchObject({ actor_user_id: id.acct, tenant_id: company.a });
    });
  });
});
