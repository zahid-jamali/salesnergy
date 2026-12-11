import { can } from '@salesnergy/permissions';
import { financeSections } from '../finance/helpers.js';

export function workspaceMenu(permissions = {}, availability, config) {
  const allowed = (key) => can(permissions, key);
  const team =
    allowed('company.user.view') &&
    (allowed('company.user.manage') ||
      permissions['company.user.view']?.some((scope) => scope !== 'own'));
  const show = (module) => !config.hiddenModules.includes(module);
  const word = (key, fallback) => `${config.labels[key] ?? fallback}s`;
  const links = (entries) =>
    entries.filter(([, , permitted]) => permitted).map(([to, label]) => ({ to, label }));
  const groups = [
    [
      'Sales',
      show('sales') &&
        availability?.workspace?.sales &&
        links([
          ['/customers', word('customer', 'Customer'), allowed('crm.customer.view')],
          ['/deals', word('deal', 'Deal'), allowed('crm.deal.view')],
          ['/quotations', word('quotation', 'Quotation'), allowed('sales.quotation.view')],
          ['/sales-orders', word('salesOrder', 'Sales order'), allowed('sales.order.view')],
          ['/targets', 'Targets', allowed('sales.target.view')],
        ]),
    ],
    [
      'Operations',
      show('operations') &&
        availability?.workspace?.operations &&
        links([
          ['/vendors', word('vendor', 'Vendor'), allowed('ops.vendor.view')],
          ['/purchase-orders', 'Purchase orders', allowed('ops.purchase_order.view')],
          ['/delivery-notes', 'Delivery notes', allowed('ops.delivery.view')],
          ['/stock', 'Stock', allowed('ops.stock.view')],
        ]),
    ],
    [
      'Finance',
      show('finance') &&
        availability?.workspace?.finance &&
        links([['/finance', 'Finance', financeSections(allowed).length > 0]]),
    ],
    [
      'Reports and files',
      show('reports') &&
        links([
          ['/reports/sales', 'Sales report', availability?.salesReport],
          ['/data-exchange', 'Import and export', availability?.files],
        ]),
    ],
    [
      'Company',
      links([
        ['/products', word('product', 'Product'), allowed('catalog.product.view')],
        ['/team', 'Team', team],
        ['/billing', 'Billing', allowed('company.billing.view')],
        ['/settings', 'Settings', allowed('company.settings.view')],
      ]),
    ],
  ];
  return groups.filter(([, items]) => items?.length).map(([label, items]) => ({ label, items }));
}
