import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io } from 'socket.io-client';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { chatFileModule } from '@salesnergy/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { LocalDiskDriver } from '../../lib/storage/index.js';
import { attachChatRealtime } from '../../realtime/chat.js';
import { hashPassword } from '../auth/password.js';
import { purgeExpiredChat } from './expiry.js';

const password = 'lantern-finch-24-orchid';
const origin = 'http://app.example.test';
const take = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.body.error)).toBe(status);
  return res.body.data;
};

describe.skipIf(!hasAdminUrl)('Goal 24 chat and inbox (PostgreSQL and Socket.IO)', () => {
  let db, app, folder, server, realtime, logger;
  const users = {};
  const sockets = [];
  const api = (who, method, path) => {
    const call = request(app)[method](`/api/v1${path}`);
    return who ? call.set('Authorization', `Bearer ${users[who].token}`) : call;
  };
  const chat = (who, method, path) => api(who, method, `/chat${path}`);
  const urlFor = (id, path = '') => `/conversations/${id}${path}`;
  const send = (who, id, input = {}) =>
    chat(who, 'post', urlFor(id, '/messages')).send({
      body: 'Example message',
      requestId: randomUUID(),
      ...input,
    });
  const channel = async (who, name, ...members) =>
    take(
      await chat(who, 'post', '/channels').send({
        name,
        members: members.map((key) => users[key].userId),
      }),
      201,
    );
  const direct = async (who, peer) =>
    take(await chat(who, 'post', '/direct').send({ userId: users[peer].userId }));
  const history = async (who, id) => take(await chat(who, 'get', urlFor(id, '/messages'))).messages;
  const inbox = async (who) => take(await api(who, 'get', '/notifications'));
  const upload = (who, id, visibility = 'private') =>
    api(who, 'post', '/files/upload')
      .field('module', chatFileModule)
      .field('recordId', id)
      .field('visibility', visibility)
      .attach('file', Buffer.from('Private chat document.\n'), 'chat.txt');

  async function company(who, number, paid) {
    const email = `goal24-${who}@example.com`;
    const signup = await api(null, 'post', '/auth/signup')
      .send({
        fullName: `Chat ${who} Owner`,
        email,
        phone: `+92300002400${number}`,
        password,
        acceptTerms: true,
      })
      .expect(201);
    const user = await db.ownerDb('users').where({ email }).first();
    users[who] = { token: signup.body.accessToken, tenantId: user.tenant_id, userId: user.id };
    await api(who, 'put', '/onboarding/step/1')
      .send({ legalName: `Chat ${who}` })
      .expect(200);
    await api(who, 'put', '/onboarding/step/2')
      .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' })
      .expect(200);
    await api(who, 'post', '/onboarding/finish').expect(200);
    if (paid) {
      const pkg = await db.ownerDb('packages').where({ code: 'starter' }).first('id');
      await db
        .ownerDb('tenant_subscriptions')
        .where({ tenant_id: user.tenant_id })
        .update({ package_id: pkg.id });
    }
  }
  async function member(who, templateKey) {
    const tenantId = users.a.tenantId;
    const email = `goal24-${who}@example.com`;
    const role = await db
      .ownerDb('roles')
      .where({ tenant_id: tenantId, template_key: templateKey })
      .first();
    const [user] = await db
      .ownerDb('users')
      .insert({
        tenant_id: tenantId,
        email,
        full_name: who,
        password_hash: await hashPassword(password),
        email_verified_at: new Date(),
      })
      .returning('id');
    await db
      .ownerDb('user_roles')
      .insert({ tenant_id: tenantId, user_id: user.id, role_id: role.id });
    const { code } = await db.ownerDb('tenants').where({ id: tenantId }).first('code');
    const login = await api(null, 'post', '/auth/login')
      .send({ companyCode: code, identifier: email, password })
      .expect(200);
    users[who] = { token: login.body.accessToken, tenantId, userId: user.id };
  }
  function connect(who, headers = { origin }) {
    const socket = io(`http://127.0.0.1:${server.address().port}`, {
      transports: ['websocket'],
      auth: { token: users[who]?.token ?? 'invalid' },
      extraHeaders: headers,
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    return socket;
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    folder = await mkdtemp(join(tmpdir(), 'salesnergy-chat-test-'));
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: db.appUrl,
      STORAGE_PATH: folder,
      JWT_ACCESS_SECRET: 'chat-integration-access-fixture-123',
      JWT_REFRESH_SECRET: 'chat-integration-refresh-fixture-123',
      WEB_APP_URL: origin,
      LOG_LEVEL: 'fatal',
    });
    logger = createLogger(config);
    app = createApp({
      config,
      logger,
      db: db.appDb,
      mailer: createMemoryMailer(),
      sms: createMemorySmsProvider(),
      notifyChat: (tenantId, recipients) => realtime?.notify(tenantId, recipients),
    });
    await company('a', 1, true);
    await company('b', 2, true);
    await company('free', 3, false);
    await member('staff', 'sales_executive');
    await member('manager', 'company_manager');
    server = createServer(app);
    realtime = attachChatRealtime(server, {
      verify: app.locals.verifyChatSocket,
      db: db.appDb,
      webUrl: origin,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.close());
    await realtime?.close();
    await db?.cleanup();
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  it('enforces sign-in, plan, membership and role defaults', async () => {
    await chat(null, 'get', '/conversations').expect(401);
    await chat('free', 'get', '/conversations').expect(403);
    await api('free', 'get', '/notifications').expect(403);
    await chat('staff', 'post', '/channels')
      .send({ name: 'Denied', members: [users.a.userId] })
      .expect(403);
    const item = await channel('manager', 'Private channel', 'staff');
    for (const who of ['a', 'b']) {
      await chat(who, 'get', urlFor(item.id)).expect(404);
      await chat(who, 'get', urlFor(item.id, '/messages')).expect(404);
      await send(who, item.id).expect(404);
      expect(take(await chat(who, 'get', '/conversations')).conversations).not.toContainEqual(
        expect.objectContaining({ id: item.id }),
      );
    }
    expect(await history('staff', item.id)).toEqual([]);
    const people = take(await chat('staff', 'get', '/people'));
    expect(people).toContainEqual({ id: users.manager.userId, name: 'manager' });
    expect(people).not.toContainEqual(expect.objectContaining({ id: users.b.userId }));
    await chat('a', 'post', '/direct').send({ userId: users.b.userId }).expect(404);
  });

  it('checks independent package flags and keeps suspended chat read-only', async () => {
    const item = await direct('a', 'manager');
    const plan = db.ownerDb('tenant_subscriptions').where({ tenant_id: users.a.tenantId });
    const original = await plan.clone().first('status', 'custom_features');
    try {
      await plan.clone().update({ custom_features: { chat: false, notifications: true } });
      await chat('a', 'get', '/conversations').expect(403);
      await api('a', 'get', '/notifications').expect(200);
      await plan.clone().update({ custom_features: { chat: true, notifications: false } });
      await chat('a', 'get', '/conversations').expect(200);
      await api('a', 'get', '/notifications').expect(403);
      await plan.clone().update({ status: 'suspended', custom_features: {} });
      await chat('a', 'get', urlFor(item.id, '/messages')).expect(200);
      await send('a', item.id).expect(403);
    } finally {
      await plan.update(original);
    }
  });

  it('forces tenant RLS and restricts receipt rows to their owner', async () => {
    const item = await channel('a', 'Isolation channel', 'staff');
    await send('a', item.id).expect(201);
    expect(await db.appDb('chat_messages').select('id')).toEqual([]);
    const inTenant = (who, fn) => runInTenantContext(users[who], () => withTenant(db.appDb, fn));
    expect(
      await inTenant('b', (trx) => trx('chat_messages').where({ conversation_id: item.id })),
    ).toEqual([]);
    await expect(
      inTenant('b', (trx) =>
        trx('chat_members').insert({
          tenant_id: users.a.tenantId,
          conversation_id: item.id,
          user_id: users.staff.userId,
        }),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const itemForStaff = (await inbox('staff')).find(({ id }) => id === item.id);
    await api('staff', 'post', '/notifications/read').send(itemForStaff).expect(204);
    expect(await inTenant('a', (trx) => trx('inbox_reads').where({ source_id: item.id }))).toEqual(
      [],
    );
  });

  it('deduplicates direct conversations and sends safely, then clears unread on view', async () => {
    const [one, two] = await Promise.all([direct('a', 'staff'), direct('staff', 'a')]);
    expect(two.id).toBe(one.id);
    const input = { requestId: randomUUID(), body: 'Private direct message' };
    const responses = await Promise.all([send('a', one.id, input), send('a', one.id, input)]);
    const [first, second] = responses.map((r) => take(r, 201));
    expect(first.id).toBe(second.id);
    await send('a', one.id, { ...input, body: 'Changed' }).expect(409);
    await send('a', one.id, { body: '', fileId: null }).expect(400);
    expect(await history('staff', one.id)).toHaveLength(1);
    expect(await inbox('staff')).toContainEqual(
      expect.objectContaining({ kind: 'chat', id: one.id, unread: true }),
    );
    await chat('staff', 'post', urlFor(one.id, '/read'))
      .send({ sequence: first.sequence })
      .expect(204);
    expect(await inbox('staff')).not.toContainEqual(
      expect.objectContaining({ kind: 'chat', id: one.id }),
    );
    await chat('manager', 'get', urlFor(one.id, '/messages')).expect(404);
    const stored = await db
      .ownerDb('chat_messages')
      .where({ id: first.id })
      .first('created_at', 'expires_at');
    expect((stored.expires_at - stored.created_at) / 86400000).toBeCloseTo(365, 5);
  });

  it('revokes channel history, attachments and updates on membership removal', async () => {
    const item = await channel('a', 'Project channel', 'staff');
    await upload('manager', item.id).expect(404);
    await upload('a', item.id, 'company').expect(400);
    const { file } = (await upload('a', item.id).expect(201)).body;
    await api('staff', 'get', `/files/${file.id}/download`).expect(404);
    const msg = take(await send('a', item.id, { body: '', fileId: file.id }), 201);
    expect(msg.file.name).toBe('chat.txt');
    await api('staff', 'get', `/files/${file.id}/download`)
      .expect(200)
      .expect('X-Content-Type-Options', 'nosniff');
    expect((await api('a', 'get', '/files').expect(200)).body.files).not.toContainEqual(
      expect.objectContaining({ id: file.id }),
    );
    await api('a', 'delete', `/files/${file.id}`).expect(409);
    await api('b', 'get', `/files/${file.id}/download`).expect(404);
    const change = () =>
      chat('a', 'put', `/channels/${item.id}/members`).send({
        members: [users.a.userId, users.manager.userId],
        version: 1,
      });
    await change().expect(200);
    await change().expect(409);
    await chat('staff', 'get', urlFor(item.id, '/messages')).expect(404);
    await api('staff', 'get', `/files/${file.id}/download`).expect(404);
    expect(await history('manager', item.id)).toContainEqual(
      expect.objectContaining({ id: msg.id }),
    );
  });

  it('expires message history and deletes expired or abandoned chat files', async () => {
    const item = await channel('a', 'Retention channel', 'staff');
    const { file } = (await upload('a', item.id).expect(201)).body;
    const { file: abandoned } = (await upload('a', item.id).expect(201)).body;
    const msg = take(await send('a', item.id, { fileId: file.id }), 201);
    const fileIds = [file.id, abandoned.id];
    const rows = await db.ownerDb('tenant_files').whereIn('id', fileIds).select('storage_key');
    await db
      .ownerDb('tenant_files')
      .whereIn('id', fileIds)
      .update({ created_at: new Date('2020-01-01') });
    await db
      .ownerDb('chat_messages')
      .where({ id: msg.id })
      .update({ expires_at: new Date('2020-01-02') });
    expect(await history('staff', item.id)).toEqual([]);
    await api('staff', 'get', `/files/${file.id}/download`).expect(404);
    const driver = new LocalDiskDriver({ storagePath: folder });
    await purgeExpiredChat({ db: db.appDb, driver, logger });
    expect(await db.ownerDb('chat_messages').where({ id: msg.id }).first()).toBeUndefined();
    expect(await db.ownerDb('tenant_files').whereIn('id', fileIds)).toEqual([]);
    for (const { storage_key } of rows) expect(await driver.exists(storage_key)).toBe(false);
  });

  it('derives announcements and task reminders while keeping read state personal', async () => {
    const note = take(
      await api('a', 'post', '/desk/announcements').send({ title: 'Company news' }),
      201,
    );
    const task = take(
      await api('staff', 'post', '/desk/tasks').send({
        title: 'Call a customer',
        day: '2000-01-01',
      }),
      201,
    );
    const items = await inbox('staff');
    const announcement = items.find(({ id }) => id === note.id);
    expect(announcement).toMatchObject({ unread: true, kind: 'announcement' });
    expect(items).toContainEqual(
      expect.objectContaining({ id: task.id, kind: 'task', unread: true }),
    );
    await api('staff', 'post', '/notifications/read').send(announcement).expect(204);
    await api('b', 'post', '/notifications/read').send(announcement).expect(404);
    expect(await inbox('staff')).toContainEqual(
      expect.objectContaining({ id: note.id, unread: false }),
    );
    expect(await inbox('a')).toContainEqual(expect.objectContaining({ id: note.id, unread: true }));
    expect(await inbox('a')).not.toContainEqual(expect.objectContaining({ id: task.id }));
  });

  it('rejects untrusted socket origins and only signals authenticated conversation members', async () => {
    const unauthorized = connect(null);
    const otherOrigin = connect('a', { origin: 'https://unrelated.example.test' });
    const event = (socket, name) => once(socket, name, { signal: AbortSignal.timeout(5000) });
    const [[denied]] = await Promise.all([
      event(unauthorized, 'connect_error'),
      event(otherOrigin, 'connect_error'),
    ]);
    expect(denied.message).toBe('Sign in again.');
    const memberSocket = connect('staff');
    const other = connect('b');
    const nonMember = connect('manager');
    await Promise.all([
      event(memberSocket, 'connect'),
      event(other, 'connect'),
      event(nonMember, 'connect'),
    ]);
    const item = await channel('a', 'Live channel', 'staff');
    let otherSignals = 0;
    other.on('messaging:changed', () => {
      otherSignals += 1;
    });
    nonMember.on('messaging:changed', () => {
      otherSignals += 1;
    });
    await wait(100);
    const signal = event(memberSocket, 'messaging:changed');
    await send('a', item.id).expect(201);
    expect(await signal).toEqual([]);
    await wait(100);
    expect(otherSignals).toBe(0);
  });
});
