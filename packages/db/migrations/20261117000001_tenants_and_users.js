// Goal 2: tenants and users with Row Level Security, plus the pre-tenant login lookup.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table tenants (
      id          uuid primary key default gen_random_uuid(),
      code        char(4) not null unique check (code ~ '^[A-Z0-9]{4}$'),
      name        text not null check (length(btrim(name)) between 1 and 200),
      status      text not null default 'active' check (status in ('active', 'suspended', 'closed')),
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      version     int not null default 1
    );
  `);
  // A company sees only its own tenants row.
  await enableTenantRls(knex, 'tenants', 'id');
  // Tenants are created and closed by platform functions (signup, admin), never directly by the app role.
  await grantToApp(knex, 'select, update (name, updated_at, version)', 'table tenants');

  await knex.raw(`
    create table users (
      id             uuid primary key default gen_random_uuid(),
      tenant_id      uuid not null references tenants (id) on delete restrict,
      full_name      text not null check (length(btrim(full_name)) between 1 and 200),
      email          text check (email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
      phone          text check (phone ~ '^\\+[1-9][0-9]{7,14}$'),
      password_hash  text not null,
      status         text not null default 'active' check (status in ('invited', 'active', 'disabled')),
      created_at     timestamptz not null default now(),
      updated_at     timestamptz not null default now(),
      created_by     uuid,
      deleted_at     timestamptz,
      version        int not null default 1,
      constraint users_email_or_phone check (email is not null or phone is not null),
      constraint users_tenant_id_id_key unique (tenant_id, id),
      -- Composite key keeps created_by inside the same company.
      constraint users_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create unique index users_tenant_email_key on users (tenant_id, email) where email is not null and deleted_at is null;
    create unique index users_tenant_phone_key on users (tenant_id, phone) where phone is not null and deleted_at is null;
    create index users_tenant_created_idx on users (tenant_id, created_at);
  `);
  await enableTenantRls(knex, 'users');
  // Column-level grants. No delete (soft delete via deleted_at). The app role never reads password_hash
  // (login uses auth_find_login) and only changes it through auth_set_password. id, tenant_id, created_at
  // and created_by cannot be rewritten after insert.
  await grantToApp(
    knex,
    'select (id, tenant_id, full_name, email, phone, status, created_at, updated_at, created_by, deleted_at, version), ' +
      'insert (tenant_id, full_name, email, phone, password_hash, status, created_by), ' +
      'update (full_name, email, phone, status, updated_at, deleted_at, version)',
    'table users',
  );

  // Password changes for a user of the current company only. The caller (auth module) must have verified
  // the old password or a reset token first.
  await knex.raw(`
    create function auth_set_password(p_user_id uuid, p_password_hash text)
    returns boolean
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with changed as (
        update public.users
        set password_hash = p_password_hash, updated_at = now(), version = version + 1
        where id = p_user_id
          and tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
          and deleted_at is null
          and length(p_password_hash) between 20 and 500
        returning 1
      )
      select exists (select 1 from changed)
    $$;
    revoke all on function auth_set_password(uuid, text) from public;
  `);
  await grantToApp(knex, 'execute', 'function auth_set_password(uuid, text)');

  // Login happens before the tenant is known. This function runs as the owner role (BYPASSRLS) and returns
  // only what the login check needs, for one company code + email or phone.
  await knex.raw(`
    create function auth_find_login(p_company_code text, p_identifier text)
    returns table (user_id uuid, tenant_id uuid, password_hash text, user_status text, tenant_status text)
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select u.id, u.tenant_id, u.password_hash, u.status, t.status
      from public.tenants t
      join public.users u on u.tenant_id = t.id
      where t.code = upper(btrim(p_company_code))
        and u.deleted_at is null
        and (u.email = lower(btrim(p_identifier)) or u.phone = btrim(p_identifier))
      limit 1
    $$;
    revoke all on function auth_find_login(text, text) from public;
  `);
  await grantToApp(knex, 'execute', 'function auth_find_login(text, text)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists auth_set_password(uuid, text);
    drop function if exists auth_find_login(text, text);
    drop table if exists users;
    drop table if exists tenants;
  `);
}
