// @ts-check
// One-time recovery codes for platform users (shown once, stored only as sha256).
import { randomInt } from 'node:crypto';
import { sha256 } from './tokens.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** e.g. 'K7MQ2-XR4PD' */
export function newRecoveryCode() {
  let s = '';
  for (let i = 0; i < 10; i += 1) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** Hash that is stored and compared; ignores dashes, spaces and case. @param {string} code */
export const recoveryHash = (code) => sha256(code.replace(/[\s-]/g, '').toUpperCase());
