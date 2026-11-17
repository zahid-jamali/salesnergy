import { describe, expect, it } from 'vitest';
import { buildKnexConfig, MIGRATIONS_DIR } from './index.js';

describe('buildKnexConfig', () => {
  it('builds a pg config from DATABASE_URL', () => {
    const config = buildKnexConfig({ DATABASE_URL: 'postgres://u:p@localhost:5432/db' });
    expect(config.client).toBe('pg');
    expect(config.connection).toBe('postgres://u:p@localhost:5432/db');
    expect(config.migrations?.directory).toBe(MIGRATIONS_DIR);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => buildKnexConfig({})).toThrow(/Invalid database config/);
  });

  it('rejects a non-postgres URL', () => {
    expect(() => buildKnexConfig({ DATABASE_URL: 'mysql://u:p@localhost/db' })).toThrow(
      /postgres:\/\//,
    );
  });
});
