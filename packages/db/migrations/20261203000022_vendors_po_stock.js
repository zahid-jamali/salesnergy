// Goal 17: vendors, vendor contacts, purchase orders, goods receipts, stock movements and serials.
// See docs/planning/goal-17-plan.md.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table document_number_series
      drop constraint if exists document_number_series_doc_type_check;
    alter table document_number_series
      add constraint document_number_series_doc_type_check
      check (doc_type in ('quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order', 'goods_receipt'));

    create or replace function next_document_number(p_doc_type text)
    returns text
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
      v_reset int;
      v_year int;
      v_row public.document_number_series%rowtype;
      v_number int;
    begin
      if v_tenant is null then
        raise exception 'no company context';
      end if;

      select fiscal_year_start_month into v_reset
      from public.company_profiles
      where tenant_id = v_tenant;
      v_year := public.fiscal_year_of((now() at time zone 'Asia/Karachi')::date, coalesce(v_reset, 7));

      insert into public.document_number_series (tenant_id, doc_type, prefix, fiscal_year)
      values (
        v_tenant,
        p_doc_type,
        case p_doc_type
          when 'quotation' then 'QT'
          when 'sales_order' then 'SO'
          when 'invoice' then 'INV'
          when 'delivery_note' then 'DN'
          when 'goods_receipt' then 'GRN'
          else 'PO'
        end,
        v_year
      )
      on conflict (tenant_id, doc_type) do nothing;

      select * into v_row from public.document_number_series
      where tenant_id = v_tenant and doc_type = p_doc_type for update;
      if v_row.fiscal_year <> v_year then
        v_row.fiscal_year := v_year;
        v_row.next_number := 1;
      end if;
      v_number := v_row.next_number;
      update public.document_number_series
      set next_number = v_number + 1, fiscal_year = v_row.fiscal_year, updated_at = now()
      where tenant_id = v_tenant and doc_type = p_doc_type;
      return v_row.prefix || '-' || v_row.fiscal_year || '-' || lpad(v_number::text, v_row.padding, '0');
    end
    $$;

    create table vendors (
      id                  uuid primary key default gen_random_uuid(),
      tenant_id           uuid not null references tenants (id) on delete restrict,
      name                text not null check (length(btrim(name)) between 1 and 200),
      name_key            text not null check (length(name_key) between 1 and 200),
      ntn                 text check (ntn is null or length(ntn) <= 30),
      strn                text check (strn is null or length(strn) <= 30),
      phone               text check (phone is null or length(phone) <= 30),
      phone_key           text check (phone_key is null or length(phone_key) <= 30),
      email               text check (email is null or length(email) <= 254),
      website             text check (website is null or length(website) <= 254),
      city                text check (city is null or length(city) <= 100),
      address             text check (address is null or length(address) <= 500),
      payment_terms_days  integer not null default 0 check (payment_terms_days between 0 and 365),
      notes               text check (notes is null or length(notes) <= 2000),
      status              text not null default 'active' check (status in ('active', 'archived')),
      version             integer not null default 1,
      created_by          uuid,
      created_at          timestamptz not null default now(),
      updated_at          timestamptz not null default now(),
      constraint vendors_tenant_id_id_key unique (tenant_id, id),
      constraint vendors_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create unique index vendors_tenant_ntn_key on vendors (tenant_id, ntn) where ntn is not null;
    create index vendors_tenant_name_key_idx on vendors (tenant_id, name_key);
    create index vendors_tenant_phone_key_idx on vendors (tenant_id, phone_key) where phone_key is not null;
    create index vendors_tenant_email_idx on vendors (tenant_id, lower(email)) where email is not null;

    create table vendor_contacts (
      id           uuid primary key default gen_random_uuid(),
      tenant_id    uuid not null references tenants (id) on delete restrict,
      vendor_id    uuid not null,
      full_name    text not null check (length(btrim(full_name)) between 1 and 200),
      designation  text check (designation is null or length(designation) <= 100),
      email        text check (email is null or length(email) <= 254),
      phone        text check (phone is null or length(phone) <= 30),
      is_primary   boolean not null default false,
      notes        text check (notes is null or length(notes) <= 1000),
      created_by   uuid,
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now(),
      constraint vendor_contacts_tenant_id_id_key unique (tenant_id, id),
      constraint vendor_contacts_vendor_fkey foreign key (tenant_id, vendor_id) references vendors (tenant_id, id) on delete restrict,
      constraint vendor_contacts_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index vendor_contacts_tenant_vendor_idx on vendor_contacts (tenant_id, vendor_id);
    create unique index vendor_contacts_one_primary_key on vendor_contacts (tenant_id, vendor_id) where is_primary;

    create table purchase_orders (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      vendor_id         uuid not null,
      sales_order_id    uuid,
      status            text not null default 'draft'
                        check (status in ('draft', 'pending_approval', 'approved', 'sent', 'partially_received', 'received', 'cancelled')),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal          numeric(18,2) not null default 0,
      tax_total         numeric(18,2) not null default 0,
      grand_total       numeric(18,2) not null default 0,
      -- Value in the company base currency, fixed when the PO is submitted (rate 1 for the same currency).
      -- The approval limit is compared with base_total.
      base_currency     char(3) check (base_currency is null or base_currency ~ '^[A-Z]{3}$'),
      base_rate         numeric(18,6) check (base_rate is null or base_rate > 0),
      base_total        numeric(18,2),
      expected_date     date,
      delivery_address  text check (delivery_address is null or length(delivery_address) <= 500),
      notes             text check (notes is null or length(notes) <= 4000),
      submitted_by      uuid,
      submitted_at      timestamptz,
      approved_by       uuid,
      approved_at       timestamptz,
      rejected_reason   text check (rejected_reason is null or length(rejected_reason) <= 1000),
      sent_at           timestamptz,
      cancelled_at      timestamptz,
      cancel_reason     text check (cancel_reason is null or length(cancel_reason) <= 1000),
      version           integer not null default 1,
      created_by        uuid,
      updated_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint purchase_orders_tenant_id_id_key unique (tenant_id, id),
      constraint purchase_orders_tenant_number_key unique (tenant_id, number),
      constraint purchase_orders_vendor_fkey foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
      constraint purchase_orders_sales_order_fkey foreign key (tenant_id, sales_order_id) references sales_orders (tenant_id, id),
      constraint purchase_orders_submitted_by_fkey foreign key (tenant_id, submitted_by) references users (tenant_id, id),
      constraint purchase_orders_approved_by_fkey foreign key (tenant_id, approved_by) references users (tenant_id, id),
      constraint purchase_orders_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint purchase_orders_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id),
      constraint purchase_orders_cancel_reason check (status <> 'cancelled' or cancel_reason is not null),
      constraint purchase_orders_base_total check (status in ('draft', 'cancelled') or base_total is not null),
      -- Nobody approves a PO they created, last edited or submitted (also checked in the service).
      constraint purchase_orders_no_self_approval check (
        approved_by is null or (
          approved_by is distinct from created_by
          and approved_by is distinct from updated_by
          and approved_by is distinct from submitted_by
        )
      )
    );
    create index purchase_orders_tenant_vendor_idx on purchase_orders (tenant_id, vendor_id);
    create index purchase_orders_tenant_status_idx on purchase_orders (tenant_id, status);
    create index purchase_orders_tenant_so_idx on purchase_orders (tenant_id, sales_order_id) where sales_order_id is not null;
    create index purchase_orders_tenant_created_idx on purchase_orders (tenant_id, created_at desc);

    create table purchase_order_lines (
      id                  uuid primary key default gen_random_uuid(),
      tenant_id           uuid not null references tenants (id) on delete restrict,
      purchase_order_id   uuid not null,
      position            integer not null check (position between 1 and 5000),
      sales_order_line_id uuid,
      product_id          uuid,
      description         text not null check (length(btrim(description)) between 1 and 2000),
      quantity            numeric(18,3) not null check (quantity > 0),
      received_quantity   numeric(18,3) not null default 0 check (received_quantity >= 0 and received_quantity <= quantity),
      unit                text not null check (length(unit) between 1 and 20),
      unit_cost           numeric(18,2) not null check (unit_cost >= 0),
      currency            char(3) not null check (currency ~ '^[A-Z]{3}$'),
      tax_rate            numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      net_amount          numeric(18,2) not null,
      tax_amount          numeric(18,2) not null,
      total_amount        numeric(18,2) not null,
      constraint po_lines_tenant_id_id_key unique (tenant_id, id),
      constraint po_lines_po_fkey foreign key (tenant_id, purchase_order_id) references purchase_orders (tenant_id, id),
      constraint po_lines_so_line_fkey foreign key (tenant_id, sales_order_line_id) references sales_order_lines (tenant_id, id),
      constraint po_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index po_lines_po_idx on purchase_order_lines (tenant_id, purchase_order_id, position);

    create table goods_receipts (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      purchase_order_id uuid not null,
      received_date     date not null,
      notes             text check (notes is null or length(notes) <= 2000),
      received_by       uuid,
      created_at        timestamptz not null default now(),
      constraint goods_receipts_tenant_id_id_key unique (tenant_id, id),
      constraint goods_receipts_tenant_number_key unique (tenant_id, number),
      constraint goods_receipts_po_fkey foreign key (tenant_id, purchase_order_id) references purchase_orders (tenant_id, id),
      constraint goods_receipts_received_by_fkey foreign key (tenant_id, received_by) references users (tenant_id, id)
    );
    create index goods_receipts_po_idx on goods_receipts (tenant_id, purchase_order_id, created_at desc);

    create table goods_receipt_lines (
      id                      uuid primary key default gen_random_uuid(),
      tenant_id               uuid not null references tenants (id) on delete restrict,
      goods_receipt_id        uuid not null,
      purchase_order_line_id  uuid not null,
      product_id              uuid,
      description             text not null check (length(btrim(description)) between 1 and 2000),
      quantity                numeric(18,3) not null check (quantity > 0),
      constraint gr_lines_tenant_id_id_key unique (tenant_id, id),
      constraint gr_lines_gr_fkey foreign key (tenant_id, goods_receipt_id) references goods_receipts (tenant_id, id),
      constraint gr_lines_po_line_fkey foreign key (tenant_id, purchase_order_line_id) references purchase_order_lines (tenant_id, id),
      constraint gr_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index gr_lines_gr_idx on goods_receipt_lines (tenant_id, goods_receipt_id);

    create table stock_movements (
      id              uuid primary key default gen_random_uuid(),
      tenant_id       uuid not null references tenants (id) on delete restrict,
      product_id      uuid not null,
      movement_type   text not null check (movement_type in ('receipt', 'adjustment', 'delivery', 'return')),
      quantity_delta  numeric(18,3) not null check (quantity_delta <> 0),
      reference_type  text check (reference_type is null or length(reference_type) <= 40),
      reference_id    uuid,
      notes           text check (notes is null or length(notes) <= 1000),
      created_by      uuid,
      created_at      timestamptz not null default now(),
      constraint stock_movements_tenant_id_id_key unique (tenant_id, id),
      constraint stock_movements_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id),
      constraint stock_movements_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index stock_movements_product_idx on stock_movements (tenant_id, product_id, created_at desc);

    create table stock_serials (
      id                      uuid primary key default gen_random_uuid(),
      tenant_id               uuid not null references tenants (id) on delete restrict,
      product_id              uuid not null,
      serial_number           text not null check (length(btrim(serial_number)) between 1 and 120),
      status                  text not null default 'in_stock' check (status in ('in_stock', 'delivered', 'returned', 'written_off')),
      goods_receipt_line_id   uuid,
      purchase_order_id       uuid,
      notes                   text check (notes is null or length(notes) <= 500),
      created_by              uuid,
      created_at              timestamptz not null default now(),
      updated_at              timestamptz not null default now(),
      constraint stock_serials_tenant_id_id_key unique (tenant_id, id),
      constraint stock_serials_unique_key unique (tenant_id, product_id, serial_number),
      constraint stock_serials_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id),
      constraint stock_serials_gr_line_fkey foreign key (tenant_id, goods_receipt_line_id) references goods_receipt_lines (tenant_id, id),
      constraint stock_serials_po_fkey foreign key (tenant_id, purchase_order_id) references purchase_orders (tenant_id, id),
      constraint stock_serials_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index stock_serials_status_idx on stock_serials (tenant_id, status, product_id);

    -- One row per company. approval_limit is in the base currency; null = no limit.
    create table purchase_settings (
      tenant_id       uuid primary key references tenants (id) on delete restrict,
      approval_limit  numeric(18,2) check (approval_limit is null or approval_limit >= 0),
      version         integer not null default 1,
      updated_by      uuid,
      updated_at      timestamptz not null default now(),
      constraint purchase_settings_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id)
    );
    -- Existing companies start with no limit (before RLS is forced on the table).
    insert into purchase_settings (tenant_id) select id from tenants on conflict do nothing;
  `);

  for (const table of [
    'vendors',
    'vendor_contacts',
    'purchase_orders',
    'purchase_order_lines',
    'goods_receipts',
    'goods_receipt_lines',
    'stock_movements',
    'stock_serials',
    'purchase_settings',
  ]) {
    await enableTenantRls(knex, table);
  }

  await grantToApp(
    knex,
    'select, insert (tenant_id, name, name_key, ntn, strn, phone, phone_key, email, website, city, address, payment_terms_days, notes, created_by), ' +
      'update (name, name_key, ntn, strn, phone, phone_key, email, website, city, address, payment_terms_days, notes, status, version, updated_at)',
    'table vendors',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, vendor_id, full_name, designation, email, phone, is_primary, notes, created_by), ' +
      'update (full_name, designation, email, phone, is_primary, notes, updated_at), delete',
    'table vendor_contacts',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, vendor_id, sales_order_id, status, currency, subtotal, tax_total, grand_total, expected_date, delivery_address, notes, created_by, updated_by), ' +
      'update (vendor_id, sales_order_id, status, currency, subtotal, tax_total, grand_total, base_currency, base_rate, base_total, expected_date, delivery_address, notes, submitted_by, submitted_at, approved_by, approved_at, rejected_reason, sent_at, cancelled_at, cancel_reason, version, updated_by, updated_at)',
    'table purchase_orders',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, purchase_order_id, position, sales_order_line_id, product_id, description, quantity, received_quantity, unit, unit_cost, currency, tax_rate, net_amount, tax_amount, total_amount), ' +
      'update (received_quantity), delete',
    'table purchase_order_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, purchase_order_id, received_date, notes, received_by)',
    'table goods_receipts',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, goods_receipt_id, purchase_order_line_id, product_id, description, quantity)',
    'table goods_receipt_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, product_id, movement_type, quantity_delta, reference_type, reference_id, notes, created_by)',
    'table stock_movements',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, product_id, serial_number, status, goods_receipt_line_id, purchase_order_id, notes, created_by), ' +
      'update (status, notes, updated_at)',
    'table stock_serials',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, approval_limit, updated_by), update (approval_limit, version, updated_by, updated_at)',
    'table purchase_settings',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop table if exists purchase_settings;
    drop table if exists stock_serials;
    drop table if exists stock_movements;
    drop table if exists goods_receipt_lines;
    drop table if exists goods_receipts;
    drop table if exists purchase_order_lines;
    drop table if exists purchase_orders;
    drop table if exists vendor_contacts;
    drop table if exists vendors;
  `);
}
