// @ts-check
import { fileURLToPath } from 'node:url';
import knex from 'knex';
import { z } from 'zod';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
export const SEEDS_DIR = fileURLToPath(new URL('../seeds', import.meta.url));

const dbEnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith('postgres://') || v.startsWith('postgresql://'), {
      message: 'DATABASE_URL must be a postgres:// URL',
    }),
});

/**
 * Builds the Knex config used by migrations, seeds and the app.
 * @param {Record<string, string | undefined>} env
 * @returns {import('knex').Knex.Config}
 */
export function buildKnexConfig(env) {
  const parsed = dbEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid database config: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return {
    client: 'pg',
    connection: parsed.data.DATABASE_URL,
    pool: { min: 0, max: 10 },
    migrations: {
      directory: MIGRATIONS_DIR,
      tableName: 'knex_migrations',
      loadExtensions: ['.js'],
    },
    seeds: { directory: SEEDS_DIR, loadExtensions: ['.js'] },
  };
}

/**
 * Creates a Knex instance. Callers own it and must call `destroy()` when done.
 * @param {Record<string, string | undefined>} env
 */
export function createDb(env) {
  return knex(buildKnexConfig(env));
}
