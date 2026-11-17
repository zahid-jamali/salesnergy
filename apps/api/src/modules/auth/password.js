// @ts-check
// Password hashing (argon2id) and the password policy.
import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@salesnergy/shared';

export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH };

// OWASP-recommended argon2id settings (memory 19 MiB, 2 passes).
const HASH_OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

// Common passwords and patterns people pick. Not exhaustive; length does most of the work.
const COMMON = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'passw0rd',
  'p@ssw0rd',
  'p@ssword',
  'qwerty',
  'qwerty123',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '1234567890',
  '0123456789',
  '12345678910',
  '1q2w3e4r5t',
  '1qaz2wsx3edc',
  'iloveyou',
  'welcome',
  'welcome123',
  'admin',
  'admin123',
  'administrator',
  'letmein',
  'football',
  'cricket',
  'pakistan',
  'pakistan123',
  'pakistan786',
  'karachi',
  'lahore',
  'islamabad',
  'salesnergy',
  'abc123',
  'abcdefghij',
  'changeme',
  'default',
  'secret',
  'sunshine',
  'princess',
  'dragon',
  'monkey',
  'master',
  'superman',
]);

/**
 * Returns a plain-language reason the password is not allowed, or null when it is fine.
 * @param {string} password
 * @param {{ email?: string | null, companyCode?: string | null, fullName?: string | null }} [context]
 */
export function passwordProblem(password, context = {}) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  const lower = password.toLowerCase();
  const stripped = lower.replace(/[^a-z0-9@]/g, '');
  if (COMMON.has(lower) || COMMON.has(stripped) || COMMON.has(stripped.replace(/\d+$/, ''))) {
    return 'This password is too common. Choose something harder to guess.';
  }
  if (/^(.)\1+$/.test(password) || /^(?:0123456789|1234567890|abcdefghij)/i.test(password)) {
    return 'This password is too easy to guess.';
  }
  const personal = [
    context.email?.split('@')[0],
    context.companyCode,
    ...(context.fullName?.split(/\s+/) ?? []),
  ]
    .filter((v) => typeof v === 'string' && v.length >= 4)
    .map((v) => /** @type {string} */ (v).toLowerCase());
  if (personal.some((p) => lower.includes(p))) {
    return 'Do not use your name, email or company code in the password.';
  }
  return null;
}

/** @param {string} password */
export function hashPassword(password) {
  return argon2.hash(password, HASH_OPTIONS);
}

/**
 * @param {string} hash
 * @param {string} password
 */
export async function verifyPassword(hash, password) {
  if (typeof password !== 'string' || password.length > PASSWORD_MAX_LENGTH) return false;
  try {
    return await argon2.verify(hash, password);
  } catch {
    // Malformed hash: treat as a wrong password, never as success.
    return false;
  }
}

/** @type {Promise<string> | undefined} */
let dummyHash;

/**
 * Verifies against a throw-away hash so a login for an unknown account takes as long as a real one.
 * @param {string} password
 */
export async function verifyDummyPassword(password) {
  dummyHash ??= hashPassword(randomBytes(24).toString('hex'));
  await verifyPassword(await dummyHash, password);
  return false;
}
