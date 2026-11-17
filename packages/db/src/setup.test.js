import { describe, expect, it, vi } from 'vitest';
import { parseConnectionUrl } from './setup.js';

describe('parseConnectionUrl', () => {
  it('reads user, password and database', () => {
    expect(
      parseConnectionUrl('postgres://sn_app:long-password-1@localhost:5432/salesnergy', 'X'),
    ).toEqual({ user: 'sn_app', password: 'long-password-1', database: 'salesnergy' });
  });

  it('rejects unsafe role or database names', () => {
    expect(() =>
      parseConnectionUrl('postgres://bad%22name:long-password-1@localhost/db', 'X'),
    ).toThrow(/user name/);
    expect(() => parseConnectionUrl('postgres://ok:long-password-1@localhost/Bad-Db', 'X')).toThrow(
      /database name/,
    );
  });

  it('rejects short passwords in production without echoing them', () => {
    try {
      parseConnectionUrl('postgres://ok:shortpw@localhost/db', 'DATABASE_URL');
      throw new Error('expected to throw');
    } catch (err) {
      expect(err.message).toMatch(/DATABASE_URL: password .* in production/);
      expect(err.message).not.toContain('shortpw');
    }
  });

  it('only warns about short passwords in development', () => {
    const warn = vi.fn();
    const result = parseConnectionUrl('postgres://ok:shortpw@localhost/db', 'DATABASE_URL', {
      strict: false,
      warn,
    });
    expect(result.password).toBe('shortpw');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).not.toContain('shortpw');
  });

  it('always refuses a missing password', () => {
    expect(() =>
      parseConnectionUrl('postgres://ok@localhost/db', 'DATABASE_URL', { strict: false }),
    ).toThrow(/password is missing/);
  });
});
