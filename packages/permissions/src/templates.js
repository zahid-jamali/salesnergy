// @ts-check
// Starting templates for a new company (docs/product/roles-and-hierarchy.md). The company can rename,
// copy and change all of them later, except that the Owner role always has everything.
// Business logic must never check these names; it checks permissions only.

/** @typedef {import('./resolve.js').Grant} Grant */

/** @param {string} key @param {import('./scopes.js').Scope | null} [scope] @returns {Grant} */
const allow = (key, scope = null) => ({ key, effect: 'allow', scope });

/**
 * @type {ReadonlyArray<{ templateKey: string, name: string, description: string, isOwner?: boolean, grants: Grant[] }>}
 */
export const ROLE_TEMPLATES = Object.freeze([
  {
    templateKey: 'owner',
    name: 'Owner',
    description: 'Everything in the company, including billing and security.',
    isOwner: true,
    grants: [],
  },
  {
    templateKey: 'company_manager',
    name: 'Company Manager',
    description: 'Company settings, users and roles (not billing).',
    grants: [
      allow('company.settings.view'),
      allow('company.settings.update'),
      allow('company.ui.manage'),
      allow('company.user.view', 'all'),
      allow('company.user.manage', 'all'),
      allow('company.role.view'),
      allow('company.role.manage'),
      allow('company.hierarchy.view'),
      allow('company.hierarchy.manage'),
      allow('company.audit.view', 'all'),
      allow('company.file.view', 'all'),
      allow('company.file.upload'),
      allow('company.file.delete', 'all'),
      allow('crm.customer.view', 'all'),
      allow('crm.customer.manage', 'all'),
      allow('crm.customer.assign', 'all'),
      allow('crm.deal.view', 'all'),
      allow('crm.deal.manage', 'all'),
      allow('crm.deal.assign', 'all'),
      allow('crm.pipeline.manage'),
      allow('catalog.product.view'),
      allow('catalog.product.manage'),
      allow('catalog.product.cost'),
    ],
  },
  {
    templateKey: 'sales_director',
    name: 'Sales Director',
    description: 'All sales work, targets for managers and approvals.',
    grants: [
      allow('company.user.view', 'team'),
      allow('company.hierarchy.view'),
      allow('company.file.view', 'team'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'team'),
      allow('crm.customer.manage', 'team'),
      allow('crm.customer.assign', 'team'),
      allow('crm.deal.view', 'team'),
      allow('crm.deal.manage', 'team'),
      allow('crm.deal.assign', 'team'),
      allow('catalog.product.view'),
      allow('catalog.product.cost'),
    ],
  },
  {
    templateKey: 'sales_manager',
    name: 'Sales Manager',
    description: "Own team's deals, quotations, targets and approvals.",
    grants: [
      allow('company.user.view', 'team'),
      allow('company.hierarchy.view'),
      allow('company.file.view', 'team'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'team'),
      allow('crm.customer.manage', 'team'),
      allow('crm.customer.assign', 'team'),
      allow('crm.deal.view', 'team'),
      allow('crm.deal.manage', 'team'),
      allow('crm.deal.assign', 'team'),
      allow('catalog.product.view'),
      allow('catalog.product.cost'),
    ],
  },
  {
    templateKey: 'sales_executive',
    name: 'Sales Executive',
    description: 'Own customers, deals, quotations and orders.',
    grants: [
      allow('company.user.view', 'own'),
      allow('company.file.view', 'own'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'own'),
      allow('crm.customer.manage', 'own'),
      allow('crm.deal.view', 'own'),
      allow('crm.deal.manage', 'own'),
      allow('catalog.product.view'),
    ],
  },
  {
    templateKey: 'operations_manager',
    name: 'Operations Manager',
    description: 'Fulfilment, vendors, purchase orders, goods receipt and delivery.',
    grants: [
      allow('company.user.view', 'department'),
      allow('company.hierarchy.view'),
      allow('company.file.view', 'department'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'all'),
      allow('catalog.product.view'),
      allow('catalog.product.manage'),
      allow('catalog.product.cost'),
    ],
  },
  {
    templateKey: 'operations_executive',
    name: 'Operations Executive',
    description: 'Day-to-day fulfilment and delivery work.',
    grants: [
      allow('company.user.view', 'own'),
      allow('company.file.view', 'own'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'all'),
      allow('catalog.product.view'),
    ],
  },
  {
    templateKey: 'finance_manager',
    name: 'Finance Manager',
    description: 'Invoices, payments, bills, ledger and reports, including period lock.',
    grants: [
      allow('company.user.view', 'department'),
      allow('company.hierarchy.view'),
      allow('company.billing.view'),
      allow('company.file.view', 'department'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'all'),
      allow('crm.customer.manage', 'all'),
      allow('crm.deal.view', 'all'),
      allow('catalog.product.view'),
      allow('catalog.product.cost'),
    ],
  },
  {
    templateKey: 'accountant',
    name: 'Accountant',
    description: 'Invoices, payments, bills and ledger entries.',
    grants: [
      allow('company.user.view', 'own'),
      allow('company.file.view', 'own'),
      allow('company.file.upload'),
      allow('company.file.delete', 'own'),
      allow('crm.customer.view', 'all'),
      allow('catalog.product.view'),
    ],
  },
  {
    templateKey: 'auditor',
    name: 'Auditor',
    description: 'Read-only reports and activity log.',
    grants: [
      allow('company.settings.view'),
      allow('company.user.view', 'all'),
      allow('company.role.view'),
      allow('company.hierarchy.view'),
      allow('company.audit.view', 'all'),
      allow('company.file.view', 'all'),
      allow('crm.customer.view', 'all'),
      allow('crm.deal.view', 'all'),
      allow('catalog.product.view'),
      allow('catalog.product.cost'),
    ],
  },
]);

/** Default levels, top first. Exactly one top level (the owner level). */
export const DEFAULT_LEVELS = Object.freeze([
  'Owner',
  'Company Manager',
  'Sales Director',
  'Sales Manager',
  'Sales Executive',
]);

/** Default functional teams for the `department` scope. */
export const DEFAULT_DEPARTMENTS = Object.freeze(['Sales', 'Operations', 'Finance']);
