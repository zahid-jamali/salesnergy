// @ts-check
// One-time database and role setup, run with a Postgres superuser (DATABASE_ADMIN_URL).
// Creates two roles (docs/architecture/multi-tenancy-and-rls.md):
//   owner: owns the schema, runs migrations, BYPASSRLS. Never used by the API.
//   app:   used by the API and worker. NOBYPASSRLS, owns nothing, gets only the grants migrations give it.
// Safe to run again: it creates what is missing and resets role attributes and passwords.
import pg from 'pg';
import { MIGRATIONS_SCHEMA } from './index.js';

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

const STRONG_PASSWORD_LENGTH = 12;

/**
 * @param {string} url
 * @param {string} label
 * @param {{ strict?: boolean, warn?: (msg: string) => void }} [options]
 *   strict (production): passwords must be at least 12 characters. Otherwise a short password only warns,
 *   so local development is not blocked. An empty password is always refused.
 */
export function parseConnectionUrl(url, label, { strict = true, warn = console.warn } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!IDENTIFIER.test(user))
    throw new Error(`${label}: user name must be lower-case letters, digits or _`);
  if (!IDENTIFIER.test(database))
    throw new Error(`${label}: database name must be lower-case letters, digits or _`);
  if (!password) throw new Error(`${label}: password is missing`);
  if (password.length < STRONG_PASSWORD_LENGTH) {
    const msg = `${label}: password must be at least ${STRONG_PASSWORD_LENGTH} characters`;
    if (strict) throw new Error(`${msg} in production`);
    warn(`Warning: ${msg} in production (allowed in development).`);
  }
  return { user, password, database };
}

/**
 * @param {string} adminUrl superuser URL, any database (usually /postgres)
 * @param {string} database
 */
function adminClientFor(adminUrl, database) {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return new pg.Client({ connectionString: url.toString() });
}

/**
 * @param {{ adminUrl: string, ownerUrl: string, appUrl: string, platformUrl: string, strict?: boolean }} urls
 *   platformUrl: role for Salesnergy team (admin portal) work across companies; it gets only the
 *   platform functions migrations grant to it.
 *   strict: enforce production password rules (default true).
 * @returns {Promise<{ database: string, owner: string, app: string, platform: string }>}
 */
export async function setupDatabase({ adminUrl, ownerUrl, appUrl, platformUrl, strict = true }) {
  const owner = parseConnectionUrl(ownerUrl, 'DATABASE_MIGRATION_URL', { strict });
  const app = parseConnectionUrl(appUrl, 'DATABASE_URL', { strict });
  const platform = parseConnectionUrl(platformUrl, 'DATABASE_PLATFORM_URL', { strict });
  if (platform.database !== owner.database) {
    throw new Error(
      'DATABASE_PLATFORM_URL must point to the same database as DATABASE_MIGRATION_URL',
    );
  }
  if (platform.user === owner.user || platform.user === app.user) {
    throw new Error('DATABASE_PLATFORM_URL needs its own user (for example salesnergy_platform)');
  }
  if (owner.database !== app.database) {
    throw new Error(
      `DATABASE_URL and DATABASE_MIGRATION_URL must point to the same database ` +
        `(DATABASE_MIGRATION_URL uses "${owner.database}", DATABASE_URL uses "${app.database}")`,
    );
  }
  if (owner.user === app.user) {
    throw new Error(
      `DATABASE_URL and DATABASE_MIGRATION_URL must use different users (both use "${owner.user}")`,
    );
  }
  const { database } = owner;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const id = (/** @type {string} */ s) => admin.escapeIdentifier(s);
    const lit = (/** @type {string} */ s) => admin.escapeLiteral(s);

    const roleAttrs = {
      [owner.user]: 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS',
      [app.user]: 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
      [platform.user]:
        'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
    };
    // Keep role passwords out of the server log, whatever log_statement is set to.
    await admin.query("SET log_statement = 'none'");
    await admin.query('SET log_min_duration_statement = -1');
    await admin.query("SET log_min_error_statement = 'panic'");
    // Never touch the admin's own role or any existing superuser: altering it would strip its rights.
    const adminUser = (await admin.query('select current_user as u')).rows[0].u;
    for (const role of [owner, app, platform]) {
      const su = await admin.query('select rolsuper from pg_roles where rolname = $1', [role.user]);
      if (role.user === adminUser || su.rows[0]?.rolsuper) {
        throw new Error(
          `"${role.user}" is a superuser. DATABASE_URL, DATABASE_MIGRATION_URL and DATABASE_PLATFORM_URL need their own new users ` +
            '(for example salesnergy_app, salesnergy_owner and salesnergy_platform); setup creates them.',
        );
      }
    }
    for (const role of [owner, app, platform]) {
      const exists = await admin.query('select 1 from pg_roles where rolname = $1', [role.user]);
      const verb = exists.rowCount ? 'ALTER' : 'CREATE';
      await admin.query(
        `${verb} ROLE ${id(role.user)} WITH ${roleAttrs[role.user]} PASSWORD ${lit(role.password)}`,
      );
    }

    const dbExists = await admin.query('select 1 from pg_database where datname = $1', [database]);
    if (!dbExists.rowCount) {
      await admin.query(`CREATE DATABASE ${id(database)} OWNER ${id(owner.user)} ENCODING 'UTF8'`);
    }
    await admin.query(`REVOKE ALL ON DATABASE ${id(database)} FROM PUBLIC`);
    await admin.query(
      `GRANT CONNECT ON DATABASE ${id(database)} TO ${id(owner.user)}, ${id(app.user)}, ${id(platform.user)}`,
    );
    // Migrations read this to grant table and function access to the app role without hard-coding its name.
    await admin.query(`ALTER DATABASE ${id(database)} SET salesnergy.app_role = ${lit(app.user)}`);
    await admin.query(
      `ALTER DATABASE ${id(database)} SET salesnergy.platform_role = ${lit(platform.user)}`,
    );
  } finally {
    await admin.end();
  }

  const inDb = adminClientFor(adminUrl, database);
  await inDb.connect();
  try {
    const id = (/** @type {string} */ s) => inDb.escapeIdentifier(s);
    await inDb.query(`ALTER SCHEMA public OWNER TO ${id(owner.user)}`);
    await inDb.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    await inDb.query(`GRANT USAGE ON SCHEMA public TO ${id(app.user)}, ${id(platform.user)}`);
    await inDb.query(
      `CREATE SCHEMA IF NOT EXISTS ${id(MIGRATIONS_SCHEMA)} AUTHORIZATION ${id(owner.user)}`,
    );
    // Functions are executable by everyone by default; make every grant explicit instead.
    await inDb.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${id(owner.user)} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
    );
  } finally {
    await inDb.end();
  }

  return { database, owner: owner.user, app: app.user, platform: platform.user };
}

/**
 * Drops a database and its two roles. Used by the integration test harness only.
 * @param {{ adminUrl: string, database: string, roles: string[] }} args
 */
export async function dropDatabase({ adminUrl, database, roles }) {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
    for (const role of roles) {
      await admin.query(`DROP ROLE IF EXISTS ${admin.escapeIdentifier(role)}`);
    }
  } finally {
    await admin.end();
  }
}
