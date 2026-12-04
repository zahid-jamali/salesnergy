// Goal 18 over HTTP against real Postgres: delivery notes from confirmed sales orders, stock and serial
// numbers, proof of delivery with a private file, cancellation, returns, sales order status sync,
// package feature, suspension, permissions, tenant isolation, audit and validation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

/** YYYY-MM-DD in Pakistan, `days` from today. */
const karachiDate = (days = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(
    new Date(Date.now() + days * 86400000),
  );
const TODAY = karachiDate();
const YESTERDAY = karachiDate(-1);

describe.skipIf(!hasAdminUrl)('delivery notes (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let storageDir;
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

  /** A catalog product of `who`'s company with `stock` on hand and optional in-stock serials. */
  async function product(who, stock = '0', serials = []) {
    n += 1;
    const [p] = await t
      .ownerDb('products')
      .insert({ tenant_id: company[who], name: `Product ${n}`, sale_price: '100', currency: 'PKR' })
      .returning('id');
    if (stock !== '0') {
      await t.ownerDb('stock_movements').insert({
        tenant_id: company[who],
        product_id: p.id,
        movement_type: 'receipt',
        quantity_delta: stock,
      });
    }
    for (const serial of serials) {
      await t
        .ownerDb('stock_serials')
        .insert({ tenant_id: company[who], product_id: p.id, serial_number: serial });
    }
    return p.id;
  }

  /**
   * A sales order of `who` made from an accepted quotation with the given lines; confirmed unless
   * `draft` is set.
   * @param {string} who @param {Array<{ productId?: string, quantity: string }>} lines
   */
  async function salesOrder(who, lines, { draft = false } = {}) {
    n += 1;
    const deal = ok(
      await api(who, 'post', '/deals', { title: `Deal ${n}`, customerId: cust[who].id }),
      201,
    );
    const q = ok(await api(who, 'post', '/quotations', { dealId: deal.id, currency: 'PKR' }), 201);
    ok(
      await api(who, 'put', `/quotations/${q.id}/versions/${q.latestVersion}`, {
        lockVersion: q.current.lockVersion,
        currency: 'PKR',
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
              unitPrice: '100.00',
              currency: 'PKR',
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
    return ok(await api(who, 'post', `/sales-orders/${so.id}/confirm`, { version: so.version }));
  }

  const createNote = (who, so, lines, extra = {}) =>
    api(who, 'post', '/delivery-notes', {
      salesOrderId: so.id,
      deliveryDate: TODAY,
      lines: lines.map(([index, quantity, serialNumbers]) => ({
        salesOrderLineId: so.lines[index].id,
        quantity,
        ...(serialNumbers ? { serialNumbers } : {}),
      })),
      ...extra,
    });

  const deliverNote = (who, dn, extra = {}) =>
    api(who, 'post', `/delivery-notes/${dn.id}/deliver`, {
      version: dn.version,
      receiverName: 'Kashif Ali',
      receiverPhone: '+923001234567',
      ...extra,
    });

  const onHand = async (productId) =>
    (
      await t
        .ownerDb('stock_movements')
        .where({ product_id: productId })
        .first(t.ownerDb.raw('coalesce(sum(quantity_delta), 0)::numeric(18,3)::text as q'))
    ).q;

  const orderRow = (soId) => t.ownerDb('sales_orders').where({ id: soId }).first();
  const serialStatus = async (productId, serial) =>
    (
      await t
        .ownerDb('stock_serials')
        .where({ product_id: productId, serial_number: serial })
        .first('status')
    ).status;

  const upload = (who, fields = {}) => {
    let r = request(app).post('/api/v1/files/upload').set(bearer(token[who]));
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', PNG, 'proof.png');
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-dn-test-'));
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'delivery-int-access-secret-123',
      JWT_REFRESH_SECRET: 'delivery-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
      STORAGE_PATH: storageDir,
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-dn-a@example.com', '+923001113301', 'DN Alpha Pvt Ltd');
    await newCompany('b', 'owner-dn-b@example.com', '+923001113302', 'DN Beta Pvt Ltd');
    await newCompany('free', 'owner-dn-f@example.com', '+923001113303', 'DN Free Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    for (const key of ['a', 'b']) {
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company[key] })
        .update({
          custom_limits: { maxUsers: 10 },
          custom_features: { operations: true, multiBrandQuotations: true },
        });
    }
    await member('ops', 'ops-dn@example.com', 'operations_executive');
    await member('acct', 'acct-dn@example.com', 'accountant');
    await member('sales', 'sales-dn@example.com', 'sales_executive');
    for (const who of ['a', 'b']) {
      cust[who] = ok(
        await api(who, 'post', '/customers', {
          name: `Delivery Customer ${who}`,
          allowDuplicate: true,
        }),
        201,
      );
    }
  }, 120000);

  afterAll(async () => {
    await t?.cleanup?.();
    if (storageDir) fs.rmSync(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('create', () => {
    it('delivers part then the rest, moves stock and the order status, with numbers', async () => {
      const p = await product('a', '3');
      const so = await salesOrder('a', [{ productId: p, quantity: '3' }]);
      const dn1 = ok(await createNote('ops', so, [[0, '2']], { driverName: 'Tariq' }), 201);
      expect(dn1).toMatchObject({ status: 'dispatched', driverName: 'Tariq', version: 1 });
      expect(dn1.number).toMatch(/^DN-\d{4}-\d{4}$/);
      expect(dn1.lines[0]).toMatchObject({ quantity: '2.000', returnedQuantity: '0.000' });
      expect(await onHand(p)).toBe('1.000');
      let row = await orderRow(so.id);
      expect(row).toMatchObject({ status: 'partially_delivered', version: so.version + 1 });

      const over = await createNote('ops', so, [[0, '2']]);
      expect(over.status).toBe(400);
      expect(code(over)).toBe('OVER_DELIVERY');

      ok(await createNote('ops', so, [[0, '1']]), 201);
      row = await orderRow(so.id);
      expect(row).toMatchObject({ status: 'delivered', version: so.version + 2 });
      expect(await onHand(p)).toBe('0.000');
      const audits = await t
        .ownerDb('audit_log')
        .where({ entity_id: so.id, action: 'sales_order.status_changed' })
        .orderBy('created_at');
      expect(audits.map((a) => a.new_values.status)).toEqual(['partially_delivered', 'delivered']);
    });

    it('refuses more than is in stock (stock never goes below zero)', async () => {
      const p = await product('a', '1');
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      const res = await createNote('ops', so, [[0, '2']]);
      expect(res.status).toBe(409);
      expect(code(res)).toBe('NOT_ENOUGH_STOCK');
      expect(await onHand(p)).toBe('1.000');
      expect(await t.ownerDb('delivery_notes').where({ sales_order_id: so.id })).toHaveLength(0);
    });

    it('two parallel deliveries of one order cannot over-deliver', async () => {
      const p = await product('a', '10');
      const so = await salesOrder('a', [{ productId: p, quantity: '3' }]);
      const results = await Promise.all([
        createNote('ops', so, [[0, '2']]),
        createNote('a', so, [[0, '2']]),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
      expect(await onHand(p)).toBe('8.000');
    });

    it('refuses orders in the wrong state', async () => {
      const p = await product('a', '10');
      const draft = await salesOrder('a', [{ productId: p, quantity: '1' }], { draft: true });
      expect(code(await createNote('ops', draft, [[0, '1']]))).toBe('INVALID_STATE');

      const full = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      ok(await createNote('ops', full, [[0, '1']]), 201);
      const delivered = await createNote('ops', full, [[0, '1']]);
      expect(delivered.status).toBe(409);
      expect(code(delivered)).toBe('INVALID_STATE');

      const cancelled = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      await t
        .ownerDb('sales_orders')
        .where({ id: cancelled.id })
        .update({ status: 'cancelled', cancelled_at: new Date(), cancel_reason: 'Test' });
      const res = await createNote('ops', cancelled, [[0, '1']]);
      expect(res.status).toBe(409);
      expect(code(res)).toBe('INVALID_STATE');
    });

    it('delivers an order invoiced before delivery and keeps it invoiced', async () => {
      const p = await product('a', '10');
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      await t.ownerDb('sales_orders').where({ id: so.id }).update({ status: 'invoiced' });
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);
      expect((await orderRow(so.id)).status).toBe('invoiced');
      ok(await deliverNote('ops', dn));
      ok(await createNote('ops', so, [[0, '1']]), 201);
      expect((await orderRow(so.id)).status).toBe('invoiced');
      const over = await createNote('ops', so, [[0, '1']]);
      expect(code(over)).toBe('OVER_DELIVERY');
      ok(
        await api('ops', 'post', `/delivery-notes/${dn.id}/returns`, {
          returnDate: TODAY,
          reason: 'Damaged',
          lines: [{ deliveryNoteLineId: dn.lines[0].id, quantity: '1' }],
        }),
        201,
      );
      expect((await orderRow(so.id)).status).toBe('invoiced');
    });

    it('validates input: dates, lines and quantities', async () => {
      const p = await product('a', '10');
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      const future = await createNote('ops', so, [[0, '1']], { deliveryDate: karachiDate(2) });
      expect(future.status).toBe(400);
      expect(code(future)).toBe('DATE_IN_FUTURE');
      const repeated = await createNote('ops', so, [
        [0, '1'],
        [0, '1'],
      ]);
      expect(repeated.status).toBe(400);
      for (const quantity of ['0', '-1', '1.2345', 2]) {
        expect((await createNote('ops', so, [[0, quantity]])).status).toBe(400);
      }
      const otherLine = await api('ops', 'post', '/delivery-notes', {
        salesOrderId: so.id,
        deliveryDate: TODAY,
        lines: [{ salesOrderLineId: '00000000-0000-4000-8000-000000000000', quantity: '1' }],
      });
      expect(code(otherLine)).toBe('INVALID_LINE');
      expect((await api('ops', 'get', '/delivery-notes/not-a-uuid')).status).toBe(400);
      expect(await onHand(p)).toBe('10.000');
    });
  });

  describe('serial numbers', () => {
    it('needs exactly one in-stock serial of the product for each unit', async () => {
      const p = await product('a', '3', ['SN-A1', 'SN-A2', 'SN-A3']);
      const other = await product('a', '1', ['SN-OTHER']);
      const plain = await product('a', '5');
      const so = await salesOrder('a', [
        { productId: p, quantity: '3' },
        { productId: plain, quantity: '1' },
      ]);

      expect(code(await createNote('ops', so, [[0, '1']]))).toBe('SERIAL_COUNT_MISMATCH');
      expect(code(await createNote('ops', so, [[0, '1', ['SN-A1', 'SN-A2']]]))).toBe(
        'SERIAL_COUNT_MISMATCH',
      );
      expect(code(await createNote('ops', so, [[0, '1', ['SN-OTHER']]]))).toBe(
        'SERIAL_NOT_AVAILABLE',
      );
      expect(code(await createNote('ops', so, [[1, '1', ['X-1']]]))).toBe('SERIALS_NOT_TRACKED');
      expect(code(await createNote('ops', so, [[0, '2', ['SN-A1', ' sn-a1 ']]]))).toBe(
        'VALIDATION_FAILED',
      );

      // Trimmed and matched in capitals.
      const dn = ok(await createNote('ops', so, [[0, '1', [' sn-a1 ']]]), 201);
      expect(dn.lines[0].serials).toEqual([{ serialNumber: 'SN-A1', returned: false }]);
      expect(await serialStatus(p, 'SN-A1')).toBe('delivered');
      expect(await serialStatus(other, 'SN-OTHER')).toBe('in_stock');

      const again = await createNote('ops', so, [[0, '1', ['SN-A1']]]);
      expect(again.status).toBe(409);
      expect(code(again)).toBe('SERIAL_NOT_AVAILABLE');
    });

    it('the same serial in two parallel notes is delivered only once', async () => {
      const p = await product('a', '2', ['SN-P1', 'SN-P2']);
      const so1 = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const so2 = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const results = await Promise.all([
        createNote('ops', so1, [[0, '1', ['SN-P1']]]),
        createNote('a', so2, [[0, '1', ['SN-P1']]]),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(code(results.find((r) => r.status === 409))).toBe('SERIAL_NOT_AVAILABLE');
      expect(
        await t.ownerDb('delivery_note_serials').where({ serial_number: 'SN-P1' }),
      ).toHaveLength(1);
      expect(await onHand(p)).toBe('1.000');
    });
  });

  describe('proof of delivery', () => {
    /** A dispatched note of company A. */
    async function dispatched() {
      const p = await product('a', '5');
      const so = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      return ok(await createNote('ops', so, [[0, '1']]), 201);
    }

    it('records the receiver; stale versions and repeated deliveries are refused', async () => {
      const dn = await dispatched();
      const stale = await deliverNote('ops', { ...dn, version: 9 });
      expect(stale.status).toBe(409);
      expect(code(stale)).toBe('VERSION_CONFLICT');
      expect((await deliverNote('ops', dn, { receiverName: ' ' })).status).toBe(400);

      const done = ok(await deliverNote('ops', dn, { proofNotes: 'Signed copy kept' }));
      expect(done).toMatchObject({
        status: 'delivered',
        receiverName: 'Kashif Ali',
        receiverPhone: '+923001234567',
        proofNotes: 'Signed copy kept',
        version: 2,
      });
      expect(done.deliveredAt).toBeTruthy();
      expect(code(await deliverNote('ops', done))).toBe('INVALID_STATE');

      const a = await t
        .ownerDb('audit_log')
        .where({ entity_id: dn.id, action: 'delivery_note.delivered' })
        .first();
      expect(a.new_values).toMatchObject({
        status: 'delivered',
        receiverRecorded: true,
        receiverPhoneRecorded: true,
        proofFileId: null,
      });
      expect(JSON.stringify(a.new_values)).not.toContain('Kashif');

      // The list leaves out receiver details; the detail has them.
      const list = ok(await api('ops', 'get', `/delivery-notes?salesOrderId=${dn.salesOrderId}`));
      expect(list[0].id).toBe(dn.id);
      expect(list[0]).not.toHaveProperty('receiverName');
      expect(list[0]).not.toHaveProperty('receiverPhone');
    });

    it('links an uploaded file as private proof, seen by delivery viewers only', async () => {
      const dn = await dispatched();
      const up = await upload('a', {
        module: 'delivery_note',
        recordId: dn.id,
        visibility: 'private',
      });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const fileId = up.body.file.id;
      const done = ok(await deliverNote('a', dn, { proofFileId: fileId }));
      expect(done).toMatchObject({ proofFileId: fileId, proofFileName: 'proof.png' });

      const row = await t.ownerDb('tenant_files').where({ id: fileId }).first();
      expect(row).toMatchObject({
        module: 'delivery_note',
        record_id: dn.id,
        visibility: 'private',
      });
      expect((await api('ops', 'get', `/files/${fileId}`)).status).toBe(200);
      expect((await api('sales', 'get', `/files/${fileId}`)).status).toBe(404);
      expect((await api('b', 'get', `/files/${fileId}`)).status).toBe(404);

      const a = await t
        .ownerDb('audit_log')
        .where({ entity_id: dn.id, action: 'delivery_note.delivered' })
        .first();
      expect(a.new_values.proofFileId).toBe(fileId);

      // The same file cannot prove a second delivery.
      const other = await dispatched();
      const again = await deliverNote('a', other, { proofFileId: fileId });
      expect(again.status).toBe(409);
      expect(code(again)).toBe('FILE_BELONGS_ELSEWHERE');
    });

    it("refuses another user's, a deleted, another record's or another company's file", async () => {
      const dn = await dispatched();
      const opsFile = (await upload('ops')).body.file.id;
      const mine = await deliverNote('a', dn, { proofFileId: opsFile });
      expect(mine.status).toBe(403);

      const deleted = (await upload('a')).body.file.id;
      await t.ownerDb('tenant_files').where({ id: deleted }).update({ deleted_at: new Date() });
      expect((await deliverNote('a', dn, { proofFileId: deleted })).status).toBe(404);

      const dealFile = (await upload('a', { module: 'deal' })).body.file.id;
      const elsewhere = await deliverNote('a', dn, { proofFileId: dealFile });
      expect(elsewhere.status).toBe(409);
      expect(code(elsewhere)).toBe('FILE_BELONGS_ELSEWHERE');

      const bFile = (await upload('b')).body.file.id;
      expect((await deliverNote('a', dn, { proofFileId: bFile })).status).toBe(404);

      const fresh = await t.ownerDb('delivery_notes').where({ id: dn.id }).first();
      expect(fresh).toMatchObject({ status: 'dispatched', version: 1, proof_file_id: null });
      const untouched = await t.ownerDb('tenant_files').where({ id: opsFile }).first();
      expect(untouched.module).toBeNull();
    });
  });

  describe('cancel', () => {
    it('restores stock and serials, and moves the order back to confirmed', async () => {
      const p = await product('a', '2', ['SN-C1', 'SN-C2']);
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      const dn = ok(await createNote('ops', so, [[0, '2', ['SN-C1', 'SN-C2']]]), 201);
      expect((await orderRow(so.id)).status).toBe('delivered');

      const stale = await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, {
        version: 5,
        reason: 'Wrong address',
      });
      expect(code(stale)).toBe('VERSION_CONFLICT');
      expect(
        (await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, { version: 1, reason: 'x' }))
          .status,
      ).toBe(400);

      const before = await orderRow(so.id);
      const cancelled = ok(
        await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, {
          version: 1,
          reason: 'Wrong address',
        }),
      );
      expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong address' });
      expect(await onHand(p)).toBe('2.000');
      expect(await serialStatus(p, 'SN-C1')).toBe('in_stock');
      const after = await orderRow(so.id);
      expect(after).toMatchObject({ status: 'confirmed', version: before.version + 1 });
      const sync = await t
        .ownerDb('audit_log')
        .where({ entity_id: so.id, action: 'sales_order.status_changed' })
        .orderBy('created_at', 'desc')
        .first();
      expect(sync.old_values.status).toBe('delivered');
      expect(sync.new_values.status).toBe('confirmed');
      const a = await t
        .ownerDb('audit_log')
        .where({ entity_id: dn.id, action: 'delivery_note.cancelled' })
        .first();
      expect(a.new_values).toMatchObject({ reason: 'Wrong address', serialCount: 2 });

      // A cancelled note cannot be cancelled, delivered or returned.
      expect(
        code(
          await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, {
            version: 2,
            reason: 'Again',
          }),
        ),
      ).toBe('INVALID_STATE');
      expect(
        code(
          await api('ops', 'post', `/delivery-notes/${dn.id}/returns`, {
            returnDate: TODAY,
            reason: 'Damaged',
            lines: [{ deliveryNoteLineId: dn.lines[0].id, quantity: '1' }],
          }),
        ),
      ).toBe('INVALID_STATE');
      // The serials can go out again.
      ok(await createNote('ops', so, [[0, '1', ['SN-C1']]]), 201);
    });

    it('a delivered note cannot be cancelled', async () => {
      const p = await product('a', '1');
      const so = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);
      const done = ok(await deliverNote('ops', dn));
      const res = await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, {
        version: done.version,
        reason: 'Too late',
      });
      expect(res.status).toBe(409);
      expect(code(res)).toBe('INVALID_STATE');
    });
  });

  describe('returns', () => {
    /** A delivered note with `quantity` units of a product (with serials when given). */
    async function deliveredNote(quantity, serials) {
      const p = await product('a', quantity, serials ?? []);
      const so = await salesOrder('a', [{ productId: p, quantity }]);
      const dn = ok(await createNote('ops', so, [[0, quantity, serials]]), 201);
      const done = ok(await deliverNote('ops', dn));
      return { p, so, dn: done };
    }

    const returnGoods = (dn, lines, extra = {}) =>
      api('ops', 'post', `/delivery-notes/${dn.id}/returns`, {
        returnDate: TODAY,
        reason: 'Damaged box',
        lines,
        ...extra,
      });

    it('refuses a return on a dispatched note', async () => {
      const p = await product('a', '1');
      const so = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);
      const res = await returnGoods(dn, [{ deliveryNoteLineId: dn.lines[0].id, quantity: '1' }]);
      expect(res.status).toBe(409);
      expect(code(res)).toBe('INVALID_STATE');
    });

    it('refuses a repeated line, more than delivered and bad dates', async () => {
      const { p, dn } = await deliveredNote('2');
      const lineId = dn.lines[0].id;
      const repeated = await returnGoods(dn, [
        { deliveryNoteLineId: lineId, quantity: '1' },
        { deliveryNoteLineId: lineId, quantity: '1' },
      ]);
      expect(repeated.status).toBe(400);
      expect(code(await returnGoods(dn, [{ deliveryNoteLineId: lineId, quantity: '3' }]))).toBe(
        'OVER_RETURN',
      );
      expect(
        code(
          await returnGoods(dn, [{ deliveryNoteLineId: lineId, quantity: '1' }], {
            returnDate: karachiDate(2),
          }),
        ),
      ).toBe('DATE_IN_FUTURE');
      expect(
        code(
          await returnGoods(dn, [{ deliveryNoteLineId: lineId, quantity: '1' }], {
            returnDate: YESTERDAY,
          }),
        ),
      ).toBe('RETURN_BEFORE_DELIVERY');
      expect(await onHand(p)).toBe('0.000');
      expect(
        (await t.ownerDb('delivery_note_lines').where({ id: lineId }).first()).returned_quantity,
      ).toBe('0.000');
    });

    it('a full return restores stock and serials and moves the order back', async () => {
      const { p, so, dn } = await deliveredNote('2', ['SN-R1', 'SN-R2']);
      const lineId = dn.lines[0].id;
      expect(code(await returnGoods(dn, [{ deliveryNoteLineId: lineId, quantity: '1' }]))).toBe(
        'SERIAL_COUNT_MISMATCH',
      );
      expect(
        code(
          await returnGoods(dn, [
            { deliveryNoteLineId: lineId, quantity: '1', serialNumbers: ['SN-NOPE'] },
          ]),
        ),
      ).toBe('INVALID_SERIAL');

      const first = ok(
        await returnGoods(dn, [
          { deliveryNoteLineId: lineId, quantity: '1', serialNumbers: ['sn-r1'] },
        ]),
        201,
      );
      expect(first.lines[0].returnedQuantity).toBe('1.000');
      expect(await serialStatus(p, 'SN-R1')).toBe('in_stock');
      expect((await orderRow(so.id)).status).toBe('partially_delivered');
      // A returned serial cannot be returned twice.
      expect(
        code(
          await returnGoods(dn, [
            { deliveryNoteLineId: lineId, quantity: '1', serialNumbers: ['SN-R1'] },
          ]),
        ),
      ).toBe('INVALID_SERIAL');

      const before = await orderRow(so.id);
      ok(
        await returnGoods(dn, [
          { deliveryNoteLineId: lineId, quantity: '1', serialNumbers: ['SN-R2'] },
        ]),
        201,
      );
      expect(await onHand(p)).toBe('2.000');
      expect(await orderRow(so.id)).toMatchObject({
        status: 'confirmed',
        version: before.version + 1,
      });
      const a = await t
        .ownerDb('audit_log')
        .where({ entity_id: dn.id, action: 'delivery_return.created' })
        .orderBy('created_at', 'desc')
        .first();
      expect(a.new_values.lines).toEqual([
        expect.objectContaining({ deliveryNoteLineId: lineId, quantity: '1', serialCount: 1 }),
      ]);
    });

    it('goes back to in fulfilment when a purchase order is linked', async () => {
      const { so, dn } = await deliveredNote('1');
      const [vendor] = await t
        .ownerDb('vendors')
        .insert({ tenant_id: company.a, name: 'Supplier', name_key: `supplier ${so.id}` })
        .returning('id');
      await t.ownerDb('purchase_orders').insert({
        tenant_id: company.a,
        number: `PO-T-${so.number}`,
        vendor_id: vendor.id,
        sales_order_id: so.id,
        status: 'draft',
        currency: 'PKR',
      });
      ok(await returnGoods(dn, [{ deliveryNoteLineId: dn.lines[0].id, quantity: '1' }]), 201);
      expect((await orderRow(so.id)).status).toBe('in_fulfilment');
    });
  });

  describe('access', () => {
    it('needs the operations package feature', async () => {
      const res = await api('free', 'get', '/delivery-notes');
      expect(res.status).toBe(403);
      expect(code(res)).toBe('FEATURE_NOT_IN_PACKAGE');
    });

    it('checks permissions on the server', async () => {
      expect((await api('acct', 'get', '/delivery-notes')).status).toBe(403);
      expect((await api('sales', 'get', '/delivery-notes')).status).toBe(403);
      const p = await product('a', '1');
      const so = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const res = await createNote('sales', so, [[0, '1']]);
      expect(res.status).toBe(403);
      expect(await onHand(p)).toBe('1.000');
      expect((await api('ops', 'get', '/delivery-notes')).status).toBe(200);
    });

    it('a suspended company can read but not write', async () => {
      const p = await product('a', '2');
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        expect((await api('ops', 'get', '/delivery-notes')).status).toBe(200);
        expect((await api('ops', 'get', `/delivery-notes/${dn.id}`)).status).toBe(200);
        for (const res of [
          await createNote('ops', so, [[0, '1']]),
          await deliverNote('ops', dn),
          await api('ops', 'post', `/delivery-notes/${dn.id}/cancel`, {
            version: 1,
            reason: 'Stop now',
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
      const p = await product('a', '2');
      const so = await salesOrder('a', [{ productId: p, quantity: '2' }]);
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);

      expect((await createNote('b', so, [[0, '1']])).status).toBe(404);
      expect((await api('b', 'get', `/delivery-notes/${dn.id}`)).status).toBe(404);
      expect((await deliverNote('b', dn)).status).toBe(404);
      expect(
        (
          await api('b', 'post', `/delivery-notes/${dn.id}/cancel`, {
            version: 1,
            reason: 'Not mine',
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await api('b', 'post', `/delivery-notes/${dn.id}/returns`, {
            returnDate: TODAY,
            reason: 'Not mine',
            lines: [{ deliveryNoteLineId: dn.lines[0].id, quantity: '1' }],
          })
        ).status,
      ).toBe(404);
      const list = ok(await api('b', 'get', '/delivery-notes?search=DN'));
      expect(list.find((x) => x.id === dn.id)).toBeUndefined();
      expect(await t.ownerDb('delivery_notes').where({ id: dn.id }).first()).toMatchObject({
        status: 'dispatched',
        version: 1,
        tenant_id: company.a,
      });
      expect(await onHand(p)).toBe('1.000');
    });

    it('searches literally and writes an audit row with line details', async () => {
      const p = await product('a', '1');
      const so = await salesOrder('a', [{ productId: p, quantity: '1' }]);
      const dn = ok(await createNote('ops', so, [[0, '1']]), 201);
      expect(ok(await api('ops', 'get', '/delivery-notes?search=%25'))).toEqual([]);
      const found = ok(await api('ops', 'get', `/delivery-notes?search=${dn.number}`));
      expect(found.map((x) => x.id)).toEqual([dn.id]);
      const a = await t
        .ownerDb('audit_log')
        .where({ entity_id: dn.id, action: 'delivery_note.created' })
        .first();
      expect(a).toMatchObject({ actor_user_id: id.ops, tenant_id: company.a });
      expect(a.new_values).toMatchObject({
        number: dn.number,
        salesOrderId: so.id,
        lines: [{ salesOrderLineId: so.lines[0].id, productId: p, quantity: '1', serialCount: 0 }],
      });
    });
  });
});
