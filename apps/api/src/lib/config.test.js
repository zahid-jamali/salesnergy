import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'dev-access',
  JWT_REFRESH_SECRET: 'dev-refresh',
};
const strong = (c) => c.repeat(40);

describe('loadConfig', () => {
  it('applies defaults in development', () => {
    const config = loadConfig(base);
    expect(config.NODE_ENV).toBe('development');
    expect(config.API_PORT).toBe(4000);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('supports explicitly binding the API to loopback', () => {
    expect(loadConfig({ ...base, API_HOST: '127.0.0.1' }).API_HOST).toBe('127.0.0.1');
  });

  it('fails when required values are missing and names them', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*JWT_ACCESS_SECRET/);
  });

  it('defaults outgoing mail to Google SMTP with STARTTLS', () => {
    const config = loadConfig(base);
    expect(config.SMTP_HOST).toBe('smtp.gmail.com');
    expect(config.SMTP_PORT).toBe(587);
    expect(config.SMTP_SECURE).toBe(false);
  });

  it('reads SMTP overrides', () => {
    const config = loadConfig({ ...base, SMTP_PORT: '465', SMTP_SECURE: 'true' });
    expect(config.SMTP_PORT).toBe(465);
    expect(config.SMTP_SECURE).toBe(true);
  });

  it('runs without Redis', () => {
    expect(loadConfig({ ...base, REDIS_URL: undefined }).REDIS_URL).toBeUndefined();
  });

  it('refuses weak secrets in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('refuses placeholder-looking secrets in production', () => {
    const placeholder = 'change-me-' + strong('x');
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: placeholder,
        JWT_REFRESH_SECRET: strong('b'),
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('refuses identical access and refresh secrets in production', () => {
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: strong('a'),
        JWT_REFRESH_SECRET: strong('a'),
      }),
    ).toThrow(/must differ/);
  });

  const productionReady = {
    ...base,
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: strong('a'),
    JWT_REFRESH_SECRET: strong('b'),
    TWO_FACTOR_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    SMTP_USER: 'mailer@example.com',
    SMTP_PASSWORD: 'app-password',
    MAIL_FROM: 'Salesnergy <mailer@example.com>',
    WEB_APP_URL: 'https://app.salesnergy.example',
    DATABASE_PLATFORM_URL: 'postgres://p:p@localhost:5432/db',
    REDIS_URL: 'redis://:test-password@localhost:6379',
  };

  it('accepts a complete production config', () => {
    expect(loadConfig(productionReady).NODE_ENV).toBe('production');
  });

  it.each([
    'TWO_FACTOR_ENCRYPTION_KEY',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'MAIL_FROM',
    'DATABASE_PLATFORM_URL',
    'REDIS_URL',
  ])('requires %s in production', (key) => {
    expect(() => loadConfig({ ...productionReady, [key]: undefined })).toThrow(
      new RegExp(`${key}: is required in production`),
    );
  });

  it('requires authenticated Redis in production', () => {
    expect(() => loadConfig({ ...productionReady, REDIS_URL: base.REDIS_URL })).toThrow(
      /REDIS_URL: must be a Redis URL with a password/,
    );
  });

  it('requires https for the web app in production', () => {
    expect(() =>
      loadConfig({ ...productionReady, WEB_APP_URL: 'http://app.salesnergy.example' }),
    ).toThrow(/WEB_APP_URL: must use https/);
  });

  it('rejects a 2FA key that is not 32 bytes', () => {
    expect(() =>
      loadConfig({ ...base, TWO_FACTOR_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') }),
    ).toThrow(/TWO_FACTOR_ENCRYPTION_KEY/);
  });

  it('never puts secret values in the error message', () => {
    const value = 'tooShortButSensitive';
    try {
      loadConfig({ ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: value });
      throw new Error('expected loadConfig to throw');
    } catch (err) {
      expect(err.message).not.toContain(value);
    }
  });
});
