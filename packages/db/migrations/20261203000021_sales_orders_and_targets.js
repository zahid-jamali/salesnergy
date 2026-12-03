// Goal 16: sales orders made from accepted quotations (with a snapshot of owner, team path and margin
// for targets) and sales targets per person and period. See docs/planning/goal-16-plan.md.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table sales_orders (
      id                      uuid primary key default gen_random_uuid(),
      tenant_id               uuid not null references tenants (id) on delete restrict,
      number                  text not null check (length(number) between 1 and 40),
      quotation_id            uuid not null,
      quotation_version_id    uuid not null,
      deal_id                 uuid not null,
      customer_id             uuid not null,
      owner_id                uuid not null,
      owner_name              text not null check (length(owner_name) <= 200),
      -- The owner and every manager above them when the order was made, nearest first.
      team_path               uuid[] not null check (cardinality(team_path) between 1 and 50),
      department_id           uuid,
      status                  text not null default 'draft'
                              check (status in ('draft', 'confirmed', 'in_fulfilment', 'partially_delivered', 'delivered', 'invoiced', 'closed', 'cancelled')),
      currency                char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal                numeric(18,2) not null,
      discount_total          numeric(18,2) not null,
      net_total               numeric(18,2) not null,
      tax_total               numeric(18,2) not null,
      grand_total             numeric(18,2) not null,
      cost_total              numeric(18,2) not null default 0,
      margin_percent          numeric(9,2),
      base_currency           char(3) not null check (base_currency ~ '^[A-Z]{3}$'),
      base_rate               numeric(18,6) check (base_rate is null or base_rate > 0),
      base_net_total          numeric(18,2),
      customer_reference      text check (customer_reference is null or length(customer_reference) <= 100),
      expected_delivery_date  date,
      delivery_address        text check (delivery_address is null or length(delivery_address) <= 500),
      notes                   text check (notes is null or length(notes) <= 4000),
      confirmed_at            timestamptz,
      cancelled_at            timestamptz,
      cancel_reason           text check (cancel_reason is null or length(cancel_reason) <= 1000),
      version                 integer not null default 1,
      created_by              uuid,
      created_at              timestamptz not null default now(),
      updated_at              timestamptz not null default now(),
      constraint sales_orders_tenant_id_id_key unique (tenant_id, id),
      constraint sales_orders_tenant_number_key unique (tenant_id, number),
      constraint sales_orders_one_per_quotation_key unique (tenant_id, quotation_id),
      constraint sales_orders_quotation_fkey foreign key (tenant_id, quotation_id) references quotations (tenant_id, id),
      constraint sales_orders_version_fkey foreign key (tenant_id, quotation_version_id) references quotation_versions (tenant_id, id),
      constraint sales_orders_deal_fkey foreign key (tenant_id, deal_id) references deals (tenant_id, id),
      constraint sales_orders_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint sales_orders_owner_fkey foreign key (tenant_id, owner_id) references users (tenant_id, id),
      constraint sales_orders_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint sales_orders_confirmed_value check (status in ('draft', 'cancelled') or (confirmed_at is not null and base_net_total is not null)),
      constraint sales_orders_cancel_reason check (status <> 'cancelled' or cancel_reason is not null)
    );
    create index sales_orders_tenant_owner_idx on sales_orders (tenant_id, owner_id);
    create index sales_orders_tenant_status_idx on sales_orders (tenant_id, status);
    create index sales_orders_tenant_created_idx on sales_orders (tenant_id, created_at desc);
    create index sales_orders_tenant_confirmed_idx on sales_orders (tenant_id, confirmed_at) where confirmed_at is not null;
    create index sales_orders_team_path_idx on sales_orders using gin (team_path);

    create table sales_order_lines (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      order_id          uuid not null,
      position          integer not null check (position between 1 and 5000),
      section_title     text not null check (length(section_title) <= 200),
      brand_id          uuid,
      brand_name        text check (brand_name is null or length(brand_name) <= 100),
      product_id        uuid,
      description       text not null check (length(description) between 1 and 2000),
      quantity          numeric(18,3) not null check (quantity > 0),
      unit              text not null check (length(unit) between 1 and 20),
      unit_price        numeric(18,2) not null check (unit_price >= 0),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      discount_percent  numeric(5,2) not null default 0,
      tax_rate          numeric(5,2) not null default 0,
      gross_amount      numeric(18,2) not null,
      discount_amount   numeric(18,2) not null,
      net_amount        numeric(18,2) not null,
      tax_amount        numeric(18,2) not null,
      total_amount      numeric(18,2) not null,
      cost_amount       numeric(18,2),
      constraint sales_order_lines_tenant_id_id_key unique (tenant_id, id),
      constraint sales_order_lines_order_fkey foreign key (tenant_id, order_id) references sales_orders (tenant_id, id),
      constraint sales_order_lines_brand_fkey foreign key (tenant_id, brand_id) references brands (tenant_id, id),
      constraint sales_order_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index sales_order_lines_order_idx on sales_order_lines (tenant_id, order_id, position);

    create table sales_targets (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants (id) on delete restrict,
      user_id       uuid not null,
      period_kind   text not null check (period_kind in ('3m', '6m', '12m', 'custom')),
      period_start  date not null,
      period_end    date not null,
      amount        numeric(18,2) not null check (amount >= 0),
      currency      char(3) not null check (currency ~ '^[A-Z]{3}$'),
      notes         text check (notes is null or length(notes) <= 1000),
      set_by        uuid,
      version       integer not null default 1,
      created_at    timestamptz not null default now(),
      updated_at    timestamptz not null default now(),
      constraint sales_targets_tenant_id_id_key unique (tenant_id, id),
      constraint sales_targets_one_per_period_key unique (tenant_id, user_id, period_start, period_end),
      constraint sales_targets_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id),
      constraint sales_targets_set_by_fkey foreign key (tenant_id, set_by) references users (tenant_id, id),
      constraint sales_targets_period_check check (period_end >= period_start and period_end <= period_start + interval '366 days')
    );
    create index sales_targets_tenant_period_idx on sales_targets (tenant_id, period_start, period_end);
  `);

  for (const table of ['sales_orders', 'sales_order_lines', 'sales_targets']) {
    await enableTenantRls(knex, table);
  }
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, quotation_id, quotation_version_id, deal_id, customer_id, owner_id, owner_name, team_path, department_id, ' +
      'currency, subtotal, discount_total, net_total, tax_total, grand_total, cost_total, margin_percent, base_currency, base_rate, base_net_total, ' +
      'customer_reference, expected_delivery_date, delivery_address, notes, created_by), ' +
      'update (status, base_rate, base_net_total, customer_reference, expected_delivery_date, delivery_address, notes, confirmed_at, cancelled_at, ' +
      'cancel_reason, version, updated_at)',
    'table sales_orders',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, order_id, position, section_title, brand_id, brand_name, product_id, description, quantity, unit, unit_price, ' +
      'currency, discount_percent, tax_rate, gross_amount, discount_amount, net_amount, tax_amount, total_amount, cost_amount)',
    'table sales_order_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, user_id, period_kind, period_start, period_end, amount, currency, notes, set_by), ' +
      'update (period_kind, amount, notes, set_by, version, updated_at), delete',
    'table sales_targets',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(
    'drop table if exists sales_targets; drop table if exists sales_order_lines; drop table if exists sales_orders;',
  );
}
