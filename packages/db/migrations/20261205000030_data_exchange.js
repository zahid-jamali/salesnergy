import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

export async function up(knex) {
  await knex.raw(`
    create table data_exchange_jobs (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants(id),
      created_by uuid not null,
      kind text not null check (kind in ('import','export')),
      dataset text not null check (dataset in ('customers','products','vendors','sales')),
      status text not null check (status in ('preview','queued','complete','failed','rolled_back')),
      payload jsonb not null default '{}'::jsonb,
      result jsonb not null default '{}'::jsonb,
      expires_at timestamptz not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, created_by) references users(tenant_id, id)
    );
    create index data_exchange_jobs_creator_idx on data_exchange_jobs(tenant_id, created_by, created_at desc);
    update packages set features = features || jsonb_build_object('importExport', code in ('growth','enterprise'))
    where code in ('free','starter','growth','enterprise') and not jsonb_exists(features, 'importExport');
    insert into role_permissions (tenant_id, role_id, permission_key, effect)
    select r.tenant_id, r.id, p.key, 'allow' from roles r
    cross join (values ('data.batch.import'), ('data.batch.export')) as p(key)
    where r.version = 1 and r.template_key = 'company_manager'
    on conflict (role_id, permission_key) do nothing;
  `);
  await enableTenantRls(knex, 'data_exchange_jobs');
  await grantToApp(
    knex,
    'select, insert (tenant_id, created_by, kind, dataset, status, payload, result, expires_at), update (status, payload, result, expires_at, updated_at)',
    'table data_exchange_jobs',
  );
}

export async function down(knex) {
  await knex.raw(`
    drop table if exists data_exchange_jobs;
    delete from role_permissions where permission_key in ('data.batch.import', 'data.batch.export');
    update packages set features = features - 'importExport' where code in ('free','starter','growth','enterprise');
  `);
}
