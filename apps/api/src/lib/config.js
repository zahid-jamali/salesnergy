// @ts-check
// The only place that reads process.env. Everything else receives the parsed config object.
import path from 'node:path';
import { z } from 'zod';

const MIN_SECRET_LENGTH = 32;

const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().trim().min(1).optional(),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DATABASE_URL: z.string().url(),
    // Separate role for Salesnergy team work across companies (payment review). Required in production.
    DATABASE_PLATFORM_URL: z.string().url().optional(),
    // Production runs background jobs through Redis. Local development can run without it.
    REDIS_URL: z.string().url().optional(),
    JWT_ACCESS_SECRET: z.string().min(1),
    JWT_REFRESH_SECRET: z.string().min(1),
    // Outgoing email. Defaults point to Google (Gmail / Google Workspace) SMTP with STARTTLS on 587;
    // the provider will change later. With Google, SMTP_PASSWORD is an App Password, not the account password.
    SMTP_HOST: z.string().min(1).default('smtp.gmail.com'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    // Public address of the company portal, used in email links (password reset).
    WEB_APP_URL: z.string().url().default('http://localhost:5173'),
    // Local storage root directory for tenant uploaded files.
    STORAGE_PATH: z.string().default(() => path.resolve(process.cwd(), 'uploads')),
    // 32 random bytes, base64. Encrypts 2FA secrets at rest. Required in production; in development a
    // key is derived from JWT_ACCESS_SECRET so local setup stays simple.
    TWO_FACTOR_ENCRYPTION_KEY: z
      .string()
      .optional()
      .refine((v) => v === undefined || Buffer.from(v, 'base64').length === 32, {
        message: 'must be 32 random bytes in base64',
      }),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV !== 'production') return;
    for (const key of /** @type {const} */ ([
      'TWO_FACTOR_ENCRYPTION_KEY',
      'SMTP_USER',
      'SMTP_PASSWORD',
      'MAIL_FROM',
      'DATABASE_PLATFORM_URL',
      'REDIS_URL',
    ])) {
      if (!cfg[key])
        ctx.addIssue({ code: 'custom', path: [key], message: 'is required in production' });
    }
    if (cfg.REDIS_URL && URL.canParse(cfg.REDIS_URL)) {
      const redis = new URL(cfg.REDIS_URL);
      if (!['redis:', 'rediss:'].includes(redis.protocol) || !redis.password) {
        ctx.addIssue({
          code: 'custom',
          path: ['REDIS_URL'],
          message: 'must be a Redis URL with a password in production',
        });
      }
    }
    if (!cfg.WEB_APP_URL.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_APP_URL'],
        message: 'must use https in production',
      });
    }
    // Production must refuse to start with weak secrets (docs/architecture/stack-and-structure.md).
    for (const key of /** @type {const} */ (['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'])) {
      if (cfg[key].length < MIN_SECRET_LENGTH || /change.?me|secret|example/i.test(cfg[key])) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `must be a random value of at least ${MIN_SECRET_LENGTH} characters in production`,
        });
      }
    }
    if (cfg.JWT_ACCESS_SECRET === cfg.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'must differ from JWT_ACCESS_SECRET',
      });
    }
  });

/** @typedef {z.infer<typeof configSchema>} Config */

/**
 * Parses and validates configuration. Throws with a readable list of problems.
 * Error messages name the variable only, never its value, so secrets are not leaked to logs.
 * @param {Record<string, string | undefined>} env
 * @returns {Config}
 */
export function loadConfig(env) {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  return Object.freeze(result.data);
}
