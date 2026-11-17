// @ts-check
import { randomInt } from 'node:crypto';

// Letters and digits that are easy to read aloud and type: no 0/O, 1/I/L.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 4;

/** Format accepted at login and stored in `tenants.code` (the DB allows any A-Z/0-9). */
export const COMPANY_CODE_PATTERN = /^[A-Z0-9]{4}$/;

/**
 * Generates a random company code. Uniqueness is enforced by the database; retry on conflict.
 * @returns {string}
 */
export function generateCompanyCode() {
  let code = '';
  for (let i = 0; i < LENGTH; i += 1) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/**
 * Normalises user input (trims, upper-cases). Returns null when the result is not a valid code.
 * @param {unknown} input
 * @returns {string | null}
 */
export function normalizeCompanyCode(input) {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  return COMPANY_CODE_PATTERN.test(code) ? code : null;
}
