import { describe, expect, it } from 'vitest';
import { buildKnexConfig, MIGRATIONS_DIR, MIGRATIONS_SCHEMA } from './index.js';

describe('buildKnexConfig', () => {
  it('builds a pg config with migrations in their own schema', () => {
    const config = buildKnexConfig('postgres://u:p@localhost:5432/db');
    expect(config.client).toBe('pg');
    expect(config.connection).toBe('postgres://u:p@localhost:5432/db');
    expect(config.migrations?.directory).toBe(MIGRATIONS_DIR);
    expect(config.migrations?.schemaName).toBe(MIGRATIONS_SCHEMA);
  });

  it('rejects a missing URL', () => {
    expect(() => buildKnexConfig(undefined)).toThrow(/Invalid database URL/);
  });

  it('rejects a non-postgres URL', () => {
    expect(() => buildKnexConfig('mysql://u:p@localhost/db')).toThrow(/postgres:\/\//);
  });
});
