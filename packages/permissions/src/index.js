// @ts-check
// Permission keys, data scopes, role templates and the rules that combine them. Shared by API and web.
export { PERMISSIONS, PLATFORM_PERMISSIONS, isPermissionKey } from './keys.js';
export { SCOPES, isScope, combineScopes, scopeCovers } from './scopes.js';
export { allPermissions, resolvePermissions, can, visibleFields } from './resolve.js';
export { ROLE_TEMPLATES, DEFAULT_LEVELS, DEFAULT_DEPARTMENTS } from './templates.js';
export { PLATFORM_PRESETS, resolvePlatformPermissions } from './platform.js';
