// @ts-check
// Goal 10: File storage.
// Multi-tenant file metadata table with RLS, quotas, and secure storage tracking.
import { enableTenantRls, grantToApp, grantToPlatform } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table tenant_files (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants(id) on delete cascade,
      user_id       uuid not null references users(id) on delete restrict,
      storage_key   text not null,
      original_name text not null check (length(original_name) between 1 and 255),
      mime_type     text not null check (length(mime_type) between 1 and 100),
      extension     text not null check (length(extension) between 1 and 20),
      size_bytes    bigint not null check (size_bytes > 0),
      sha256        char(64) not null,
      visibility    text not null default 'company' check (visibility in ('company', 'private', 'platform')),
      module        text check (module is null or length(module) between 1 and 50),
      record_id     uuid,
      created_at    timestamptz not null default now(),
      deleted_at    timestamptz
    );

    create index tenant_files_tenant_active_idx on tenant_files (tenant_id, created_at desc) where deleted_at is null;
    create index tenant_files_tenant_module_record_idx on tenant_files (tenant_id, module, record_id) where deleted_at is null;
    create unique index tenant_files_storage_key_uidx on tenant_files (tenant_id, storage_key);

    -- Function to calculate active storage usage for quota checks.
    create function tenant_storage_usage(p_tenant_id uuid)
    returns table (used_bytes bigint, file_count bigint)
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select
        coalesce(sum(size_bytes), 0)::bigint as used_bytes,
        count(*)::bigint as file_count
      from public.tenant_files
      where tenant_id = p_tenant_id and deleted_at is null;
    $$;
  `);

  await enableTenantRls(knex, 'tenant_files');

  await grantToApp(knex, 'select, insert, update, delete', 'table tenant_files');
  await grantToApp(knex, 'execute', 'function tenant_storage_usage(uuid)');

  await grantToPlatform(knex, 'select', 'table tenant_files');
  await grantToPlatform(knex, 'execute', 'function tenant_storage_usage(uuid)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists tenant_storage_usage(uuid);
    drop table if exists tenant_files cascade;
  `);
}
