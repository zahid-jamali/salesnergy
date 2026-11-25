// Goal 11: company UI settings. One validated JSON config per company, per role and per user
// (docs/product/company-ui-settings.md). The API validates every config with the shared Zod schemas;
// the database only stores it.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table ui_configs (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      scope       text not null check (scope in ('company', 'role', 'user')),
      role_id     uuid,
      user_id     uuid,
      config      jsonb not null default '{}' check (jsonb_typeof(config) = 'object' and length(config::text) <= 20000),
      version     int not null default 1,
      updated_by  uuid,
      updated_at  timestamptz not null default now(),
      constraint ui_configs_target check (
        (scope = 'company' and role_id is null and user_id is null) or
        (scope = 'role' and role_id is not null and user_id is null) or
        (scope = 'user' and user_id is not null and role_id is null)
      ),
      constraint ui_configs_role_fkey foreign key (tenant_id, role_id) references roles (tenant_id, id) on delete cascade,
      constraint ui_configs_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id),
      constraint ui_configs_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id)
    );
    create unique index ui_configs_company_key on ui_configs (tenant_id) where scope = 'company';
    create unique index ui_configs_role_key on ui_configs (tenant_id, role_id) where scope = 'role';
    create unique index ui_configs_user_key on ui_configs (tenant_id, user_id) where scope = 'user';
  `);
  await enableTenantRls(knex, 'ui_configs');
  await grantToApp(
    knex,
    'select, insert (tenant_id, scope, role_id, user_id, config, updated_by), update (config, version, updated_by, updated_at), delete',
    'table ui_configs',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop table if exists ui_configs');
}
