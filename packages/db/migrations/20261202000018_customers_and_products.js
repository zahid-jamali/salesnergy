// Goal 13: customers (CRM accounts), their contact people, brands and products with prices.
// Customers and products are archived, never deleted (quotations and orders will point at them).
// Money is numeric(18,2); the API sends it as text. See docs/planning/goal-13-plan.md.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table brands (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      name        text not null check (length(btrim(name)) between 1 and 100),
      is_active   boolean not null default true,
      created_by  uuid,
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      constraint brands_tenant_id_id_key unique (tenant_id, id),
      constraint brands_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create unique index brands_tenant_name_key on brands (tenant_id, lower(btrim(name)));

    create table products (
      id           uuid primary key default gen_random_uuid(),
      tenant_id    uuid not null references tenants (id) on delete restrict,
      brand_id     uuid,
      sku          text check (sku is null or length(btrim(sku)) between 1 and 60),
      name         text not null check (length(btrim(name)) between 1 and 200),
      description  text check (description is null or length(description) <= 2000),
      unit         text not null default 'pcs' check (length(btrim(unit)) between 1 and 20),
      sale_price   numeric(18,2) not null default 0 check (sale_price >= 0),
      cost_price   numeric(18,2) check (cost_price is null or cost_price >= 0),
      currency     char(3) not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
      tax_rate     numeric(5,2) check (tax_rate is null or (tax_rate >= 0 and tax_rate <= 100)),
      is_active    boolean not null default true,
      version      integer not null default 1,
      created_by   uuid,
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now(),
      constraint products_tenant_id_id_key unique (tenant_id, id),
      constraint products_brand_fkey foreign key (tenant_id, brand_id) references brands (tenant_id, id) on delete restrict,
      constraint products_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create unique index products_tenant_sku_key on products (tenant_id, lower(btrim(sku))) where sku is not null;
    create index products_tenant_name_idx on products (tenant_id, lower(name));
    create index products_tenant_brand_idx on products (tenant_id, brand_id);

    create table customers (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      owner_id    uuid not null,
      name        text not null check (length(btrim(name)) between 1 and 200),
      name_key    text not null check (length(name_key) <= 200),
      ntn         text check (ntn is null or length(ntn) between 1 and 30),
      strn        text check (strn is null or length(strn) <= 30),
      phone       text check (phone is null or length(phone) <= 30),
      phone_key   text check (phone_key is null or length(phone_key) <= 20),
      email       text check (email is null or length(email) <= 254),
      website     text check (website is null or length(website) <= 200),
      industry    text check (industry is null or length(industry) <= 100),
      city        text check (city is null or length(city) <= 100),
      address     text check (address is null or length(address) <= 500),
      notes       text check (notes is null or length(notes) <= 2000),
      status      text not null default 'active' check (status in ('active', 'archived')),
      version     integer not null default 1,
      created_by  uuid,
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      constraint customers_tenant_id_id_key unique (tenant_id, id),
      constraint customers_owner_fkey foreign key (tenant_id, owner_id) references users (tenant_id, id),
      constraint customers_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create unique index customers_tenant_ntn_key on customers (tenant_id, ntn) where ntn is not null;
    create index customers_tenant_name_key_idx on customers (tenant_id, name_key);
    create index customers_tenant_phone_key_idx on customers (tenant_id, phone_key) where phone_key is not null;
    create index customers_tenant_email_idx on customers (tenant_id, lower(email)) where email is not null;
    create index customers_tenant_owner_idx on customers (tenant_id, owner_id);

    create table customer_contacts (
      id           uuid primary key default gen_random_uuid(),
      tenant_id    uuid not null references tenants (id) on delete restrict,
      customer_id  uuid not null,
      full_name    text not null check (length(btrim(full_name)) between 1 and 200),
      designation  text check (designation is null or length(designation) <= 100),
      email        text check (email is null or length(email) <= 254),
      phone        text check (phone is null or length(phone) <= 30),
      is_primary   boolean not null default false,
      notes        text check (notes is null or length(notes) <= 1000),
      created_by   uuid,
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now(),
      constraint customer_contacts_tenant_id_id_key unique (tenant_id, id),
      constraint customer_contacts_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id) on delete restrict,
      constraint customer_contacts_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index customer_contacts_tenant_customer_idx on customer_contacts (tenant_id, customer_id);
    create unique index customer_contacts_one_primary_key on customer_contacts (tenant_id, customer_id) where is_primary;
  `);

  for (const table of ['brands', 'products', 'customers', 'customer_contacts']) {
    await enableTenantRls(knex, table);
  }
  await grantToApp(
    knex,
    'select, insert (tenant_id, name, is_active, created_by), update (name, is_active, updated_at), delete',
    'table brands',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, brand_id, sku, name, description, unit, sale_price, cost_price, currency, tax_rate, is_active, created_by), ' +
      'update (brand_id, sku, name, description, unit, sale_price, cost_price, currency, tax_rate, is_active, version, updated_at)',
    'table products',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, owner_id, name, name_key, ntn, strn, phone, phone_key, email, website, industry, city, address, notes, created_by), ' +
      'update (owner_id, name, name_key, ntn, strn, phone, phone_key, email, website, industry, city, address, notes, status, version, updated_at)',
    'table customers',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, customer_id, full_name, designation, email, phone, is_primary, notes, created_by), ' +
      'update (full_name, designation, email, phone, is_primary, notes, updated_at), delete',
    'table customer_contacts',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(
    'drop table if exists customer_contacts; drop table if exists customers; drop table if exists products; drop table if exists brands;',
  );
}
