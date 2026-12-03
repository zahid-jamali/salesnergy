// Goal 18: delivery notes, proof of delivery, serials, returns and sales order status sync.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table delivery_notes (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      sales_order_id    uuid not null,
      status            text not null default 'dispatched'
                        check (status in ('dispatched', 'delivered', 'cancelled')),
      delivery_date     date not null,
      delivery_address  text check (delivery_address is null or length(delivery_address) <= 500),
      driver_name       text check (driver_name is null or length(driver_name) <= 120),
      vehicle_no        text check (vehicle_no is null or length(vehicle_no) <= 60),
      notes             text check (notes is null or length(notes) <= 2000),
      delivered_at      timestamptz,
      receiver_name     text check (receiver_name is null or length(receiver_name) <= 200),
      receiver_phone    text check (receiver_phone is null or length(receiver_phone) <= 30),
      proof_notes       text check (proof_notes is null or length(proof_notes) <= 1000),
      proof_file_id     uuid,
      cancelled_at      timestamptz,
      cancel_reason     text check (cancel_reason is null or length(cancel_reason) <= 1000),
      version           integer not null default 1,
      created_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint delivery_notes_tenant_id_id_key unique (tenant_id, id),
      constraint delivery_notes_tenant_number_key unique (tenant_id, number),
      constraint delivery_notes_so_fkey foreign key (tenant_id, sales_order_id) references sales_orders (tenant_id, id),
      -- The proof file foreign key is (tenant_id, proof_file_id); it is added by the next migration,
      -- which first gives tenant_files its (tenant_id, id) key.
      constraint delivery_notes_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint delivery_notes_delivered_check check (
        status <> 'delivered' or (delivered_at is not null and receiver_name is not null and length(btrim(receiver_name)) > 0)
      ),
      constraint delivery_notes_cancelled_check check (
        status <> 'cancelled' or (cancelled_at is not null and cancel_reason is not null and length(btrim(cancel_reason)) >= 3)
      )
    );
    create index delivery_notes_so_idx on delivery_notes (tenant_id, sales_order_id, created_at desc);

    create table delivery_note_lines (
      id                   uuid primary key default gen_random_uuid(),
      tenant_id            uuid not null references tenants (id) on delete restrict,
      delivery_note_id     uuid not null,
      sales_order_line_id  uuid not null,
      product_id           uuid,
      description          text not null check (length(btrim(description)) between 1 and 2000),
      quantity             numeric(18,3) not null check (quantity > 0),
      returned_quantity    numeric(18,3) not null default 0 check (returned_quantity >= 0 and returned_quantity <= quantity),
      unit                 text not null check (length(unit) between 1 and 20),
      constraint dn_lines_tenant_id_id_key unique (tenant_id, id),
      constraint dn_lines_dn_fkey foreign key (tenant_id, delivery_note_id) references delivery_notes (tenant_id, id),
      constraint dn_lines_so_line_fkey foreign key (tenant_id, sales_order_line_id) references sales_order_lines (tenant_id, id),
      constraint dn_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index dn_lines_dn_idx on delivery_note_lines (tenant_id, delivery_note_id);
    create index dn_lines_so_line_idx on delivery_note_lines (tenant_id, sales_order_line_id);

    create table delivery_note_serials (
      id                    uuid primary key default gen_random_uuid(),
      tenant_id             uuid not null references tenants (id) on delete restrict,
      delivery_note_line_id uuid not null,
      stock_serial_id       uuid not null,
      serial_number         text not null,
      returned              boolean not null default false,
      constraint dn_serials_tenant_id_id_key unique (tenant_id, id),
      constraint dn_serials_line_fkey foreign key (tenant_id, delivery_note_line_id) references delivery_note_lines (tenant_id, id),
      constraint dn_serials_stock_fkey foreign key (tenant_id, stock_serial_id) references stock_serials (tenant_id, id)
    );
    create index dn_serials_line_idx on delivery_note_serials (tenant_id, delivery_note_line_id);

    create table delivery_returns (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      delivery_note_id  uuid not null,
      return_date       date not null,
      reason            text not null check (length(btrim(reason)) between 3 and 1000),
      created_by        uuid,
      created_at        timestamptz not null default now(),
      constraint delivery_returns_tenant_id_id_key unique (tenant_id, id),
      constraint delivery_returns_dn_fkey foreign key (tenant_id, delivery_note_id) references delivery_notes (tenant_id, id),
      constraint delivery_returns_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index delivery_returns_dn_idx on delivery_returns (tenant_id, delivery_note_id);

    create table delivery_return_lines (
      id                    uuid primary key default gen_random_uuid(),
      tenant_id             uuid not null references tenants (id) on delete restrict,
      delivery_return_id    uuid not null,
      delivery_note_line_id uuid not null,
      product_id            uuid,
      quantity              numeric(18,3) not null check (quantity > 0),
      constraint dr_lines_tenant_id_id_key unique (tenant_id, id),
      constraint dr_lines_return_fkey foreign key (tenant_id, delivery_return_id) references delivery_returns (tenant_id, id),
      constraint dr_lines_dn_line_fkey foreign key (tenant_id, delivery_note_line_id) references delivery_note_lines (tenant_id, id),
      constraint dr_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index dr_lines_return_idx on delivery_return_lines (tenant_id, delivery_return_id);
  `);

  for (const table of [
    'delivery_notes',
    'delivery_note_lines',
    'delivery_note_serials',
    'delivery_returns',
    'delivery_return_lines',
  ]) {
    await enableTenantRls(knex, table);
  }

  await grantToApp(
    knex,
    'select, insert (tenant_id, number, sales_order_id, status, delivery_date, delivery_address, driver_name, vehicle_no, notes, created_by), ' +
      'update (status, delivered_at, receiver_name, receiver_phone, proof_notes, proof_file_id, cancelled_at, cancel_reason, version, updated_at)',
    'table delivery_notes',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, delivery_note_id, sales_order_line_id, product_id, description, quantity, unit), update (returned_quantity)',
    'table delivery_note_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, delivery_note_line_id, stock_serial_id, serial_number), update (returned)',
    'table delivery_note_serials',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, delivery_note_id, return_date, reason, created_by)',
    'table delivery_returns',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, delivery_return_id, delivery_note_line_id, product_id, quantity)',
    'table delivery_return_lines',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop table if exists delivery_return_lines;
    drop table if exists delivery_returns;
    drop table if exists delivery_note_serials;
    drop table if exists delivery_note_lines;
    drop table if exists delivery_notes;
  `);
}
