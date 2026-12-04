// @ts-check
// Every permission key in the product (`module.resource.action`). Shared by the API (guards) and the web
// app (showing or hiding controls). New features add their keys here with the `add-permission` skill.
//
// scoped: the permission is given with a data scope (own, direct, team, department, all) that limits
//         WHOSE records it covers. Unscoped permissions are simply on or off.
// field:  a field-level permission (for example cost or margin) on top of the record permission.

/** @typedef {{ label: string, scoped: boolean, field?: boolean }} PermissionInfo */

/** @type {Readonly<Record<string, PermissionInfo>>} */
export const PERMISSIONS = Object.freeze({
  'company.settings.view': { label: 'See company settings', scoped: false },
  'company.settings.update': { label: 'Change company settings', scoped: false },
  'company.ui.manage': {
    label: 'Change how the app looks for the company (text size, words, menus, logo)',
    scoped: false,
  },

  'company.user.view': { label: 'See users', scoped: true },
  'company.user.manage': { label: 'Add, change and deactivate users', scoped: true },

  'company.role.view': { label: 'See roles and what they allow', scoped: false },
  'company.role.manage': {
    label: 'Create and change roles, and give roles to users',
    scoped: false,
  },

  'company.hierarchy.view': {
    label: 'See levels, departments and who reports to whom',
    scoped: false,
  },
  'company.hierarchy.manage': {
    label: 'Change levels, departments and who reports to whom',
    scoped: false,
  },

  'company.audit.view': { label: 'See the activity log', scoped: true },

  'company.billing.view': {
    label: 'See subscription, package limits and usage',
    scoped: false,
  },
  'company.billing.manage': {
    label: 'Request plan upgrade or update billing contact',
    scoped: false,
  },

  'company.file.view': { label: 'See and download files', scoped: true },
  'company.file.upload': { label: 'Upload files within company limits', scoped: false },
  'company.file.delete': { label: 'Delete files to free storage quota', scoped: true },

  // Customers (CRM accounts) and their contact people. Scope follows the customer's owner.
  'crm.customer.view': { label: 'See customers and their contact people', scoped: true },
  'crm.customer.manage': {
    label: 'Add and change customers and their contact people',
    scoped: true,
  },
  'crm.customer.assign': { label: 'Give a customer to another salesperson', scoped: true },

  // Deals and the pipeline. Scope follows the deal's owner.
  'crm.deal.view': { label: 'See deals and their history', scoped: true },
  'crm.deal.manage': {
    label: 'Add and change deals, move stages, add notes, tasks and files',
    scoped: true,
  },
  'crm.deal.assign': { label: 'Give a deal to another salesperson', scoped: true },
  'crm.pipeline.manage': { label: 'Change the pipeline stages', scoped: false },

  // Quotations. Scope follows the quotation owner (the deal owner when it was made).
  'sales.quotation.view': { label: 'See quotations', scoped: true },
  'sales.quotation.manage': {
    label: "Make, edit, submit, send, revise quotations and record the customer's answer",
    scoped: true,
  },
  'sales.quotation.approve': { label: 'Approve quotations that need approval', scoped: true },
  'sales.quotation.cost': {
    label: 'See cost prices and margin on quotations',
    scoped: false,
    field: true,
  },

  // Sales orders (scope follows the order owner) and sales targets (scope follows the target's person).
  'sales.order.view': { label: 'See sales orders', scoped: true },
  'sales.order.manage': {
    label: 'Make sales orders from final quotations, edit drafts, confirm and cancel',
    scoped: true,
  },
  'sales.target.view': { label: 'See sales targets and progress', scoped: true },
  'sales.target.manage': { label: 'Set sales targets for people in your scope', scoped: true },

  // Products, brands and prices (company-wide lists, so not scoped).
  'catalog.product.view': { label: 'See products, brands and sale prices', scoped: false },
  'catalog.product.manage': {
    label: 'Add and change products, brands and prices',
    scoped: false,
  },
  'catalog.product.cost': {
    label: 'See and change cost prices',
    scoped: false,
    field: true,
  },

  // Operations: vendors, purchase orders, goods receipts and stock (shared company queue).
  'ops.vendor.view': { label: 'See vendors and their contact people', scoped: false },
  'ops.vendor.manage': { label: 'Add and change vendors and their contact people', scoped: false },
  'ops.purchase_order.view': { label: 'See purchase orders and goods receipts', scoped: false },
  'ops.purchase_order.manage': {
    label: 'Create, edit, submit, send and cancel purchase orders',
    scoped: false,
  },
  'ops.purchase_order.approve': {
    label: 'Approve or reject purchase orders',
    scoped: false,
  },
  'ops.stock.view': { label: 'See stock on hand, serial numbers and movements', scoped: false },
  'ops.stock.manage': { label: 'Receive goods against purchase orders', scoped: false },
  'ops.stock.adjust': { label: 'Adjust and write off stock', scoped: false },
  'ops.delivery.view': { label: 'See delivery notes and returns', scoped: false },
  'ops.delivery.manage': {
    label: 'Create delivery notes, record proof and returns',
    scoped: false,
  },

  // Finance (goal 19): company-wide, so unscoped.
  'finance.account.view': { label: 'See the chart of accounts and fiscal periods', scoped: false },
  'finance.account.manage': { label: 'Add and change accounts in the chart', scoped: false },
  'finance.period.manage': { label: 'Lock and unlock fiscal periods', scoped: false },
  'finance.journal.view': {
    label: 'See journals, the general ledger and the trial balance',
    scoped: false,
  },
  'finance.journal.post': { label: 'Post manual journals and reversals', scoped: false },
  'finance.invoice.view': { label: 'See invoices and credit notes', scoped: false },
  'finance.invoice.manage': {
    label: 'Make, edit and post invoices and credit notes',
    scoped: false,
  },
  // Finance (goal 20): payments, bills and expenses. Company-wide, so unscoped.
  'finance.receipt.view': {
    label: 'See customer receipts, cheques and money accounts',
    scoped: false,
  },
  'finance.receipt.manage': {
    label: 'Record, post and void receipts, clear or bounce cheques, move money between accounts',
    scoped: false,
  },
  'finance.payable.view': { label: 'See vendor bills and vendor payments', scoped: false },
  'finance.payable.manage': {
    label: 'Make, post and void vendor bills and payments',
    scoped: false,
  },
  'finance.payable.approve': {
    label: 'Approve bills and expenses above the approval limit',
    scoped: false,
  },
  'finance.expense.view': { label: 'See expenses and petty cash', scoped: false },
  'finance.expense.manage': { label: 'Record, post and void expenses', scoped: false },
  'data.batch.import': { label: 'Import company records in bulk', scoped: false },
  'data.batch.export': { label: 'Export company records in bulk', scoped: false },
  'desk.company.publish': { label: 'Manage company announcements and holidays', scoped: false },
  'desk.workspace.use': { label: 'Use My Desk', scoped: false },
  'chat.workspace.use': { label: 'Use internal chat', scoped: false },
  'chat.channel.manage': { label: 'Manage private chat channels', scoped: false },
  'notifications.inbox.use': { label: 'Use the notification centre', scoped: false },
  'finance.report.view': {
    label: 'See financial reports, statements, ageing, books and tax summaries',
    scoped: false,
  },
  'finance.bank.reconcile': {
    label: 'Import bank statements and reconcile bank accounts',
    scoped: false,
  },
});

// Salesnergy team (platform) permissions. They are NOT part of the company catalog above, so no company
// role can ever hold them (isPermissionKey rejects them). Platform users get them in goal 9 through
// their own login (token audience 'platform'), never through a company token.
/** @type {Readonly<Record<string, PermissionInfo>>} */
export const PLATFORM_PERMISSIONS = Object.freeze({
  'platform.payment.verify': {
    label: 'Review and approve bank transfer proofs in billing queue',
    scoped: false,
  },
  'platform.tenant.view': {
    label: 'View company list and details',
    scoped: false,
  },
  'platform.tenant.manage': {
    label: 'Suspend or reactivate companies, manage company overrides',
    scoped: false,
  },
  'platform.package.manage': {
    label: 'Create and edit packages',
    scoped: false,
  },
  'platform.user.manage': {
    label: 'Invite and manage platform managers and their presets',
    scoped: false,
  },
  'platform.support.access': {
    label: 'Access consented company diagnostics',
    scoped: false,
  },
  'platform.audit.view': {
    label: 'View platform audit log',
    scoped: false,
  },
});

/** @param {string} key */
export function isPermissionKey(key) {
  return Object.hasOwn(PERMISSIONS, key);
}
