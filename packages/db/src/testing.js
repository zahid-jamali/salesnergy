// Integration test harness: creates a throw-away database with fresh owner/app roles on the local
// (or CI) Postgres, runs all migrations, and drops everything afterwards.
// Needs DATABASE_ADMIN_URL (a superuser). Without it the integration tests are skipped locally and fail in CI.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createDb } from './index.js';
import { dropDatabase, setupDatabase } from './setup.js';

// Load the root .env (if any) so tests in every package see DATABASE_ADMIN_URL.
if (!process.env.DATABASE_ADMIN_URL) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
  } catch {
    // No .env: fine in CI, where the workflow sets the variable.
  }
}

export const adminUrl = process.env.DATABASE_ADMIN_URL;
export const hasAdminUrl = Boolean(adminUrl);

if (!hasAdminUrl) {
  if (process.env.CI) {
    throw new Error('DATABASE_ADMIN_URL must be set in CI so tenant isolation tests run');
  }
  console.warn(
    '\n[db tests] DATABASE_ADMIN_URL is not set: tenant isolation tests are SKIPPED. Add it to the root .env to run them.\n',
  );
}

/** @param {string} user @param {string} password @param {string} database */
function urlFor(user, password, database) {
  const url = new URL(/** @type {string} */ (adminUrl));
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

export async function createTestDatabase() {
  const suffix = randomBytes(4).toString('hex');
  const database = `sn_test_${suffix}`;
  const ownerRole = `sn_test_owner_${suffix}`;
  const appRole = `sn_test_app_${suffix}`;
  const platformRole = `sn_test_platform_${suffix}`;
  const ownerUrl = urlFor(ownerRole, randomBytes(18).toString('hex'), database);
  const appUrl = urlFor(appRole, randomBytes(18).toString('hex'), database);
  const platformUrl = urlFor(platformRole, randomBytes(18).toString('hex'), database);

  await setupDatabase({
    adminUrl: /** @type {string} */ (adminUrl),
    ownerUrl,
    appUrl,
    platformUrl,
  });
  const ownerDb = createDb(ownerUrl);
  await ownerDb.migrate.latest();
  const appDb = createDb(appUrl);
  const platformDb = createDb(platformUrl);

  return {
    ownerDb,
    appDb,
    appUrl,
    platformDb,
    platformRole,
    appRole,
    ownerRole,
    async cleanup() {
      await appDb.destroy();
      await platformDb.destroy();
      await ownerDb.destroy();
      await dropDatabase({
        adminUrl: /** @type {string} */ (adminUrl),
        database,
        roles: [ownerRole, appRole, platformRole],
      });
    },
  };
}
