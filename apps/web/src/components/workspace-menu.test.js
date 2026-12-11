import { describe, expect, it } from 'vitest';
import { resolvePermissions, ROLE_TEMPLATES } from '@salesnergy/permissions';
import { workspaceMenu } from './workspace-menu.js';

const config = { labels: {}, hiddenModules: [] };
const availability = { workspace: { sales: true, operations: true, finance: true } };
const grantsFor = (key) => {
  const role = ROLE_TEMPLATES.find(({ templateKey }) => templateKey === key);
  return resolvePermissions(role.grants, { isOwner: role.isOwner });
};
const paths = (permissions, options = availability, ui = config) =>
  workspaceMenu(permissions, options, ui).flatMap(({ items }) => items.map(({ to }) => to));

describe('workspace menu', () => {
  it('keeps an executive out of other departments and self-only team tools', () => {
    const visible = paths(grantsFor('sales_executive'));
    expect(visible).toEqual(
      expect.arrayContaining(['/customers', '/deals', '/quotations', '/sales-orders']),
    );
    for (const path of ['/team', '/finance', '/billing', '/settings', '/vendors'])
      expect(visible).not.toContain(path);
  });

  it.each([
    ['sales_director', '/targets', '/finance'],
    ['sales_manager', '/team', '/billing'],
    ['operations_executive', '/delivery-notes', '/finance'],
    ['finance_manager', '/finance', '/delivery-notes'],
  ])('uses the effective permissions of %s', (role, yes, no) => {
    expect(paths(grantsFor(role))).toContain(yes);
    expect(paths(grantsFor(role))).not.toContain(no);
  });

  it('keeps purchase orders available to finance managers with that cross-team grant', () => {
    expect(paths(grantsFor('finance_manager'))).toContain('/purchase-orders');
  });

  it('honours company visibility, package availability, labels and limited custom grants', () => {
    const permissions = {
      'crm.customer.view': ['own'],
      'ops.vendor.view': ['all'],
      'finance.invoice.view': ['all'],
    };
    const menu = workspaceMenu(
      permissions,
      { workspace: { sales: true, operations: true, finance: false } },
      { labels: { customer: 'Client' }, hiddenModules: ['operations'] },
    );
    expect(menu).toEqual([{ label: 'Sales', items: [{ to: '/customers', label: 'Clients' }] }]);
    expect(paths({})).toEqual([]);
  });
});
