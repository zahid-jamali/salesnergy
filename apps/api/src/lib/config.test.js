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

  it('fails when required values are missing and names them', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*JWT_ACCESS_SECRET/);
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

  it('accepts strong production secrets', () => {
    const config = loadConfig({
      ...base,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: strong('a'),
      JWT_REFRESH_SECRET: strong('b'),
    });
    expect(config.NODE_ENV).toBe('production');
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
