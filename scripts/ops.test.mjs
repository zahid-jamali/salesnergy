import { deepEqual, equal, rejects } from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backup, monitor } from './ops.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'salesnergy-ops-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = join(root, 'storage');
  const scratch = join(root, 'scratch');
  await Promise.all([mkdir(storage), mkdir(scratch)]);
  return {
    RESTIC_REPOSITORY: join(root, 'repository'),
    RESTIC_PASSWORD_FILE: join(root, 'restic-password'),
    SALESNERGY_BACKUP_HOST: 'salesnergy-test',
    SALESNERGY_COMPANY_URL: 'https://company.example.invalid',
    SALESNERGY_ADMIN_URL: 'https://admin.example.invalid',
    SALESNERGY_BACKUP_SCRATCH: scratch,
    STORAGE_PATH: storage,
    PGSERVICE: 'salesnergy-test',
    PGSERVICEFILE: join(root, 'pg_service.conf'),
  };
}

test('backup requires paused writers and separate scratch storage', async (t) => {
  const env = await fixture(t);
  await rejects(backup(env), /Pause and drain/);
  await rejects(
    backup({ ...env, SALESNERGY_BACKUP_SCRATCH: env.STORAGE_PATH }, { writersPaused: true }),
    /separate directories/,
  );
});

test('backup puts the dump and files in one snapshot and removes scratch files', async (t) => {
  const env = await fixture(t);
  const actions = [];
  await backup(env, {
    writersPaused: true,
    async run(action, _binary, args) {
      actions.push(action);
      if (action === 'pg_dump') await writeFile(args.at(-1), 'fixture');
      if (action === 'restic backup') {
        equal(args.at(-1), await realpath(env.STORAGE_PATH));
        return '{"message_type":"summary","snapshot_id":"1234abcd"}\n';
      }
      if (action === 'restic tag')
        deepEqual(args, [
          'tag',
          '--add',
          'salesnergy-db-and-files',
          '--remove',
          'salesnergy-pending',
          '1234abcd',
        ]);
    },
  });
  deepEqual(actions, ['pg_dump', 'restic backup', 'restic tag']);
  deepEqual(await readdir(env.SALESNERGY_BACKUP_SCRATCH), []);
});

test('an incomplete upload is never promoted to a valid backup', async (t) => {
  const env = await fixture(t);
  const actions = [];
  await rejects(
    backup(env, {
      writersPaused: true,
      async run(action, _binary, args) {
        actions.push(action);
        if (action === 'pg_dump') return writeFile(args.at(-1), 'fixture');
        throw new Error('upload failed');
      },
    }),
    /upload failed/,
  );
  deepEqual(actions, ['pg_dump', 'restic backup']);
  deepEqual(await readdir(env.SALESNERGY_BACKUP_SCRATCH), []);
});

test('monitor reports a stale backup and an unavailable API without exposing details', async (t) => {
  const env = await fixture(t);
  const results = await monitor(env, {
    now: Date.parse('2026-12-07T12:00:00Z'),
    async fetchFn(url) {
      if (url.endsWith('/ready')) return Response.json({ status: 'unavailable' }, { status: 503 });
      return new Response('<title>Salesnergy</title>', {
        headers: { 'content-type': 'text/html' },
      });
    },
    async run(_action, _binary, args) {
      equal(args[args.indexOf('--tag') + 1], 'salesnergy-db-and-files');
      return '[{"snapshots":[{"time":"2026-12-06T08:00:00Z"}]}]';
    },
  });
  deepEqual(
    results.filter(({ ok, name }) => !ok && name !== 'Private storage capacity'),
    [
      { name: 'API readiness', ok: false },
      { name: 'Daily encrypted backup', ok: false },
    ],
  );
  await rejects(
    monitor({ ...env, SALESNERGY_COMPANY_URL: 'http://insecure.example.invalid' }),
    /HTTPS origin/,
  );
});
