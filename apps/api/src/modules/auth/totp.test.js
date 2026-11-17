import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  currentStep,
  generateTotpSecret,
  hotp,
  otpauthUrl,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B test key (SHA-1): ASCII "12345678901234567890".
const RFC_KEY = Buffer.from('12345678901234567890');
const RFC_SECRET = base32Encode(RFC_KEY);

describe('totp', () => {
  it('round-trips base32', () => {
    const buf = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });

  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ])('matches RFC 6238 vector at t=%i', (t, expected) => {
    expect(hotp(RFC_KEY, Math.floor(t / 30), 8)).toBe(expected);
  });

  it('accepts the current code and one step of drift, nothing older', () => {
    const nowMs = 1_700_000_000_000;
    const step = currentStep(nowMs);
    const code = (s) => hotp(RFC_KEY, s);
    expect(verifyTotp(RFC_SECRET, code(step), { nowMs })).toBe(step);
    expect(verifyTotp(RFC_SECRET, code(step - 1), { nowMs })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, code(step + 1), { nowMs })).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, code(step - 2), { nowMs })).toBeNull();
  });

  it('refuses a code from a step that was already used (replay)', () => {
    const nowMs = 1_700_000_000_000;
    const step = currentStep(nowMs);
    expect(verifyTotp(RFC_SECRET, hotp(RFC_KEY, step), { nowMs, lastUsedStep: step })).toBeNull();
  });

  it('rejects malformed codes', () => {
    expect(verifyTotp(RFC_SECRET, '12345')).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef')).toBeNull();
    expect(verifyTotp(RFC_SECRET, undefined)).toBeNull();
  });

  it('makes 160-bit secrets and an otpauth link', () => {
    const secret = generateTotpSecret();
    expect(base32Decode(secret)).toHaveLength(20);
    const url = otpauthUrl({ secret, accountName: 'AB3K ali@example.com' });
    expect(url).toMatch(/^otpauth:\/\/totp\/Salesnergy%3AAB3K%20ali%40example\.com\?secret=/);
  });
});
