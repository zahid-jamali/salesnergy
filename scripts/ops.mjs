import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, stat, statfs } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const BACKUP_TAG = 'salesnergy-db-and-files';
const PENDING_TAG = 'salesnergy-pending';
const hour = 60 * 60 * 1000;

function required(env, key) {
  if (!env[key]?.trim()) throw new Error(`${key} is required`);
  return env[key];
}

async function dedicatedDirectory(path) {
  if (!isAbsolute(path)) throw new Error('Backup directories must use absolute paths');
  const resolved = await realpath(path);
  if (resolved === parse(resolved).root || !(await stat(resolved)).isDirectory()) {
    throw new Error('A dedicated backup directory is required');
  }
  return resolved;
}

function contains(parent, child) {
  const difference = relative(parent, child);
  return (
    !difference ||
    (difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference))
  );
}

async function command(tool, binary, args, env, timeout) {
  try {
    return (await execute(binary, args, { env, timeout, windowsHide: true })).stdout;
  } catch {
    throw new Error(`${tool} failed. Check the server-side configuration and tool logs.`);
  }
}

function backupIdentity(env) {
  required(env, 'RESTIC_REPOSITORY');
  required(env, 'RESTIC_PASSWORD_FILE');
  const host = required(env, 'SALESNERGY_BACKUP_HOST');
  if (!/^[a-z\d][a-z\d.-]{0,62}$/i.test(host)) throw new Error('Invalid backup host label');
  return host;
}

export async function backup(env, { writersPaused = false, run = command } = {}) {
  if (!writersPaused) throw new Error('Pause and drain all API and worker writers first');
  const host = backupIdentity(env);
  required(env, 'PGSERVICE');
  required(env, 'PGSERVICEFILE');
  const storage = await dedicatedDirectory(required(env, 'STORAGE_PATH'));
  const scratch = await dedicatedDirectory(required(env, 'SALESNERGY_BACKUP_SCRATCH'));
  if (contains(storage, scratch) || contains(scratch, storage)) {
    throw new Error('Storage and encrypted scratch must be separate directories');
  }

  const bundle = await mkdtemp(join(scratch, 'salesnergy-'));
  try {
    const dump = join(bundle, 'salesnergy.dump');
    await run(
      'pg_dump',
      env.SALESNERGY_PG_DUMP || 'pg_dump',
      ['--no-password', '--format=custom', '--file', dump],
      env,
      hour,
    );
    if (!(await stat(dump)).size) throw new Error('The database dump is empty');
    const restic = env.SALESNERGY_RESTIC || 'restic';
    const report = await run(
      'restic backup',
      restic,
      ['backup', '--quiet', '--json', '--host', host, '--tag', PENDING_TAG, '--', dump, storage],
      env,
      4 * hour,
    );
    const summary = report
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((event) => event.message_type === 'summary');
    const id = summary?.snapshot_id;
    if (typeof id !== 'string' || !/^(?:[a-f0-9]{8}|[a-f0-9]{64})$/.test(id)) {
      throw new Error('The backup did not report a snapshot ID');
    }
    await run(
      'restic tag',
      restic,
      ['tag', '--add', BACKUP_TAG, '--remove', PENDING_TAG, id],
      env,
      45_000,
    );
  } finally {
    await rm(bundle, { recursive: true, force: true });
  }
}

function httpsOrigin(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error('Portal checks require an HTTPS origin');
  }
  return url.origin;
}

async function checkHttp(origin, path, ready, fetchFn) {
  const res = await fetchFn(`${origin}${path}`, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (res.status !== 200) throw new Error('Unexpected HTTP response');
  if (ready) {
    if ((await res.json())?.status !== 'ready') throw new Error('Unexpected readiness response');
  } else {
    await res.body?.cancel();
    if (!res.headers.get('content-type')?.includes('text/html'))
      throw new Error('Expected portal HTML');
  }
}

export async function monitor(env, { run = command, fetchFn = fetch, now = Date.now() } = {}) {
  const host = backupIdentity(env);
  const company = httpsOrigin(required(env, 'SALESNERGY_COMPANY_URL'));
  const admin = httpsOrigin(required(env, 'SALESNERGY_ADMIN_URL'));
  if (company === admin) throw new Error('Company and admin portals must use distinct origins');

  const checks = {
    'Company portal': () => checkHttp(company, '/', false, fetchFn),
    'Admin portal': () => checkHttp(admin, '/', false, fetchFn),
    'API readiness': () => checkHttp(company, '/ready', true, fetchFn),
    'Private storage capacity': async () => {
      const disk = await statfs(await dedicatedDirectory(required(env, 'STORAGE_PATH')));
      if (!disk.blocks || disk.bavail / disk.blocks < 0.1) throw new Error('Storage space is low');
    },
    'Daily encrypted backup': async () => {
      const groups = JSON.parse(
        await run(
          'restic snapshots',
          env.SALESNERGY_RESTIC || 'restic',
          [
            'snapshots',
            '--host',
            host,
            '--tag',
            BACKUP_TAG,
            '--group-by',
            'host,tags',
            '--latest',
            '1',
            '--json',
          ],
          env,
          45_000,
        ),
      );
      const timestamp = Math.max(
        ...groups.flatMap(({ snapshots }) => snapshots.map(({ time }) => Date.parse(time))),
      );
      if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > 26 * hour) {
        throw new Error('No recent backup');
      }
    },
  };

  return Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      try {
        await check();
        return { name, ok: true };
      } catch {
        return { name, ok: false };
      }
    }),
  );
}

async function main([action, flag, ...extra]) {
  if (action === 'backup' && flag === '--writers-paused' && !extra.length) {
    await backup(process.env, { writersPaused: true });
    console.log('Encrypted database and file backup completed');
    return;
  }
  if (action === 'monitor' && !flag) {
    const results = await monitor(process.env);
    for (const { name, ok } of results) console.log(`${ok ? 'OK' : 'FAILED'} ${name}`);
    if (results.some(({ ok }) => !ok)) process.exitCode = 1;
    return;
  }
  throw new Error('Usage: node scripts/ops.mjs backup --writers-paused | monitor');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
