// @ts-check
// Salesnergy team permissions. super_user has every platform permission; a platform_manager has only the
// permissions of the presets the super user gave them (docs/product/roles-and-hierarchy.md).
import { PLATFORM_PERMISSIONS } from './keys.js';

/** Preset -> platform permission keys. Billing and Product never see company business data. */
export const PLATFORM_PRESETS = Object.freeze({
  support: Object.freeze([
    'platform.tenant.view',
    'platform.tenant.manage',
    'platform.support.access',
  ]),
  billing: Object.freeze([
    'platform.payment.verify',
    'platform.tenant.view',
    'platform.tenant.manage',
    'platform.package.manage',
  ]),
  product: Object.freeze(['platform.tenant.view', 'platform.package.manage']),
});

/**
 * @param {{ role: string, presets?: string[] | null }} user
 * @returns {string[]} platform permission keys the user holds
 */
export function resolvePlatformPermissions(user) {
  if (user.role === 'super_user') return Object.keys(PLATFORM_PERMISSIONS);
  if (user.role !== 'platform_manager') return [];
  const keys = new Set();
  for (const preset of user.presets ?? []) {
    const list = Object.hasOwn(PLATFORM_PRESETS, preset) ? PLATFORM_PRESETS[preset] : [];
    for (const key of list) if (Object.hasOwn(PLATFORM_PERMISSIONS, key)) keys.add(key);
  }
  return [...keys];
}
