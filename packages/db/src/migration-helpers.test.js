import { describe, expect, it, vi } from 'vitest';
import { enableTenantRls, grantToApp } from './migration-helpers.js';

const fakeKnex = () => ({ raw: vi.fn((sql) => sql) });

describe('migration helpers', () => {
  it('builds grants and policies for valid names', () => {
    const k = fakeKnex();
    expect(grantToApp(k, 'select, update (name)', 'table tenants')).toContain('grant select');
    expect(grantToApp(k, 'execute', 'function auth_find_login(text, text)')).toContain('execute');
    expect(enableTenantRls(k, 'users')).toContain('force row level security');
  });

  it('refuses names that could inject SQL', () => {
    const k = fakeKnex();
    expect(() => enableTenantRls(k, 'users; drop table tenants')).toThrow(/invalid table/);
    expect(() => enableTenantRls(k, 'users', "x' or true --")).toThrow(/invalid column/);
    expect(() => grantToApp(k, "select'; drop", 'table users')).toThrow(/invalid privileges/);
    expect(() => grantToApp(k, 'select', 'table users to public')).toThrow(/invalid target/);
    expect(k.raw).not.toHaveBeenCalled();
  });
});
