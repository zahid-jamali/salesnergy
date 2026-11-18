// @ts-check
import { hkdfSync } from 'node:crypto';

/**
 * Key that encrypts 2FA secrets at rest. Production config requires TWO_FACTOR_ENCRYPTION_KEY; in
 * development a key is derived from JWT_ACCESS_SECRET so local setup stays simple.
 * @param {{ TWO_FACTOR_ENCRYPTION_KEY?: string, JWT_ACCESS_SECRET: string }} config
 */
export function twoFactorKey(config) {
  if (config.TWO_FACTOR_ENCRYPTION_KEY)
    return Buffer.from(config.TWO_FACTOR_ENCRYPTION_KEY, 'base64');
  return Buffer.from(hkdfSync('sha256', config.JWT_ACCESS_SECRET, 'salesnergy', '2fa-dev-key', 32));
}
