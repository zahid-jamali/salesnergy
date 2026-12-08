import { deepEqual, equal } from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { backup, monitor } from './ops.mjs';

const execute = promisify(execFile);

test(
  'restores a real encrypted PostgreSQL and file snapshot',
  {
    skip: !process.env.OPS_TEST_RESTIC,
    timeout: 120_000,
  },
  async (t) => {
    const { adminUrl, createTestDatabase } = await import('../packages/db/src/testing.js');
    const { createDb, runInTenantContext, withTenant } =
      await import('../packages/db/src/index.js');
    const connection = new URL(adminUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname)) {
      throw new Error('The restore test requires loopback PostgreSQL');
    }

    const scratch = await mkdtemp(join(tmpdir(), 'sn-ops-restore-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const source = await createTestDatabase();
    const admin = createDb(adminUrl);
    const recoveryName = `sn_restore_${randomBytes(4).toString('hex')}`;
    let target;
    let app;
    t.after(async () => {
      await Promise.all([app?.destroy(), target?.destroy()]);
      try {
        await admin.raw('drop database if exists ?? with (force)', [recoveryName]);
      } finally {
        await admin.destroy();
        await source.cleanup();
      }
    });

    const storage = join(scratch, 'files');
    const dumpScratch = join(scratch, 'encrypted-scratch-fixture');
    const restored = join(scratch, 'restored');
    await Promise.all([mkdir(storage), mkdir(dumpScratch), mkdir(restored)]);
    await writeFile(join(storage, 'tenant-fixture.txt'), 'private synthetic file');
    await source.ownerDb.schema.createTable('ops_restore_fixture', (table) =>
      table.decimal('value', 18, 2),
    );
    await source.ownerDb('ops_restore_fixture').insert({ value: '102.53' });
    const [tenantA] = await source
      .ownerDb('tenants')
      .insert([
        { code: 'AAAA', name: 'Recovery fixture A' },
        { code: 'BBBB', name: 'Recovery fixture B' },
      ])
      .returning('id');
    await admin.raw('create database ?? owner ??', [recoveryName, source.ownerRole]);
    const recoveryUrl = new URL(adminUrl);
    recoveryUrl.pathname = `/${recoveryName}`;
    target = createDb(recoveryUrl.href);
    const recoveredAppUrl = new URL(source.appUrl);
    recoveredAppUrl.pathname = `/${recoveryName}`;
    app = createDb(recoveredAppUrl.href);

    const serviceFile = join(scratch, 'pg-service.conf');
    const passwordFile = join(scratch, 'restic-password');
    const host = connection.hostname.replace(/^\[|\]$/g, '');
    const port = connection.port || '5432';
    const sourceName = new URL(source.appUrl).pathname.slice(1);
    await writeFile(
      serviceFile,
      `[source]\nhost=${host}\nport=${port}\nuser=${source.ownerRole}\ndbname=${sourceName}\n[recovery]\nhost=${host}\nport=${port}\nuser=${decodeURIComponent(connection.username)}\ndbname=${recoveryName}\n`,
      { mode: 0o600 },
    );
    await writeFile(passwordFile, randomBytes(32).toString('hex'), { mode: 0o600 });

    const env = {
      ...process.env,
      PGSERVICE: 'source',
      PGSERVICEFILE: serviceFile,
      PGPASSWORD: source.ownerDb.client.connectionSettings.password,
      RESTIC_REPOSITORY: join(scratch, 'repo'),
      RESTIC_PASSWORD_FILE: passwordFile,
      SALESNERGY_BACKUP_HOST: 'salesnergy-restore-fixture',
      SALESNERGY_COMPANY_URL: 'https://company.example.invalid',
      SALESNERGY_ADMIN_URL: 'https://admin.example.invalid',
      STORAGE_PATH: storage,
      SALESNERGY_BACKUP_SCRATCH: dumpScratch,
      SALESNERGY_PG_DUMP: process.env.OPS_TEST_PG_DUMP,
      SALESNERGY_RESTIC: process.env.OPS_TEST_RESTIC,
      RESTIC_CACHE_DIR: join(scratch, 'restic-cache'),
    };
    async function run(binary, args, childEnv = env) {
      return (await execute(binary, args, { env: childEnv, windowsHide: true, timeout: 60_000 }))
        .stdout;
    }
    await run(env.SALESNERGY_RESTIC, ['init']);
    await backup(env, { writersPaused: true });
    const results = await monitor(env, {
      async fetchFn(url) {
        if (url.endsWith('/ready')) return Response.json({ status: 'ready' });
        return new Response(null, { headers: { 'content-type': 'text/html' } });
      },
    });
    equal(results.find(({ name }) => name === 'Daily encrypted backup').ok, true);
    await run(env.SALESNERGY_RESTIC, ['check']);
    const snapshots = JSON.parse(
      await run(env.SALESNERGY_RESTIC, ['snapshots', '--tag', 'salesnergy-db-and-files', '--json']),
    );
    equal(snapshots.length, 1);
    const snapshotId = snapshots[0].id;
    const listing = await run(env.SALESNERGY_RESTIC, ['ls', '--json', snapshotId]);
    const paths = listing
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter(({ type }) => type === 'file')
      .map(({ path }) => path.replaceAll('\\', '/'));
    const dumpFolder = posix.dirname(
      paths.find((path) => posix.basename(path) === 'salesnergy.dump'),
    );
    const filesFolder = posix.dirname(
      paths.find((path) => posix.basename(path) === 'tenant-fixture.txt'),
    );
    await run(env.SALESNERGY_RESTIC, [
      'restore',
      `${snapshotId}:${dumpFolder}`,
      '--target',
      join(restored, 'db'),
    ]);
    await run(env.SALESNERGY_RESTIC, [
      'restore',
      `${snapshotId}:${filesFolder}`,
      '--target',
      join(restored, 'files'),
    ]);
    equal(
      await readFile(join(restored, 'files', 'tenant-fixture.txt'), 'utf8'),
      'private synthetic file',
    );
    await run(
      process.env.OPS_TEST_PG_RESTORE || 'pg_restore',
      [
        '--no-password',
        '--exit-on-error',
        '--single-transaction',
        '--dbname=service=recovery',
        join(restored, 'db', 'salesnergy.dump'),
      ],
      {
        ...env,
        PGPASSWORD: decodeURIComponent(connection.password),
      },
    );
    deepEqual(await target('ops_restore_fixture').select('value'), [{ value: '102.53' }]);
    const { rows } = await target.raw(
      "select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.journal_entries'::regclass",
    );
    deepEqual(rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    const visible = await runInTenantContext({ tenantId: tenantA.id }, () =>
      withTenant(app, (trx) => trx('tenants').select('id')),
    );
    deepEqual(visible, [{ id: tenantA.id }]);
  },
);
