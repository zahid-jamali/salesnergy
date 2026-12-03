// Pipeline stages and the deal timeline (goal 14) over HTTP against real Postgres: default and wizard
// stages, stage editing, activities, tasks, file linking, data scope, tenant isolation, suspension, audit.
// Deals are inserted directly (the deals API is a separate module).
import { randomUUID } from 'node:crypto';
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
const DEFAULT_NAMES = [
  'New',
  'Qualified',
  'Requirement/Proposal',
  'Quotation Sent',
  'Negotiation',
  'Won',
  'Lost',
];

describe.skipIf(!hasAdminUrl)('pipeline stages and deal timeline (real Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  const token = {};
  const company = {};
  const id = {};
  let codeA;

  const api = (who, method, path, body) =>
    request(app)[method](`/api/v1${path}`).set(bearer(token[who])).send(body);
  const login = (identifier, password) =>
    request(app).post('/api/v1/auth/login').send({ companyCode: codeA, identifier, password });

  async function newCompany(key, email, phone, legalName, step6) {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ fullName: `${key} Owner`, email, phone, password: PW, acceptTerms: true });
    token[key] = signup.body.accessToken;
    await request(app).put('/api/v1/onboarding/step/1').set(bearer(token[key])).send({ legalName });
    await request(app)
      .put('/api/v1/onboarding/step/2')
      .set(bearer(token[key]))
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' });
    if (step6) {
      const s6 = await request(app)
        .put('/api/v1/onboarding/step/6')
        .set(bearer(token[key]))
        .send(step6);
      expect(s6.status, JSON.stringify(s6.body)).toBe(200);
    }
    const fin = await request(app).post('/api/v1/onboarding/finish').set(bearer(token[key]));
    expect(fin.status).toBe(200);
    const user = await t.ownerDb('users').where({ email }).first();
    company[key] = user.tenant_id;
    id[`${key}Owner`] = user.id;
  }

  /** Adds an active member of company A directly (test setup only). */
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

  const stageId = async (tenantId, name) =>
    (
      await t
        .ownerDb('pipeline_stages')
        .where({ tenant_id: tenantId, name, is_active: true })
        .first()
    ).id;

  let n = 0;
  /** Inserts a customer and an open deal owned by `ownerId` (test setup only). */
  async function deal(ownerId, { tenantId = company.a, stage = 'New', status = 'open' } = {}) {
    n += 1;
    const [c] = await t
      .ownerDb('customers')
      .insert({
        tenant_id: tenantId,
        owner_id: ownerId,
        name: `Deal Customer ${n}`,
        name_key: `deal customer ${n}`,
      })
      .returning('id');
    const [d] = await t
      .ownerDb('deals')
      .insert({
        tenant_id: tenantId,
        title: `Deal ${n}`,
        customer_id: c.id,
        owner_id: ownerId,
        stage_id: await stageId(tenantId, stage),
        status,
        lost_reason: status === 'lost' ? 'Price too high' : null,
        created_by: ownerId,
      })
      .returning('id');
    return d.id;
  }

  /** Inserts an uploaded file row (test setup only). */
  async function file(userId, { tenantId = company.a, deleted = false } = {}) {
    n += 1;
    const [f] = await t
      .ownerDb('tenant_files')
      .insert({
        tenant_id: tenantId,
        user_id: userId,
        storage_key: `${tenantId}/test/${randomUUID()}`,
        original_name: `quote-${n}.pdf`,
        mime_type: 'application/pdf',
        extension: 'pdf',
        size_bytes: 1234,
        sha256: 'a'.repeat(64),
        deleted_at: deleted ? new Date() : null,
      })
      .returning('id');
    return f.id;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'pipeline-int-access-secret-123',
      JWT_REFRESH_SECRET: 'pipeline-int-refresh-secret-321',
      WEB_APP_URL: 'https://app.example.test',
    });
    app = createApp({
      config,
      logger: createLogger(config),
      db: t.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
    });
    await newCompany('a', 'owner@alpha.test', '0300 1112233', 'Alpha Traders Pvt Ltd');
    await newCompany('b', 'owner@beta.test', '0300 4445566', 'Beta Systems Pvt Ltd', {
      pipelineStages: ['Lead', 'Demo Done', 'Won', 'Lost'],
    });
    codeA = (await t.ownerDb('tenants').where({ id: company.a }).first('code')).code;
    await t
      .ownerDb('tenant_subscriptions')
      .where({ tenant_id: company.a })
      .update({ custom_limits: { maxUsers: 10 } });
    await member('cm', 'cm@alpha.test', 'company_manager');
    await member('smgr', 'smgr@alpha.test', 'sales_manager');
    await member('exec1', 'exec1@alpha.test', 'sales_executive', { reports_to: id.smgr });
    await member('exec2', 'exec2@alpha.test', 'sales_executive');
    await member('auditor', 'auditor@alpha.test', 'auditor');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  beforeEach(async () => {
    await t.ownerDb('auth_rate_limits').del();
  });

  describe('stages', () => {
    it('a new company gets the default stages', async () => {
      const res = await api('exec1', 'get', '/pipeline/stages');
      expect(res.status).toBe(200);
      expect(res.body.data.map((s) => s.name)).toEqual(DEFAULT_NAMES);
      expect(res.body.data[0]).toMatchObject({
        position: 1,
        kind: 'open',
        probability: 10,
        isActive: true,
        dealCount: 0,
      });
      expect(res.body.data.slice(-2).map((s) => s.kind)).toEqual(['won', 'lost']);
    });

    it('uses the setup wizard stage names when given', async () => {
      const res = await api('b', 'get', '/pipeline/stages');
      expect(res.body.data.map((s) => [s.name, s.kind])).toEqual([
        ['Lead', 'open'],
        ['Demo Done', 'open'],
        ['Won', 'won'],
        ['Lost', 'lost'],
      ]);
    });

    it('inactive stages (?all=1) and editing need pipeline permission', async () => {
      expect((await api('exec1', 'get', '/pipeline/stages?all=1')).status).toBe(403);
      expect((await api('cm', 'get', '/pipeline/stages?all=1')).status).toBe(200);
      const stages = (await api('cm', 'get', '/pipeline/stages')).body.data;
      const body = {
        stages: stages.map(({ id: sid, name, kind, probability }) => ({
          id: sid,
          name,
          kind,
          probability,
        })),
      };
      for (const who of ['exec1', 'smgr', 'auditor']) {
        const res = await api(who, 'put', '/pipeline/stages', body);
        expect(res.status).toBe(403);
      }
    });

    it('renames, reorders, adds and removes unused stages', async () => {
      const before = (await api('b', 'get', '/pipeline/stages')).body.data;
      const [lead, demo, won, lost] = before;
      const res = await api('b', 'put', '/pipeline/stages', {
        stages: [
          { id: demo.id, name: 'Demo', kind: 'open', probability: 30 },
          { name: 'Proposal', kind: 'open', probability: 50 },
          { id: won.id, name: 'Won', kind: 'won', probability: 100 },
          { id: lost.id, name: 'Lost', kind: 'lost', probability: 0 },
        ],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.map((s) => [s.name, s.position, s.probability])).toEqual([
        ['Demo', 1, 30],
        ['Proposal', 2, 50],
        ['Won', 3, 100],
        ['Lost', 4, 0],
      ]);
      expect(res.body.data[0].id).toBe(demo.id);

      const all = (await api('b', 'get', '/pipeline/stages?all=1')).body.data;
      expect(all.find((s) => s.id === lead.id)).toMatchObject({ isActive: false });
      expect((await api('b', 'get', '/pipeline/stages')).body.data).toHaveLength(4);

      // A removed stage can come back.
      const back = await api('b', 'put', '/pipeline/stages', {
        stages: [
          { id: lead.id, name: 'Lead', kind: 'open', probability: 10 },
          ...res.body.data.map(({ id: sid, name, kind, probability }) => ({
            id: sid,
            name,
            kind,
            probability,
          })),
        ],
      });
      expect(back.status).toBe(200);
      expect(back.body.data.map((s) => s.name)).toEqual([
        'Lead',
        'Demo',
        'Proposal',
        'Won',
        'Lost',
      ]);
    });

    it('keeps exactly one Won and one Lost stage, also when they are replaced or swapped', async () => {
      const cur = (await api('b', 'get', '/pipeline/stages')).body.data;
      const byName = Object.fromEntries(cur.map((s) => [s.name, s]));
      const twoWon = await api('b', 'put', '/pipeline/stages', {
        stages: [
          { name: 'A', kind: 'open', probability: 10 },
          { name: 'B', kind: 'won', probability: 100 },
          { id: byName.Won.id, name: 'Won', kind: 'won', probability: 100 },
          { id: byName.Lost.id, name: 'Lost', kind: 'lost', probability: 0 },
        ],
      });
      expect(twoWon.status).toBe(400);
      expect(twoWon.body.error.code).toBe('VALIDATION_FAILED');

      // A new Won stage replaces the old one, and an open stage becomes the Lost stage.
      const res = await api('b', 'put', '/pipeline/stages', {
        stages: [
          { id: byName.Lead.id, name: 'Lead', kind: 'open', probability: 10 },
          { name: 'Closed Won', kind: 'won', probability: 100 },
          { id: byName.Demo.id, name: 'Closed Lost', kind: 'lost', probability: 0 },
        ],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.map((s) => [s.name, s.kind])).toEqual([
        ['Lead', 'open'],
        ['Closed Won', 'won'],
        ['Closed Lost', 'lost'],
      ]);
      const active = await t
        .ownerDb('pipeline_stages')
        .where({ tenant_id: company.b, is_active: true })
        .whereIn('kind', ['won', 'lost']);
      expect(active).toHaveLength(2);
    });

    it('refuses unknown or repeated stage ids', async () => {
      const cur = (await api('b', 'get', '/pipeline/stages')).body.data;
      const stages = cur.map(({ id: sid, name, kind, probability }) => ({
        id: sid,
        name,
        kind,
        probability,
      }));
      const unknown = await api('b', 'put', '/pipeline/stages', {
        stages: [{ ...stages[0], id: randomUUID() }, ...stages.slice(1)],
      });
      expect(unknown.status).toBe(404);
      const repeated = await api('b', 'put', '/pipeline/stages', {
        stages: [...stages, { ...stages[0], name: 'Copy' }],
      });
      expect(repeated.status).toBe(400);
    });

    it('refuses removing a stage with open deals or changing the kind of a used stage', async () => {
      const dealId = await deal(id.exec1, { stage: 'Qualified' });
      const cur = (await api('cm', 'get', '/pipeline/stages')).body.data;
      // Counts follow the user's deal scope.
      expect(cur.find((s) => s.name === 'Qualified').dealCount).toBe(1);
      const exec2View = (await api('exec2', 'get', '/pipeline/stages')).body.data;
      expect(exec2View.find((s) => s.name === 'Qualified').dealCount).toBe(0);

      const stages = cur.map(({ id: sid, name, kind, probability }) => ({
        id: sid,
        name,
        kind,
        probability,
      }));
      const remove = await api('cm', 'put', '/pipeline/stages', {
        stages: stages.filter((s) => s.name !== 'Qualified'),
      });
      expect(remove.status).toBe(409);
      expect(remove.body.error.code).toBe('STAGE_IN_USE');
      expect(remove.body.error.message).toContain('Qualified');

      const kinds = stages.map((s) =>
        s.name === 'Qualified'
          ? { ...s, kind: 'lost' }
          : s.name === 'Lost'
            ? { ...s, kind: 'open' }
            : s,
      );
      const change = await api('cm', 'put', '/pipeline/stages', { stages: kinds });
      expect(change.status).toBe(409);
      expect(change.body.error.code).toBe('STAGE_IN_USE');

      // Once the deal is closed, the stage can be removed.
      await t
        .ownerDb('deals')
        .where({ id: dealId })
        .update({
          status: 'lost',
          lost_reason: 'No budget',
          stage_id: await stageId(company.a, 'Lost'),
        });
      const ok = await api('cm', 'put', '/pipeline/stages', {
        stages: stages.filter((s) => s.name !== 'Qualified'),
      });
      expect(ok.status).toBe(200);
      expect(ok.body.data.map((s) => s.name)).not.toContain('Qualified');
    });
  });

  describe('timeline', () => {
    it('adds and lists entries newest first, and completes tasks', async () => {
      const d = await deal(id.exec1);
      const note = await api('exec1', 'post', `/deals/${d}/activities`, {
        type: 'note',
        body: 'Customer wants 20 laptops',
      });
      expect(note.status, JSON.stringify(note.body)).toBe(201);
      expect(note.body.data).toMatchObject({
        type: 'note',
        body: 'Customer wants 20 laptops',
        dueAt: null,
        doneAt: null,
        file: null,
        meta: {},
        createdBy: id.exec1,
        createdByName: 'exec1',
      });
      const task = await api('exec1', 'post', `/deals/${d}/activities`, {
        type: 'task',
        body: 'Send the quotation',
        dueAt: '2026-12-10T10:00:00+05:00',
      });
      expect(task.status).toBe(201);
      expect(new Date(task.body.data.dueAt).toISOString()).toBe('2026-12-10T05:00:00.000Z');

      const list = await api('exec1', 'get', `/deals/${d}/activities`);
      expect(list.status).toBe(200);
      expect(list.body.data.map((a) => a.id)).toEqual([task.body.data.id, note.body.data.id]);

      const done = await api('exec1', 'patch', `/deals/${d}/activities/${task.body.data.id}`, {
        done: true,
      });
      expect(done.status).toBe(200);
      expect(done.body.data.doneAt).not.toBeNull();
      const undone = await api('exec1', 'patch', `/deals/${d}/activities/${task.body.data.id}`, {
        done: false,
      });
      expect(undone.body.data.doneAt).toBeNull();

      const notTask = await api('exec1', 'patch', `/deals/${d}/activities/${note.body.data.id}`, {
        done: true,
      });
      expect(notTask.status).toBe(409);
      expect(notTask.body.error.code).toBe('NOT_A_TASK');
    });

    it('validates entries', async () => {
      const d = await deal(id.exec1);
      const dueNote = await api('exec1', 'post', `/deals/${d}/activities`, {
        type: 'note',
        body: 'x',
        dueAt: '2026-12-10T10:00:00Z',
      });
      expect(dueNote.status).toBe(400);
      const system = await api('exec1', 'post', `/deals/${d}/activities`, {
        type: 'stage_changed',
        body: 'x',
      });
      expect(system.status).toBe(400);
      expect(
        (await api('exec1', 'post', `/deals/${d}/activities`, { type: 'call', body: ' ' })).status,
      ).toBe(400);
    });

    it('deletes only your own entries and never system entries', async () => {
      const d = await deal(id.exec1);
      const own = (
        await api('exec1', 'post', `/deals/${d}/activities`, { type: 'call', body: 'Called' })
      ).body.data;
      // The manager's team covers exec1's deals.
      const mgr = await api('smgr', 'post', `/deals/${d}/activities`, {
        type: 'meeting',
        body: 'Met',
      });
      expect(mgr.status).toBe(201);
      const [sys] = await t
        .ownerDb('deal_activities')
        .insert({ tenant_id: company.a, deal_id: d, type: 'created', created_by: id.exec1 })
        .returning('id');

      const other = await api('exec1', 'delete', `/deals/${d}/activities/${mgr.body.data.id}`);
      expect(other.status).toBe(403);
      const sysDel = await api('exec1', 'delete', `/deals/${d}/activities/${sys.id}`);
      expect(sysDel.status).toBe(409);
      expect(sysDel.body.error.code).toBe('SYSTEM_ENTRY');
      expect(
        (await api('exec1', 'patch', `/deals/${d}/activities/${sys.id}`, { done: true })).status,
      ).toBe(409);

      expect((await api('exec1', 'delete', `/deals/${d}/activities/${own.id}`)).status).toBe(204);
      const left = (await api('exec1', 'get', `/deals/${d}/activities`)).body.data.map((a) => a.id);
      expect(left).toEqual(expect.arrayContaining([mgr.body.data.id, sys.id]));
      expect(left).not.toContain(own.id);

      // An entry of another deal is not found through this deal.
      const d2 = await deal(id.exec1);
      expect(
        (await api('exec1', 'delete', `/deals/${d2}/activities/${mgr.body.data.id}`)).status,
      ).toBe(404);
      expect(
        (await api('exec1', 'patch', `/deals/${d2}/activities/${mgr.body.data.id}`, { done: true }))
          .status,
      ).toBe(404);
    });

    it('follows the deal scope', async () => {
      const d = await deal(id.exec1);
      await api('exec1', 'post', `/deals/${d}/activities`, { type: 'note', body: 'Private' });
      expect((await api('exec2', 'get', `/deals/${d}/activities`)).status).toBe(404);
      expect(
        (await api('exec2', 'post', `/deals/${d}/activities`, { type: 'note', body: 'x' })).status,
      ).toBe(404);
      expect(
        (await api('exec2', 'post', `/deals/${d}/files`, { fileId: await file(id.exec2) })).status,
      ).toBe(404);

      // View-only roles can read but not write.
      expect((await api('auditor', 'get', `/deals/${d}/activities`)).status).toBe(200);
      expect(
        (await api('auditor', 'post', `/deals/${d}/activities`, { type: 'note', body: 'x' }))
          .status,
      ).toBe(403);
      expect((await api('auditor', 'get', `/deals/${randomUUID()}/activities`)).status).toBe(404);
    });
  });

  describe('files', () => {
    it('links a file the user uploaded, once', async () => {
      const d = await deal(id.exec1);
      const f = await file(id.exec1);
      const res = await api('exec1', 'post', `/deals/${d}/files`, { fileId: f });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data).toMatchObject({
        type: 'file',
        createdBy: id.exec1,
        file: { id: f, sizeBytes: 1234, mimeType: 'application/pdf' },
      });
      expect(res.body.data.file.originalName).toMatch(/^quote-\d+\.pdf$/);
      const row = await t.ownerDb('tenant_files').where({ id: f }).first();
      expect(row).toMatchObject({ module: 'deal', record_id: d, visibility: 'private' });

      // The file is seen through the deal: the manager over exec1 and the company manager can open it,
      // another sales executive cannot (not even through the plain file routes).
      expect((await api('smgr', 'get', `/files/${f}`)).status).toBe(200);
      expect((await api('cm', 'get', `/files/${f}`)).status).toBe(200);
      expect((await api('exec2', 'get', `/files/${f}`)).status).toBe(404);
      const listed = await api('exec2', 'get', '/files?module=deal');
      expect(listed.body.files.map((x) => x.id)).not.toContain(f);
      expect((await api('exec2', 'delete', `/files/${f}`)).status).toBe(404);

      const again = await api('exec1', 'post', `/deals/${d}/files`, { fileId: f });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('FILE_ALREADY_LINKED');
      const elsewhere = await api('exec1', 'post', `/deals/${await deal(id.exec1)}/files`, {
        fileId: f,
      });
      // Already tagged for deal d, so it cannot be moved to another deal.
      expect(elsewhere.body.error.code).toBe('FILE_BELONGS_ELSEWHERE');

      // A file entry is history: it cannot be deleted.
      const del = await api('exec1', 'delete', `/deals/${d}/activities/${res.body.data.id}`);
      expect(del.status).toBe(409);

      // When the file is deleted later, the entry stays without file details.
      await t.ownerDb('tenant_files').where({ id: f }).update({ deleted_at: new Date() });
      const list = (await api('exec1', 'get', `/deals/${d}/activities`)).body.data;
      expect(list.find((a) => a.id === res.body.data.id)).toMatchObject({
        type: 'file',
        file: null,
      });
    });

    it('refuses files of other people, deleted, unknown or other companies', async () => {
      const d = await deal(id.exec1);
      const others = await api('exec1', 'post', `/deals/${d}/files`, {
        fileId: await file(id.exec2),
      });
      expect(others.status).toBe(403);
      const deleted = await api('exec1', 'post', `/deals/${d}/files`, {
        fileId: await file(id.exec1, { deleted: true }),
      });
      expect(deleted.status).toBe(404);
      expect(
        (await api('exec1', 'post', `/deals/${d}/files`, { fileId: randomUUID() })).status,
      ).toBe(404);
      const bFile = await file(id.bOwner, { tenantId: company.b });
      expect((await api('exec1', 'post', `/deals/${d}/files`, { fileId: bFile })).status).toBe(404);
      expect((await api('exec1', 'post', `/deals/${d}/files`, { fileId: 'nope' })).status).toBe(
        400,
      );
    });
  });

  describe('tenant isolation', () => {
    it('company B cannot reach company A deals, entries or stages', async () => {
      const d = await deal(id.exec1);
      const note = (
        await api('exec1', 'post', `/deals/${d}/activities`, { type: 'task', body: 'A only' })
      ).body.data;
      expect((await api('b', 'get', `/deals/${d}/activities`)).status).toBe(404);
      expect(
        (await api('b', 'post', `/deals/${d}/activities`, { type: 'note', body: 'x' })).status,
      ).toBe(404);
      expect(
        (await api('b', 'patch', `/deals/${d}/activities/${note.id}`, { done: true })).status,
      ).toBe(404);
      expect((await api('b', 'delete', `/deals/${d}/activities/${note.id}`)).status).toBe(404);
      expect(
        (
          await api('b', 'post', `/deals/${d}/files`, {
            fileId: await file(id.bOwner, { tenantId: company.b }),
          })
        ).status,
      ).toBe(404);

      const aStages = (await api('a', 'get', '/pipeline/stages')).body.data;
      const bStages = (await api('b', 'get', '/pipeline/stages')).body.data;
      expect(bStages.some((s) => aStages.some((x) => x.id === s.id))).toBe(false);
      const stolen = await api('b', 'put', '/pipeline/stages', {
        stages: aStages.map(({ id: sid, name, kind, probability }) => ({
          id: sid,
          name,
          kind,
          probability,
        })),
      });
      expect(stolen.status).toBe(404);
      const after = await t
        .ownerDb('pipeline_stages')
        .where({ tenant_id: company.a, is_active: true });
      expect(after).toHaveLength(aStages.length);
    });
  });

  describe('suspended company', () => {
    it('is read-only', async () => {
      const d = await deal(id.exec1);
      const f = await file(id.exec1);
      const sub = await t.ownerDb('tenant_subscriptions').where({ tenant_id: company.a }).first();
      await t
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: company.a })
        .update({ status: 'suspended' });
      try {
        const add = await api('exec1', 'post', `/deals/${d}/activities`, {
          type: 'note',
          body: 'x',
        });
        expect(add.status).toBe(403);
        expect(add.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const link = await api('exec1', 'post', `/deals/${d}/files`, { fileId: f });
        expect(link.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        const stages = (await api('cm', 'get', '/pipeline/stages')).body.data;
        const put = await api('cm', 'put', '/pipeline/stages', {
          stages: stages.map(({ id: sid, name, kind, probability }) => ({
            id: sid,
            name,
            kind,
            probability,
          })),
        });
        expect(put.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');
        expect((await api('exec1', 'get', `/deals/${d}/activities`)).status).toBe(200);
      } finally {
        await t
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: company.a })
          .update({ status: sub.status });
      }
    });
  });

  describe('audit', () => {
    it('records stage changes and deleted entries', async () => {
      const d = await deal(id.exec1);
      const stages = (await api('cm', 'get', '/pipeline/stages')).body.data;
      const body = stages.map(({ id: sid, name, kind, probability }) => ({
        id: sid,
        name,
        kind,
        probability,
      }));
      body[0] = { ...body[0], name: 'Fresh Lead' };
      expect((await api('cm', 'put', '/pipeline/stages', { stages: body })).status).toBe(200);
      const stageRow = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a, action: 'pipeline.stages_updated', actor_user_id: id.cm })
        .orderBy('created_at', 'desc')
        .first();
      expect(stageRow.old_values.stages[0].name).toBe(stages[0].name);
      expect(stageRow.new_values.stages[0].name).toBe('Fresh Lead');

      const a = (
        await api('exec1', 'post', `/deals/${d}/activities`, { type: 'note', body: 'Gone soon' })
      ).body.data;
      await api('exec1', 'delete', `/deals/${d}/activities/${a.id}`);
      const row = await t
        .ownerDb('audit_log')
        .where({ tenant_id: company.a, entity_id: a.id })
        .first();
      expect(row).toMatchObject({ action: 'deal.activity_deleted', actor_user_id: id.exec1 });
      expect(row.old_values).toMatchObject({ dealId: d, type: 'note', body: 'Gone soon' });
    });
  });
});
