import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLE_TEMPLATES,
  allPermissions,
  can,
  combineScopes,
  isPermissionKey,
  resolvePermissions,
  scopeCovers,
  visibleFields,
} from './index.js';

const allow = (key, scope = null) => ({ key, effect: 'allow', scope });
const deny = (key) => ({ key, effect: 'deny', scope: null });

describe('permission keys', () => {
  it('all follow module.resource.action', () => {
    for (const key of Object.keys(PERMISSIONS)) expect(key).toMatch(/^[a-z]+\.[a-z_]+\.[a-z_]+$/);
  });

  it('templates only use known keys and give scoped keys a scope', () => {
    for (const t of ROLE_TEMPLATES) {
      for (const g of t.grants) {
        expect(isPermissionKey(g.key), `${t.templateKey}: ${g.key}`).toBe(true);
        expect(g.scope !== null).toBe(PERMISSIONS[g.key].scoped);
      }
    }
    expect(ROLE_TEMPLATES.filter((t) => t.isOwner)).toHaveLength(1);
  });

  it('defaults Goal 21 reports and bank reconciliation to their assigned roles', () => {
    const access = (key) =>
      ROLE_TEMPLATES.filter((template) =>
        can(resolvePermissions(template.grants, { isOwner: template.isOwner }), key),
      ).map((template) => template.templateKey);
    expect(access('finance.report.view')).toEqual([
      'owner',
      'company_manager',
      'finance_manager',
      'accountant',
      'auditor',
    ]);
    expect(access('finance.bank.reconcile')).toEqual([
      'owner',
      'company_manager',
      'finance_manager',
      'accountant',
    ]);
  });
});

describe('combineScopes', () => {
  it('keeps the widest of the ranked scopes and keeps department alongside', () => {
    expect(combineScopes(['own', 'team'])).toEqual(['team']);
    expect(combineScopes(['own', 'direct'])).toEqual(['direct']);
    expect(combineScopes(['own', 'department'])).toEqual(['own', 'department']);
    expect(combineScopes(['team', 'all', 'own'])).toEqual(['all']);
  });
});

describe('resolvePermissions', () => {
  it('unites roles and keeps the widest scope', () => {
    const p = resolvePermissions([
      allow('company.user.view', 'own'),
      allow('company.user.view', 'team'),
      allow('company.role.view'),
    ]);
    expect(p).toEqual({ 'company.user.view': ['team'], 'company.role.view': null });
  });

  it('lets an explicit deny in any role win', () => {
    const p = resolvePermissions([allow('company.user.view', 'all'), deny('company.user.view')]);
    expect(can(p, 'company.user.view')).toBe(false);
  });

  it('ignores unknown keys and scoped keys without a scope', () => {
    const p = resolvePermissions([
      allow('platform.tenant.delete'),
      allow('company.user.view', null),
    ]);
    expect(p).toEqual({});
  });

  it('ignores a scope on an unscoped key', () => {
    expect(resolvePermissions([allow('company.role.view', 'own')])).toEqual({
      'company.role.view': null,
    });
  });

  it('gives the owner everything with the widest scope, whatever the grants say', () => {
    const p = resolvePermissions([deny('company.user.view')], { isOwner: true });
    expect(p).toEqual(allPermissions());
    expect(p['company.user.view']).toEqual(['all']);
  });
});

describe('scopeCovers (no giving out more than you have)', () => {
  it.each([
    [['all'], 'department', true],
    [['team'], 'own', true],
    [['team'], 'direct', true],
    [['direct'], 'team', false],
    [['team'], 'department', false],
    [['own', 'department'], 'department', true],
    [['team'], 'all', false],
    [null, null, true],
    [null, 'own', false],
    [['own'], null, false],
  ])('held %j covers %s: %s', (held, wanted, expected) => {
    expect(scopeCovers(held, wanted)).toBe(expected);
  });
});

describe('visibleFields', () => {
  it('drops fields the user may not see', () => {
    const record = { id: 1, price: 100, cost: 70, margin: 30 };
    const rules = { cost: 'sales.quotation.cost.view', margin: 'sales.quotation.cost.view' };
    expect(visibleFields(record, {}, rules)).toEqual({ id: 1, price: 100 });
    expect(visibleFields(record, { 'sales.quotation.cost.view': null }, rules)).toEqual(record);
  });
});

describe('platform permissions', () => {
  it('super user has all, managers only their presets, unknown roles nothing', async () => {
    const { resolvePlatformPermissions, PLATFORM_PERMISSIONS } = await import('./index.js');
    expect(resolvePlatformPermissions({ role: 'super_user' })).toEqual(
      Object.keys(PLATFORM_PERMISSIONS),
    );
    expect(resolvePlatformPermissions({ role: 'platform_manager', presets: ['billing'] })).toEqual([
      'platform.payment.verify',
      'platform.tenant.view',
      'platform.tenant.manage',
      'platform.package.manage',
    ]);
    expect(
      resolvePlatformPermissions({ role: 'platform_manager', presets: ['support', 'nope'] }),
    ).toEqual(['platform.tenant.view', 'platform.tenant.manage', 'platform.support.access']);
    expect(resolvePlatformPermissions({ role: 'owner', presets: ['billing'] })).toEqual([]);
  });

  it('company roles can never hold platform keys', () => {
    expect(isPermissionKey('platform.payment.verify')).toBe(false);
  });
});
