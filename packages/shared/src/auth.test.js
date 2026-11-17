// @ts-check
import { describe, expect, it } from 'vitest';
import { normalizePhone, signupSchema, verifyOtpSchema } from './auth.js';

describe('normalizePhone', () => {
  it('converts Pakistani 03XX format to +923XX', () => {
    expect(normalizePhone('03001234567')).toBe('+923001234567');
    expect(normalizePhone('0300 1234567')).toBe('+923001234567');
    expect(normalizePhone('0321-9876543')).toBe('+923219876543');
  });

  it('converts Pakistani 923XX without plus to +923XX', () => {
    expect(normalizePhone('923001234567')).toBe('+923001234567');
  });

  it('preserves valid +923XX', () => {
    expect(normalizePhone('+923001234567')).toBe('+923001234567');
  });
});

describe('signupSchema', () => {
  const valid = {
    fullName: 'Ali Khan',
    email: 'ali@company.com',
    phone: '0300 1234567',
    password: 'CorrectHorseBattery123!',
    acceptTerms: true,
  };

  it('validates a correct signup payload and normalizes phone', () => {
    const res = signupSchema.safeParse(valid);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.phone).toBe('+923001234567');
      expect(res.data.fullName).toBe('Ali Khan');
    }
  });

  it('rejects invalid email', () => {
    const res = signupSchema.safeParse({ ...valid, email: 'not-an-email' });
    expect(res.success).toBe(false);
  });

  it('rejects non-Pakistani or malformed mobile number', () => {
    const res = signupSchema.safeParse({ ...valid, phone: '04231234567' });
    expect(res.success).toBe(false);
  });

  it('rejects short passwords', () => {
    const res = signupSchema.safeParse({ ...valid, password: 'short' });
    expect(res.success).toBe(false);
  });

  it('rejects unaccepted terms', () => {
    const res = signupSchema.safeParse({ ...valid, acceptTerms: false });
    expect(res.success).toBe(false);
  });

  it('rejects non-empty honeypot field', () => {
    const res = signupSchema.safeParse({ ...valid, honeypot: 'bot spam' });
    expect(res.success).toBe(false);
  });
});

describe('verifyOtpSchema', () => {
  it('accepts 6-digit codes', () => {
    expect(verifyOtpSchema.safeParse({ code: '123456' }).success).toBe(true);
  });

  it('rejects non-digit or wrong length codes', () => {
    expect(verifyOtpSchema.safeParse({ code: '12345' }).success).toBe(false);
    expect(verifyOtpSchema.safeParse({ code: '1234567' }).success).toBe(false);
    expect(verifyOtpSchema.safeParse({ code: 'abcdef' }).success).toBe(false);
  });
});
