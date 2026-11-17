// @ts-check
import pino from 'pino';

// Never log passwords, tokens, OTPs or bank details (docs/rules/security.md).
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.otpCode',
  '*.secret',
  // In case a config object is ever logged.
  '*.SMTP_PASSWORD',
  '*.JWT_ACCESS_SECRET',
  '*.JWT_REFRESH_SECRET',
  '*.DATABASE_URL',
  '*.accountNumber',
  '*.iban',
];

/**
 * @param {{ LOG_LEVEL: string, NODE_ENV: string }} config
 * @param {import('pino').DestinationStream} [destination]
 */
export function createLogger(config, destination) {
  return pino(
    {
      level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      base: { service: 'api' },
    },
    destination,
  );
}
