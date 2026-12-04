import {
  createCustomerSchema,
  createProductSchema,
  customerNameKey,
  phoneKey,
  vendorCreateSchema,
} from '@salesnergy/shared';

export const DATASETS = {
  customers: {
    feature: 'sales',
    view: 'crm.customer.view',
    manage: 'crm.customer.manage',
    scoped: true,
    fields: [
      'name',
      'ntn',
      'strn',
      'phone',
      'email',
      'website',
      'industry',
      'city',
      'address',
      'notes',
    ],
    required: ['name'],
    schema: createCustomerSchema,
    refs: [
      ['customer_contacts', 'customer_id'],
      ['deals', 'customer_id'],
      ['quotations', 'customer_id'],
      ['sales_orders', 'customer_id'],
      ['invoices', 'customer_id'],
      ['credit_notes', 'customer_id'],
      ['receipts', 'customer_id'],
    ],
  },
  products: {
    feature: 'sales',
    view: 'catalog.product.view',
    manage: 'catalog.product.manage',
    fields: ['name', 'sku', 'description', 'unit', 'salePrice', 'currency', 'taxRate'],
    required: ['name', 'salePrice'],
    schema: createProductSchema,
    refs: [
      'quotation_lines',
      'sales_order_lines',
      'purchase_order_lines',
      'goods_receipt_lines',
      'stock_movements',
      'stock_serials',
      'delivery_note_lines',
      'delivery_return_lines',
      'invoice_lines',
    ].map((table) => [table, 'product_id']),
  },
  vendors: {
    feature: 'operations',
    view: 'ops.vendor.view',
    manage: 'ops.vendor.manage',
    fields: [
      'name',
      'ntn',
      'strn',
      'phone',
      'email',
      'website',
      'city',
      'address',
      'paymentTermsDays',
      'notes',
    ],
    required: ['name'],
    schema: vendorCreateSchema,
    refs: ['vendor_contacts', 'purchase_orders', 'bills', 'vendor_payments'].map((table) => [
      table,
      'vendor_id',
    ]),
  },
  sales: { feature: 'sales', view: 'sales.order.view', scoped: true },
};

function duplicateKeys(dataset, input) {
  const byName = [
    'name',
    dataset === 'products' ? input.name.trim().toLowerCase() : customerNameKey(input.name),
  ];
  if (dataset === 'products')
    return input.sku ? [['sku', input.sku.trim().toLowerCase()]] : [byName];
  return [
    byName,
    ['ntn', input.ntn?.trim().toLowerCase()],
    ['email', input.email?.toLowerCase()],
    ['phone', phoneKey(input.phone)],
  ].filter(([, value]) => value);
}

export async function previewRows(trx, dataset, rows, mapping) {
  const definition = DATASETS[dataset];
  const parsed = [];
  const errors = [];
  for (const { row, cells } of rows) {
    const values = {};
    for (const [field, index] of Object.entries(mapping)) {
      const value = cells[index]?.trim();
      if (value)
        values[field] = field === 'paymentTermsDays' && /^\d+$/.test(value) ? Number(value) : value;
    }
    const valid = definition.schema.safeParse(values);
    if (!valid.success) {
      const problem = valid.error.issues[0];
      errors.push({
        row,
        code: 'invalid',
        message: `${problem.path.join('.') || 'Row'}: ${problem.message}`,
      });
      continue;
    }
    parsed.push({ row, input: valid.data, keys: duplicateKeys(dataset, valid.data) });
  }
  const expressions =
    dataset === 'products'
      ? { name: 'lower(btrim(name))', sku: 'lower(btrim(sku))' }
      : { name: 'name_key', ntn: 'lower(btrim(ntn))', email: 'lower(email)', phone: 'phone_key' };
  const seen = new Set();
  for (const [key, expression] of Object.entries(expressions)) {
    const values = [
      ...new Set(
        parsed.flatMap(({ keys }) => keys.filter(([k]) => k === key).map(([, value]) => value)),
      ),
    ];
    if (!values.length) continue;
    const existing = await trx(dataset)
      .whereRaw(`${expression} = any(?::text[])`, [values])
      .select(trx.raw(`${expression} as value`));
    for (const { value } of existing) seen.add(`${key}:${value}`);
  }
  const validRows = [];
  for (const { row, input, keys } of parsed) {
    if (keys.some(([key, value]) => seen.has(`${key}:${value}`))) {
      errors.push({
        row,
        code: 'duplicate',
        message: 'This row matches another record and will be skipped.',
      });
      continue;
    }
    for (const [key, value] of keys) seen.add(`${key}:${value}`);
    validRows.push({ row, input });
  }
  return { validRows, errors: errors.sort((a, b) => a.row - b.row) };
}

export async function lockRollbackRecords(trx, dataset, records) {
  const rows = await trx(dataset)
    .whereIn(
      'id',
      records.map((r) => r.id),
    )
    .orderBy('id')
    .forUpdate()
    .select('id', 'version');
  const initial = new Map(records.map(({ id, version }) => [id, version]));
  if (rows.length !== records.length || rows.some(({ id, version }) => initial.get(id) !== version))
    return false;
  for (const [table, column] of DATASETS[dataset].refs) {
    if (
      await trx(table)
        .whereIn(
          column,
          rows.map((r) => r.id),
        )
        .first(column)
    )
      return false;
  }
  return true;
}
