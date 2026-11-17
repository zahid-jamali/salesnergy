// @ts-check
import { fileURLToPath } from 'node:url';
import knex from 'knex';
import { z } from 'zod';

export { withTenant, runInTenantContext, getTenantContext } from './tenancy.js';
export { generateCompanyCode, normalizeCompanyCode, COMPANY_CODE_PATTERN } from './company-code.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
export const SEEDS_DIR = fileURLToPath(new URL('../seeds', import.meta.url));
/** Migration bookkeeping lives in its own schema, which the app role cannot use. */
export const MIGRATIONS_SCHEMA = 'migrations';

export const postgresUrl = z
  .string()
  .url()
  .refine((v) => v.startsWith('postgres://') || v.startsWith('postgresql://'), {
    message: 'must be a postgres:// URL',
  });

/**
 * Builds the Knex config for one connection URL.
 * Use the app role URL (DATABASE_URL) in the API and worker, and the owner role URL
 * (DATABASE_MIGRATION_URL) only for migrations and seeds.
 * @param {string} url
 * @returns {import('knex').Knex.Config}
 */
export function buildKnexConfig(url) {
  const parsed = postgresUrl.safeParse(url);
  if (!parsed.success) {
    throw new Error(
      `Invalid database URL: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return {
    client: 'pg',
    connection: parsed.data,
    pool: { min: 0, max: 10 },
    migrations: {
      directory: MIGRATIONS_DIR,
      schemaName: MIGRATIONS_SCHEMA,
      tableName: 'knex_migrations',
      loadExtensions: ['.js'],
    },
    seeds: { directory: SEEDS_DIR, loadExtensions: ['.js'] },
  };
}

/**
 * Creates a Knex instance. Callers own it and must call `destroy()` when done.
 * @param {string} url
 */
export function createDb(url) {
  return knex(buildKnexConfig(url));
}
