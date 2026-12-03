// Goal 17 over HTTP against real Postgres: vendors, purchase orders (approval limit, self-approval,
// sales order link), goods receipts with serials, stock adjustments and stock locks, package feature,
// suspension, permissions, tenant isolation, audit and literal search.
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
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const code = (res) => res.body.error?.code;
/** A PO line with simple defaults. */
const L = (o = {}) => ({
  description: 'Item',
  quantity: '1',
  unitCost: '100.00',
  taxRate: '0',
  ...o,
});

describe.skipIf(!hasAdminUrl)('operations: vendors, POs, GRNs and stock (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  let codeA;
  let n = 0;

  const api = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(bearer(token[who])).send(body);
  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body.data;
  };
  const login = (identifier) =>
    request(app).post('/api/v1/auth/login').send({ companyCode: codeA, identifier, password: PW });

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

  /** A role of company A with exactly these grants (test setup only). */
  async function customRole(name, grants) {
    const [r] = await t
      .ownerDb('roles')
      .insert({ tenant_id: company.a, name, description: name })
      .returning('id');
    await t.ownerDb('role_permissions').insert(
      grants.map(([key, scope]) => ({
        tenant_id: company.a,
        role_id: r.id,
        permission_key: key,
        effect: 'allow',
        scope: scope ?? null,
      })),
    );
    return r.id;
  }

  /** Adds an active member of company A with a template role or a role id (test setup only). */
  async function member(key, email, { templateKey, roleId }) {
    const role =
      roleId ??
      (
        await t
          .ownerDb('roles')
          .where({ tenant_id: company.a, template_key: templateKey })
          .first('id')
      ).id;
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
    await t.ownerDb('user_roles').insert({ tenant_id: company.a, user_id: u.id, role_id: role });
    id[key] = u.id;
    const res = await login(email);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    token[key] = res.body.accessToken;
  }

  async function vendor(who = 'opsMgr', extra = {}) {
    n += 1;
    return ok(
      await api(who, 'post', '/vendors', {
        name: `Vendor ${n} Supplies`,
        confirmDuplicate: true,
        ...extra,
      }),
      201,
    );
  }

  async function product(who = 'a', extra = {}) {
    n += 1;
    return ok(
      await api(who, 'post', '/products', {
        sku: `SKU-${n}`,
        name: `Product ${n}`,
        unit: 'pcs',
        salePrice: '150.00',
        costPrice: '100.00',
        currency: 'PKR',
        ...extra,
      }),
      201,
    );
  }

  const createPo = async (who, body) =>
    ok(await api(who, 'post', '/purchase-orders', { currency: 'PKR', ...body }), 201);
  const action = (who, po, name, body = {}) =>
    api(who, 'post', `/purchase-orders/${po.id}/${name}`, { version: po.version, ...body });

  /** Creates a PO as opsExec and takes it to `upTo` (submitted, approved or sent). */
  async function po(body, upTo = 'sent') {
    let p = await createPo('opsExec', body);
    if (upTo === 'draft') return p;
    p = ok(await action('opsExec', p, 'submit'));
    if (upTo === 'submitted') return p;
    p = ok(await action('opsMgr', p, 'approve'));
    if (upTo === 'approved') return p;
    return ok(await action('opsExec', p, 'send'));
  }

  const receive = (who, p, lines, extra = {}) =>
    api(who, 'post', `/purchase-orders/${p.id}/receipts`, {
      version: p.version,
      receivedDate: today(),
      lines,
      ...extra,
    });

  const adjust = (who, productId, quantityDelta, extra = {}) =>
    api(who, 'post', '/stock/adjust', { productId, quantityDelta, notes: 'Stock count', ...extra });

  const onHand = async (who, productId) =>
    (
      await t.ownerDb('stock_movements').where({ product_id: productId }).sum('quantity_delta as s')
    )[0].s ?? '0';

  /** A sales order of `who`, made from a new accepted quotation, in `status` (draft, confirmed or cancelled). */
  async function salesOrder(who, status = 'confirmed') {
    n += 1;
    const c = ok(
      await api(who, 'post', '/customers', { name: `Ops Customer ${n}`, allowDuplicate: true }),
      201,
    );
    const d = ok(await api(who, 'post', '/deals', { title: `Deal ${n}`, customerId: c.id }), 201);
    const q = ok(await api(who, 'post', '/quotations', { dealId: d.id, currency: 'PKR' }), 201);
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
            lines: [{ description: 'Router', quantity: '2', unitPrice: '500.00', currency: 'PKR' }],
          },
        ],
      }),
    );
    for (const step of ['submit', 'send'])
      ok(await api(who, 'post', `/quotations/${q.id}/${step}`));
    ok(await api(who, 'post', `/quotations/${q.id}/accept`, { selectedSectionIds: [] }));
    let o = ok(await api(who, 'post', '/sales-orders', { quotationId: q.id }), 201);
    if (status === 'confirmed') {
      o = ok(await api(who, 'post', `/sales-orders/${o.id}/confirm`, { version: o.version }));
    } else if (status === 'cancelled') {
      o = ok(
        await api(who, 'post', `/sales-orders/${o.id}/cancel`, {
          version: o.version,
          reason: 'Stop',
        }),
      );
    }
    return o;
  }

  const orderRow = (orderId) => t.ownerDb('sales_orders').where({ id: orderId }).first();
  const auditRows = (entityId, action) =>
    t.ownerDb('audit_log').where({ entity_id: entityId, action }).orderBy('created_at');

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'ops-int-access-secret-12345',
      JWT_REFRESH_SECRET: 'ops-int-refresh-secret-54321',
      WEB_APP_URL: 'https://app.example.test',
    });
    const logger = createLogger(config);
    logger.level = 'error';
    app = createApp({
      config,
      logger,
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner-ops-a@example.com', '+923001112201', 'Ops Alpha Pvt Ltd');
    await newCompany('b', 'owner-ops-b@example.com', '+923001112202', 'Ops Beta Pvt Ltd');
    await newCompany('free', 'owner-ops-f@example.com', '+923001112203', 'Ops Free Pvt Ltd');
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.a })
      .update({
        custom_limits: { maxUsers: 20 },
        custom_features: { operations: true, multiBrandQuotations: true },
      });
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.b })
      .update({ custom_features: { operations: true } });
    await member('cm', 'cm@ops.test', { templateKey: 'company_manager' });
    await member('opsMgr', 'opsmgr@ops.test', { templateKey: 'operations_manager' });
    await member('opsMgr2', 'opsmgr2@ops.test', { templateKey: 'operations_manager' });
    await member('opsExec', 'opsexec@ops.test', { templateKey: 'operations_executive' });
    await member('finMgr', 'finmgr@ops.test', { templateKey: 'finance_manager' });
    await member('exec1', 'exec1@ops.test', { templateKey: 'sales_executive' });
    const poBasics = [
      ['ops.vendor.view'],
      ['ops.purchase_order.view'],
      ['ops.purchase_order.manage'],
    ];
    await member('clerk', 'clerk@ops.test', {
      roleId: await customRole('PO clerk', [...poBasics, ['sales.order.view', 'own']]),
    });
    await member('noSo', 'noso@ops.test', {
      roleId: await customRole('PO only', poBasics),
    });
  }, 120000);

  afterAll(async () => {
    await t?.cleanup?.();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('package feature', () => {
    it('refuses every goal 17 route to a company without operations', async () => {
      for (const [method, path] of [
        ['get', '/vendors'],
        ['post', '/vendors'],
        ['get', '/purchase-orders'],
        ['get', '/goods-receipts'],
        ['get', '/stock'],
        ['get', '/stock/serials'],
        ['post', '/stock/adjust'],
        ['get', '/purchase-settings'],
      ]) {
        const res = await api('free', method, path, {});
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(code(res)).toBe('FEATURE_NOT_IN_PACKAGE');
      }
    });
  });

  describe('vendors', () => {
    it('creates, checks duplicates, updates with audit and archives with a version', async () => {
      const v = ok(
        await api('opsMgr', 'post', '/vendors', {
          name: 'MegaTech Distributors',
          ntn: '1234567-8',
          phone: '+923009998877',
          email: 'sales@megatech.pk',
          paymentTermsDays: 30,
        }),
        201,
      );
      const dupNtn = await api('opsMgr', 'post', '/vendors', { name: 'Other', ntn: '1234567-8' });
      expect([dupNtn.status, code(dupNtn)]).toEqual([409, 'NTN_TAKEN']);
      const similar = await api('opsMgr', 'post', '/vendors', { name: 'MegaTech Distributors' });
      expect([similar.status, code(similar)]).toEqual([409, 'DUPLICATE_WARNING']);
      ok(
        await api('opsMgr', 'post', `/vendors/${v.id}/contacts`, {
          fullName: 'Bilal Ahmed',
          isPrimary: true,
        }),
        201,
      );

      const updated = ok(
        await api('opsMgr', 'patch', `/vendors/${v.id}`, {
          version: v.version,
          paymentTermsDays: 45,
          city: 'Karachi',
        }),
      );
      expect(updated.version).toBe(v.version + 1);
      const [row] = await auditRows(v.id, 'vendor.updated');
      expect(row.old_values).toEqual({ paymentTermsDays: 30, city: null });
      expect(row.new_values).toEqual({ paymentTermsDays: 45, city: 'Karachi' });

      const stale = await api('opsMgr', 'post', `/vendors/${v.id}/archive`, { version: v.version });
      expect([stale.status, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
      const noVersion = await api('opsMgr', 'post', `/vendors/${v.id}/archive`, {});
      expect(noVersion.status).toBe(400);
      const archived = ok(
        await api('opsMgr', 'post', `/vendors/${v.id}/archive`, { version: updated.version }),
      );
      expect(archived.status).toBe('archived');
      const edit = await api('opsMgr', 'patch', `/vendors/${v.id}`, {
        version: archived.version,
        city: 'Lahore',
      });
      expect([edit.status, code(edit)]).toEqual([409, 'ARCHIVED']);
      ok(await api('opsMgr', 'post', `/vendors/${v.id}/restore`, { version: archived.version }));
    });

    it('needs ops.vendor.manage to change vendors', async () => {
      expect((await api('exec1', 'post', '/vendors', { name: 'Denied' })).status).toBe(403);
      expect((await api('opsExec', 'post', '/vendors', { name: 'Denied' })).status).toBe(403);
      expect((await api('opsExec', 'get', '/vendors')).status).toBe(200);
    });

    it('matches % and _ in a search literally', async () => {
      const pct = await vendor('opsMgr', { name: '100% Parts House' });
      await vendor('opsMgr', { name: '100 Parts Depot' });
      const res = ok(await api('opsMgr', 'get', `/vendors?search=${encodeURIComponent('%')}`));
      expect(res.map((r) => r.id)).toEqual([pct.id]);
      const under = await api('opsMgr', 'get', `/vendors?search=${encodeURIComponent('0_P')}`);
      expect(under.body.data).toHaveLength(0);
    });
  });

  describe('purchase orders', () => {
    it('runs draft to received with exact decimal quantities 1.3, 1.1 and 0.2', async () => {
      const v = await vendor();
      const p = await product();
      const sent = await po({
        vendorId: v.id,
        lines: [L({ productId: p.id, quantity: '1.3', unitCost: '10.00', taxRate: '18' })],
      });
      expect(sent.number).toMatch(/^PO-\d{4}-\d{4}$/);
      expect(sent.totals).toEqual({ subtotal: '13.00', tax: '2.34', grandTotal: '15.34' });
      expect(sent).toMatchObject({ status: 'sent', baseCurrency: 'PKR', baseRate: '1.000000' });
      expect(sent.baseTotal).toBe('15.34');
      const line = sent.lines[0];
      expect(line).toMatchObject({
        quantity: '1.300',
        receivedQuantity: '0.000',
        remainingQuantity: '1.300',
      });

      const g1 = ok(
        await receive('opsExec', sent, [{ purchaseOrderLineId: line.id, quantity: '1.1' }]),
        201,
      );
      expect(g1.receiptNumber).toMatch(/^GRN-\d{4}-\d{4}$/);
      const after1 = g1.purchaseOrder;
      expect(after1.status).toBe('partially_received');
      expect(after1.lines[0]).toMatchObject({
        receivedQuantity: '1.100',
        remainingQuantity: '0.200',
      });

      const over = await receive('opsExec', after1, [
        { purchaseOrderLineId: line.id, quantity: '0.3' },
      ]);
      expect([over.status, code(over)]).toEqual([400, 'OVER_RECEIPT']);

      const g2 = ok(
        await receive('opsExec', after1, [{ purchaseOrderLineId: line.id, quantity: '0.2' }]),
        201,
      );
      expect(g2.purchaseOrder.status).toBe('received');
      expect(g2.purchaseOrder.lines[0].remainingQuantity).toBe('0.000');

      const stock = ok(await api('opsExec', 'get', `/stock?search=${encodeURIComponent(p.sku)}`));
      expect(stock.find((r) => r.productId === p.id).onHand).toBe('1.300');
      const gr = ok(await api('finMgr', 'get', `/goods-receipts/${g1.receiptId}`));
      expect(gr.lines[0].quantity).toBe('1.100');
    });

    it('refuses wrong-state actions and stale versions', async () => {
      const v = await vendor();
      const draft = await po({ vendorId: v.id, lines: [L()] }, 'draft');
      const appr = await action('opsMgr', draft, 'approve');
      expect([appr.status, code(appr)]).toEqual([409, 'INVALID_STATE']);
      const send = await action('opsExec', draft, 'send');
      expect([send.status, code(send)]).toEqual([409, 'INVALID_STATE']);
      const rec = await receive('opsExec', draft, [
        { purchaseOrderLineId: draft.lines[0].id, quantity: '1' },
      ]);
      expect([rec.status, code(rec)]).toEqual([409, 'INVALID_STATE']);

      const edited = ok(
        await api('opsExec', 'patch', `/purchase-orders/${draft.id}`, {
          version: draft.version,
          notes: 'x',
        }),
      );
      const stale = await action('opsExec', draft, 'submit');
      expect([stale.status, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);

      const currencyOnly = await api('opsExec', 'patch', `/purchase-orders/${draft.id}`, {
        version: edited.version,
        currency: 'USD',
      });
      expect([currencyOnly.status, code(currencyOnly)]).toEqual([400, 'LINES_REQUIRED']);
      const usd = ok(
        await api('opsExec', 'patch', `/purchase-orders/${draft.id}`, {
          version: edited.version,
          currency: 'USD',
          lines: [L({ unitCost: '5.00' })],
        }),
      );
      expect(usd.lines[0].currency).toBe('USD');

      const sent = await po({ vendorId: v.id, lines: [L({ quantity: '2' })] });
      const staleGrn = await receive('opsExec', { ...sent, version: sent.version - 1 }, [
        { purchaseOrderLineId: sent.lines[0].id, quantity: '1' },
      ]);
      expect([staleGrn.status, code(staleGrn)]).toEqual([409, 'VERSION_CONFLICT']);
      const noVersion = await api('opsExec', 'post', `/purchase-orders/${sent.id}/receipts`, {
        receivedDate: today(),
        lines: [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1' }],
      });
      expect(noVersion.status).toBe(400);
      const future = await receive(
        'opsExec',
        sent,
        [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1' }],
        {
          receivedDate: '2099-01-01',
        },
      );
      expect([future.status, code(future)]).toEqual([400, 'INVALID_DATE']);
      const early = await receive(
        'opsExec',
        sent,
        [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1' }],
        {
          receivedDate: '2000-01-01',
        },
      );
      expect([early.status, code(early)]).toEqual([400, 'INVALID_DATE']);
      const full = ok(
        await receive('opsExec', sent, [{ purchaseOrderLineId: sent.lines[0].id, quantity: '2' }]),
        201,
      );
      const cancel = await action('opsExec', full.purchaseOrder, 'cancel', { reason: 'Too late' });
      expect([cancel.status, code(cancel)]).toEqual([409, 'INVALID_STATE']);
    });

    it('refuses approve and send for an archived vendor', async () => {
      let v = await vendor();
      const submitted = await po({ vendorId: v.id, lines: [L()] }, 'submitted');
      v = ok(await api('opsMgr', 'post', `/vendors/${v.id}/archive`, { version: v.version }));
      const appr = await action('opsMgr', submitted, 'approve');
      expect([appr.status, code(appr)]).toEqual([409, 'VENDOR_ARCHIVED']);
      v = ok(await api('opsMgr', 'post', `/vendors/${v.id}/restore`, { version: v.version }));
      const approved = ok(await action('opsMgr', submitted, 'approve'));
      ok(await api('opsMgr', 'post', `/vendors/${v.id}/archive`, { version: v.version }));
      const send = await action('opsExec', approved, 'send');
      expect([send.status, code(send)]).toEqual([409, 'VENDOR_ARCHIVED']);
    });

    it('records old and new values when a PO is updated and approved', async () => {
      const v1 = await vendor();
      const v2 = await vendor();
      const draft = await po({ vendorId: v1.id, lines: [L()] }, 'draft');
      const upd = ok(
        await api('opsExec', 'patch', `/purchase-orders/${draft.id}`, {
          version: draft.version,
          vendorId: v2.id,
          lines: [L({ quantity: '3' })],
        }),
      );
      const [row] = await auditRows(draft.id, 'purchase_order.updated');
      expect(row.old_values).toMatchObject({
        vendorId: v1.id,
        totals: { subtotal: '100.00', tax: '0.00', grandTotal: '100.00' },
      });
      expect(row.new_values).toMatchObject({
        vendorId: v2.id,
        totals: { subtotal: '300.00', tax: '0.00', grandTotal: '300.00' },
      });
      const sub = ok(await action('opsExec', upd, 'submit'));
      ok(await action('opsMgr', sub, 'approve'));
      const [ap] = await auditRows(draft.id, 'purchase_order.approved');
      expect(ap.new_values).toMatchObject({ grandTotal: '300.00', baseTotal: '300.00' });
      expect(ap.actor_user_id).toBe(id.opsMgr);
    });

    it('lets everyone with ops.purchase_order.view see cost', async () => {
      const v = await vendor();
      const p = await po({ vendorId: v.id, lines: [L({ unitCost: '77.00' })] }, 'draft');
      const seen = ok(await api('finMgr', 'get', `/purchase-orders/${p.id}`));
      expect(seen.lines[0].unitCost).toBe('77.00');
      expect((await api('exec1', 'get', `/purchase-orders/${p.id}`)).status).toBe(403);
    });

    it('matches % in a PO search literally', async () => {
      const pct = await vendor('opsMgr', { name: '50% Off Traders' });
      const other = await vendor();
      const a = await po({ vendorId: pct.id, lines: [L()] }, 'draft');
      await po({ vendorId: other.id, lines: [L()] }, 'draft');
      const res = ok(
        await api('opsExec', 'get', `/purchase-orders?search=${encodeURIComponent('%')}`),
      );
      expect(res.map((r) => r.id)).toEqual([a.id]);
    });
  });

  describe('approval', () => {
    it('blocks self-approval by the creator, the last editor and the submitter, also in the database', async () => {
      const v = await vendor();
      const own = await createPo('opsMgr', { vendorId: v.id, lines: [L()] });
      const ownSub = ok(await action('opsMgr', own, 'submit'));
      const r1 = await action('opsMgr', ownSub, 'approve');
      expect([r1.status, code(r1)]).toEqual([403, 'SELF_APPROVAL_FORBIDDEN']);

      const byExec = await createPo('opsExec', { vendorId: v.id, lines: [L()] });
      const edited = ok(
        await api('opsMgr', 'patch', `/purchase-orders/${byExec.id}`, {
          version: byExec.version,
          notes: 'Edited',
        }),
      );
      const sub = ok(await action('opsExec', edited, 'submit'));
      const r2 = await action('opsMgr', sub, 'approve');
      expect([r2.status, code(r2)]).toEqual([403, 'SELF_APPROVAL_FORBIDDEN']);

      const other = await createPo('opsExec', { vendorId: v.id, lines: [L()] });
      const sub2 = ok(await action('opsMgr2', other, 'submit'));
      const r3 = await action('opsMgr2', sub2, 'approve');
      expect([r3.status, code(r3)]).toEqual([403, 'SELF_APPROVAL_FORBIDDEN']);
      ok(await action('opsMgr', sub2, 'approve'));

      await expect(
        t.ownerDb('purchase_orders').where({ id: own.id }).update({ approved_by: id.opsMgr }),
      ).rejects.toThrow(/purchase_orders_no_self_approval/);
    });

    it('needs ops.purchase_order.approve to approve', async () => {
      const v = await vendor();
      const sub = await po({ vendorId: v.id, lines: [L()] }, 'submitted');
      const res = await action('noSo', sub, 'approve');
      expect(res.status).toBe(403);
      expect((await action('opsExec', sub, 'approve')).status).toBe(403);
    });

    it('lets anyone with approve permission approve up to the limit, and only company-wide access above it', async () => {
      const before = ok(await api('cm', 'get', '/purchase-settings'));
      expect(before).toMatchObject({ approvalLimit: null, version: 0 });
      const denied = await api('opsExec', 'put', '/purchase-settings', {
        version: 0,
        approvalLimit: '1.00',
      });
      expect(denied.status).toBe(403);
      const set = ok(
        await api('cm', 'put', '/purchase-settings', { version: 0, approvalLimit: '1000.00' }),
      );
      expect(set).toMatchObject({ approvalLimit: '1000.00', version: 1 });
      const stale = await api('cm', 'put', '/purchase-settings', {
        version: 0,
        approvalLimit: '5.00',
      });
      expect([stale.status, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
      try {
        const v = await vendor();
        const atLimit = await po({ vendorId: v.id, lines: [L({ quantity: '10' })] }, 'submitted');
        expect(atLimit.baseTotal).toBe('1000.00');
        ok(await action('opsMgr', atLimit, 'approve'));

        const above = await po(
          { vendorId: v.id, lines: [L({ quantity: '10', unitCost: '100.01' })] },
          'submitted',
        );
        const r = await action('opsMgr', above, 'approve');
        expect([r.status, code(r)]).toEqual([403, 'APPROVAL_LIMIT_EXCEEDED']);
        expect((await action('finMgr', above, 'approve')).status).toBe(403);
        ok(await action('cm', above, 'approve'));

        const usd = await createPo('opsExec', {
          vendorId: v.id,
          currency: 'USD',
          lines: [L({ unitCost: '10.00' })],
        });
        const noRate = await action('opsExec', usd, 'submit');
        expect([noRate.status, code(noRate)]).toEqual([400, 'BASE_RATE_REQUIRED']);
        const usdSub = ok(await action('opsExec', usd, 'submit', { baseRate: '280.5' }));
        expect(usdSub).toMatchObject({
          baseRate: '280.500000',
          baseTotal: '2805.00',
          baseCurrency: 'PKR',
        });
        const r2 = await action('opsMgr', usdSub, 'approve');
        expect(code(r2)).toBe('APPROVAL_LIMIT_EXCEEDED');
        ok(await action('a', usdSub, 'approve'));
        const [audit] = await auditRows(company.a, 'purchase_settings.updated');
        expect(audit.old_values).toEqual({ approvalLimit: null });
        expect(audit.new_values).toEqual({ approvalLimit: '1000.00' });
      } finally {
        const cur = ok(await api('cm', 'get', '/purchase-settings'));
        ok(
          await api('cm', 'put', '/purchase-settings', {
            version: cur.version,
            approvalLimit: null,
          }),
        );
      }
    });
  });

  describe('link to a sales order', () => {
    it('refuses orders outside the sales.order.view scope, other companies and closed states', async () => {
      const v = await vendor();
      const o = await salesOrder('exec1');
      for (const who of ['clerk', 'noSo']) {
        const res = await api(who, 'post', '/purchase-orders', {
          vendorId: v.id,
          salesOrderId: o.id,
          lines: [L()],
        });
        expect([res.status, code(res)], who).toEqual([404, 'NOT_FOUND']);
      }
      const draft = await salesOrder('exec1', 'draft');
      const cancelled = await salesOrder('exec1', 'cancelled');
      for (const so of [draft, cancelled]) {
        const res = await api('opsExec', 'post', '/purchase-orders', {
          vendorId: v.id,
          salesOrderId: so.id,
          lines: [L()],
        });
        expect([res.status, code(res)]).toEqual([409, 'ORDER_NOT_OPEN']);
      }
      const bVendor = ok(await api('b', 'post', '/vendors', { name: 'Beta Vendor' }), 201);
      const cross = await api('b', 'post', '/purchase-orders', {
        vendorId: bVendor.id,
        salesOrderId: o.id,
        lines: [L()],
      });
      expect(cross.status).toBe(404);
    });

    it('moves the order to in fulfilment on approval and back when the last PO is cancelled', async () => {
      const v = await vendor();
      const o = await salesOrder('exec1');
      const p1 = await po({ vendorId: v.id, salesOrderId: o.id, lines: [L()] }, 'submitted');
      expect(await orderRow(o.id)).toMatchObject({ status: 'confirmed', version: o.version });

      const approved = ok(await action('opsMgr', p1, 'approve'));
      expect(await orderRow(o.id)).toMatchObject({
        status: 'in_fulfilment',
        version: o.version + 1,
      });
      const [moved] = await auditRows(o.id, 'sales_order.status_changed');
      expect(moved.old_values).toEqual({ status: 'confirmed' });
      expect(moved.new_values).toMatchObject({ status: 'in_fulfilment', purchaseOrderId: p1.id });
      expect(moved.actor_user_id).toBe(id.opsMgr);

      const p2 = await po({ vendorId: v.id, salesOrderId: o.id, lines: [L()] }, 'draft');
      ok(await action('opsExec', approved, 'cancel', { reason: 'Vendor out of stock' }));
      expect(await orderRow(o.id)).toMatchObject({
        status: 'in_fulfilment',
        version: o.version + 1,
      });
      ok(await action('opsExec', p2, 'cancel', { reason: 'Not needed' }));
      expect(await orderRow(o.id)).toMatchObject({ status: 'confirmed', version: o.version + 2 });
      const rows = await auditRows(o.id, 'sales_order.status_changed');
      expect(rows.map((r) => r.new_values.status)).toEqual(['in_fulfilment', 'confirmed']);
    });

    it('refuses sales order lines of another order', async () => {
      const v = await vendor();
      const o1 = await salesOrder('exec1');
      const o2 = ok(await api('exec1', 'get', `/sales-orders/${(await salesOrder('exec1')).id}`));
      const res = await api('opsExec', 'post', '/purchase-orders', {
        vendorId: v.id,
        salesOrderId: o1.id,
        lines: [L({ salesOrderLineId: o2.lines[0].id })],
      });
      expect([res.status, code(res)]).toEqual([400, 'INVALID_LINE']);
    });
  });

  describe('goods receipts and serials', () => {
    it('stores serials trimmed and upper-cased and then requires them for that product', async () => {
      const v = await vendor();
      const p = await product();
      const sent = await po({ vendorId: v.id, lines: [L({ productId: p.id, quantity: '4' })] });
      const lineId = sent.lines[0].id;
      const g1 = ok(
        await receive('opsExec', sent, [
          { purchaseOrderLineId: lineId, quantity: '2', serialNumbers: [' sn-a1 ', 'sn-a2'] },
        ]),
        201,
      );
      const serials = ok(await api('opsExec', 'get', `/stock/serials?productId=${p.id}`));
      expect(serials.map((s) => s.serialNumber).sort()).toEqual(['SN-A1', 'SN-A2']);

      const cur = g1.purchaseOrder;
      const missing = await receive('opsExec', cur, [
        { purchaseOrderLineId: lineId, quantity: '1' },
      ]);
      expect([missing.status, code(missing)]).toEqual([400, 'SERIALS_REQUIRED']);
      const count = await receive('opsExec', cur, [
        { purchaseOrderLineId: lineId, quantity: '2', serialNumbers: ['SN-A3'] },
      ]);
      expect([count.status, code(count)]).toEqual([400, 'SERIAL_COUNT_MISMATCH']);
      const dupIn = await receive('opsExec', cur, [
        { purchaseOrderLineId: lineId, quantity: '2', serialNumbers: ['SN-A3', 'sn-a3'] },
      ]);
      expect([dupIn.status, code(dupIn)]).toEqual([400, 'DUPLICATE_SERIAL']);
      const dupStock = await receive('opsExec', cur, [
        { purchaseOrderLineId: lineId, quantity: '1', serialNumbers: ['sn-a1'] },
      ]);
      expect([dupStock.status, code(dupStock)]).toEqual([409, 'DUPLICATE_SERIAL']);
      const noProduct = await po({ vendorId: v.id, lines: [L()] });
      const sn = await receive('opsExec', noProduct, [
        { purchaseOrderLineId: noProduct.lines[0].id, quantity: '1', serialNumbers: ['X1'] },
      ]);
      expect([sn.status, code(sn)]).toEqual([400, 'SERIAL_NEEDS_PRODUCT']);
    });

    it('needs ops.stock.manage to receive goods', async () => {
      const v = await vendor();
      const sent = await po({ vendorId: v.id, lines: [L()] });
      const res = await receive('finMgr', sent, [
        { purchaseOrderLineId: sent.lines[0].id, quantity: '1' },
      ]);
      expect(res.status).toBe(403);
      expect(
        (await receive('noSo', sent, [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1' }]))
          .status,
      ).toBe(403);
    });

    it('never over-receives under concurrent receipts', async () => {
      const v = await vendor();
      const p = await product();
      const sent = await po({ vendorId: v.id, lines: [L({ productId: p.id, quantity: '2' })] });
      const lines = [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1.5' }];
      const results = await Promise.all([1, 2, 3, 4].map(() => receive('opsExec', sent, lines)));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409]);
      const line = await t.ownerDb('purchase_order_lines').where({ id: sent.lines[0].id }).first();
      expect(line.received_quantity).toBe('1.500');
      expect(await onHand('a', p.id)).toBe('1.500');
    });
  });

  describe('stock adjustments', () => {
    it('needs ops.stock.adjust (Company Manager and Operations Manager only)', async () => {
      const p = await product();
      const exec = await adjust('opsExec', p.id, '5');
      expect(exec.status).toBe(403);
      expect((await adjust('finMgr', p.id, '5')).status).toBe(403);
      ok(await adjust('cm', p.id, '5'), 201);
      const res = ok(await adjust('opsMgr', p.id, '-1.25'), 201);
      expect(res).toMatchObject({
        onHandBefore: '5.000',
        onHandAfter: '3.750',
        quantityDelta: '-1.250',
      });
      const tooMuch = await adjust('opsMgr', p.id, '-4');
      expect([tooMuch.status, code(tooMuch)]).toEqual([409, 'NOT_ENOUGH_STOCK']);
      const [row] = (await auditRows(p.id, 'stock.adjusted')).slice(-1);
      expect(row.old_values).toEqual({ onHand: '5.000' });
      expect(row.new_values).toMatchObject({
        onHand: '3.750',
        quantityDelta: '-1.25',
        notes: 'Stock count',
      });
    });

    it('never goes below zero under concurrent decreases', async () => {
      const p = await product();
      ok(await adjust('opsMgr', p.id, '1'), 201);
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => adjust('opsMgr', p.id, '-1')));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => code(r) === 'NOT_ENOUGH_STOCK')).toHaveLength(4);
      expect(await onHand('a', p.id)).toBe('0.000');
    });

    it('writes off listed serials on a decrease and needs new serials on an increase', async () => {
      const p = await product();
      const up = ok(await adjust('opsMgr', p.id, '2', { serialNumbers: ['ws-1', 'WS-2'] }), 201);
      expect(up.serialNumbers).toEqual(['WS-1', 'WS-2']);
      const noSerial = await adjust('opsMgr', p.id, '-1');
      expect([noSerial.status, code(noSerial)]).toEqual([400, 'SERIALS_REQUIRED']);
      const wrong = await adjust('opsMgr', p.id, '-1', { serialNumbers: ['WS-9'] });
      expect([wrong.status, code(wrong)]).toEqual([400, 'SERIAL_NOT_IN_STOCK']);
      const fraction = await adjust('opsMgr', p.id, '-0.5', { serialNumbers: ['WS-1'] });
      expect(fraction.status).toBe(400);
      ok(await adjust('opsMgr', p.id, '-1', { serialNumbers: ['ws-1'] }), 201);
      const ws1 = await t
        .ownerDb('stock_serials')
        .where({ product_id: p.id, serial_number: 'WS-1' })
        .first();
      expect(ws1.status).toBe('written_off');
      const again = await adjust('opsMgr', p.id, '-1', { serialNumbers: ['WS-1'] });
      expect(code(again)).toBe('SERIAL_NOT_IN_STOCK');
      const upNo = await adjust('opsMgr', p.id, '1');
      expect(code(upNo)).toBe('SERIALS_REQUIRED');
      ok(await adjust('opsMgr', p.id, '1', { serialNumbers: ['WS-3'] }), 201);
      expect(await onHand('a', p.id)).toBe('2.000');
    });

    it('matches _ in a stock search literally', async () => {
      const p = await product('a', { name: 'Cable_Cat6 Special' });
      await product('a', { name: 'CableXCat6 Special' });
      const res = ok(await api('opsMgr', 'get', `/stock?search=${encodeURIComponent('e_C')}`));
      expect(res.map((r) => r.productId)).toEqual([p.id]);
    });
  });

  describe('tenant isolation', () => {
    it('hides company A vendors, products, orders, receipts and serials from company B', async () => {
      const v = await vendor();
      const p = await product();
      const o = await salesOrder('exec1');
      const sent = await po({ vendorId: v.id, lines: [L({ productId: p.id })] });
      const g = ok(
        await receive('opsExec', sent, [
          { purchaseOrderLineId: sent.lines[0].id, quantity: '1', serialNumbers: ['ISO-1'] },
        ]),
        201,
      );
      expect((await api('b', 'get', `/vendors/${v.id}`)).status).toBe(404);
      expect((await api('b', 'patch', `/vendors/${v.id}`, { version: 1, city: 'X' })).status).toBe(
        404,
      );
      expect((await api('b', 'get', `/purchase-orders/${sent.id}`)).status).toBe(404);
      expect((await api('b', 'get', `/goods-receipts/${g.receiptId}`)).status).toBe(404);
      const grn = await api('b', 'post', `/purchase-orders/${sent.id}/receipts`, {
        version: g.purchaseOrder.version,
        receivedDate: today(),
        lines: [{ purchaseOrderLineId: sent.lines[0].id, quantity: '1' }],
      });
      expect(grn.status).toBe(404);
      const withAVendor = await api('b', 'post', '/purchase-orders', {
        vendorId: v.id,
        lines: [L()],
      });
      expect([withAVendor.status, code(withAVendor)]).toEqual([400, 'INVALID_VENDOR']);
      const bVendor = ok(
        await api('b', 'post', '/vendors', { name: 'Beta Isolation Vendor' }),
        201,
      );
      const withAProduct = await api('b', 'post', '/purchase-orders', {
        vendorId: bVendor.id,
        lines: [L({ productId: p.id })],
      });
      expect([withAProduct.status, code(withAProduct)]).toEqual([400, 'INVALID_PRODUCT']);
      const withAOrder = await api('b', 'post', '/purchase-orders', {
        vendorId: bVendor.id,
        salesOrderId: o.id,
        lines: [L()],
      });
      expect(withAOrder.status).toBe(404);
      expect((await adjust('b', p.id, '1')).status).toBe(404);
      expect(ok(await api('b', 'get', '/stock/serials?search=ISO-1'))).toHaveLength(0);
      expect(ok(await api('b', 'get', '/stock'))).toHaveLength(0);
      expect(ok(await api('b', 'get', '/goods-receipts'))).toHaveLength(0);
    });
  });

  describe('suspended company', () => {
    it('can read but not write', async () => {
      const v = await vendor();
      const p = await product();
      const draft = await po({ vendorId: v.id, lines: [L()] }, 'draft');
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        for (const path of [
          '/vendors',
          '/purchase-orders',
          `/purchase-orders/${draft.id}`,
          '/stock',
          '/goods-receipts',
        ]) {
          expect((await api('opsMgr', 'get', path)).status, path).toBe(200);
        }
        expect((await api('cm', 'get', '/purchase-settings')).status).toBe(200);
        const writes = [
          await api('opsMgr', 'post', '/vendors', { name: 'Suspended Vendor' }),
          await api('opsMgr', 'post', `/vendors/${v.id}/archive`, { version: v.version }),
          await action('opsExec', draft, 'submit'),
          await adjust('opsMgr', p.id, '1'),
          await api('cm', 'put', '/purchase-settings', { version: 0, approvalLimit: null }),
        ];
        for (const res of writes) {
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
  });
});
