// Unit tests for password policy, token helpers and secret encryption.
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { hashPassword, passwordProblem, verifyPassword } from './password.js';
import { createSecretBox } from './secret-box.js';
import { createTokenService, newOpaqueToken, parseOpaqueToken, sameHash } from './tokens.js';

describe('password policy', () => {
  it('accepts a long, uncommon password', () => {
    expect(passwordProblem('river-tiger-77-lamp')).toBeNull();
  });

  it.each([
    ['short1', /at least 10/],
    ['x'.repeat(129), /at most 128/],
    ['Password123', /too common/],
    ['Pakistan786!', /too common/],
    ['aaaaaaaaaaaa', /too easy/],
    ['1234567890abc', /too easy/],
  ])('rejects %s', (pw, reason) => {
    expect(passwordProblem(pw)).toMatch(reason);
  });

  it('rejects passwords containing the email name, company code or own name', () => {
    expect(passwordProblem('zahidjamali-2026', { email: 'zahidjamali@x.com' })).toMatch(
      /name, email/,
    );
    expect(passwordProblem('my-ab3k-office-pw', { companyCode: 'AB3K' })).toMatch(/company code/);
    expect(passwordProblem('bilal-strong-pass', { fullName: 'Bilal Ahmed' })).toMatch(/name/);
  });
});

describe('argon2id hashing', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword('river-tiger-77-lamp');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, 'river-tiger-77-lamp')).toBe(true);
    expect(await verifyPassword(hash, 'river-tiger-77-lamP')).toBe(false);
  });

  it('treats a malformed hash or oversized input as a wrong password', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
    const hash = await hashPassword('river-tiger-77-lamp');
    expect(await verifyPassword(hash, 'x'.repeat(10_000))).toBe(false);
  });
});

describe('opaque tokens', () => {
  it('round-trips and never contains the stored hash', () => {
    const tenantId = randomUUID();
    const id = randomUUID();
    const { token, hash } = newOpaqueToken(tenantId, id);
    expect(token).not.toContain(hash);
    const parsed = parseOpaqueToken(token);
    expect(parsed).toMatchObject({ tenantId, id });
    expect(sameHash(parsed.secretHash, hash)).toBe(true);
  });

  it.each([
    undefined,
    '',
    'a.b.c',
    `${randomUUID()}.${randomUUID()}`,
    `x.${randomUUID()}.${'a'.repeat(43)}`,
  ])('rejects malformed token %s', (t) => {
    expect(parseOpaqueToken(t)).toBeNull();
  });

  it('compares hashes safely', () => {
    expect(sameHash('ab', 'ab')).toBe(true);
    expect(sameHash('ab', 'ac')).toBe(false);
    expect(sameHash('', '')).toBe(false);
    expect(sameHash('ab', 'abcd')).toBe(false);
  });
});

describe('access and challenge tokens', () => {
  const tokens = createTokenService({ JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret' });
  const ids = { userId: randomUUID(), tenantId: randomUUID(), sessionId: randomUUID() };

  it('verifies its own access token', async () => {
    const t = await tokens.signAccessToken(ids);
    expect(await tokens.verifyAccessToken(t)).toEqual(ids);
  });

  it('does not accept a challenge token as an access token, or the other way round', async () => {
    const challenge = await tokens.signChallengeToken(ids);
    expect(await tokens.verifyAccessToken(challenge)).toBeNull();
    const access = await tokens.signAccessToken(ids);
    expect(await tokens.verifyChallengeToken(access)).toBeNull();
  });

  it('rejects a token signed with another key or for another audience', async () => {
    const other = createTokenService({ JWT_ACCESS_SECRET: 'another-secret-another-secret-xx' });
    expect(await tokens.verifyAccessToken(await other.signAccessToken(ids))).toBeNull();
    const key = new TextEncoder().encode('unit-test-secret-unit-test-secret');
    const platform = await new SignJWT({ tid: ids.tenantId, sid: ids.sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('salesnergy')
      .setAudience('platform')
      .setSubject(ids.userId)
      .setExpirationTime('5m')
      .sign(key);
    expect(await tokens.verifyAccessToken(platform)).toBeNull();
  });

  it('rejects an unsigned (alg none) token', async () => {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${enc({ alg: 'none' })}.${enc({ sub: ids.userId, tid: ids.tenantId, sid: ids.sessionId, aud: 'company', iss: 'salesnergy' })}.`;
    expect(await tokens.verifyAccessToken(none)).toBeNull();
  });
});

describe('secret box', () => {
  it('encrypts and decrypts, and detects tampering', () => {
    const box = createSecretBox(randomBytes(32));
    const sealed = box.seal('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(sealed)).toBe('JBSWY3DPEHPK3PXP');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => createSecretBox(randomBytes(31))).toThrow(/32 bytes/);
  });
});
