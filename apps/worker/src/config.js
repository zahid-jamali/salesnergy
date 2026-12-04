// @ts-check
import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  REDIS_URL: z.string().url(),
  DATABASE_URL: z.string().url().optional(),
  STORAGE_PATH: z.string().trim().min(1).optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
});

/** @typedef {z.infer<typeof configSchema>} WorkerConfig */

/**
 * @param {Record<string, string | undefined>} env
 * @returns {WorkerConfig}
 */
export function loadConfig(env) {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
  }
  return Object.freeze(result.data);
}
