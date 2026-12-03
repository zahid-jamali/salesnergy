// Goal 14: pipeline stages, deals and the deal timeline (activities). See docs/planning/goal-14-plan.md.
// Money is numeric(18,2) and sent as text. Existing companies get the default stages here; new companies
// get them (or the wizard's names) when setup finishes.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table pipeline_stages (
      id           uuid primary key default gen_random_uuid(),
      tenant_id    uuid not null references tenants (id) on delete restrict,
      name         text not null check (length(btrim(name)) between 1 and 60),
      position     integer not null check (position between 1 and 100),
      kind         text not null default 'open' check (kind in ('open', 'won', 'lost')),
      probability  integer not null default 0 check (probability between 0 and 100),
      is_active    boolean not null default true,
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now(),
      constraint pipeline_stages_tenant_id_id_key unique (tenant_id, id)
    );
    create index pipeline_stages_tenant_position_idx on pipeline_stages (tenant_id, position);
    create unique index pipeline_stages_one_won_key on pipeline_stages (tenant_id) where kind = 'won' and is_active;
    create unique index pipeline_stages_one_lost_key on pipeline_stages (tenant_id) where kind = 'lost' and is_active;

    create table deals (
      id                   uuid primary key default gen_random_uuid(),
      tenant_id            uuid not null references tenants (id) on delete restrict,
      title                text not null check (length(btrim(title)) between 1 and 200),
      customer_id          uuid not null,
      -- Plain key so deleting a contact person only clears it here (the service checks the company).
      contact_id           uuid references customer_contacts (id) on delete set null,
      owner_id             uuid not null,
      stage_id             uuid not null,
      status               text not null default 'open' check (status in ('open', 'won', 'lost')),
      value                numeric(18,2) check (value is null or value >= 0),
      currency             char(3) not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
      expected_close_date  date,
      probability          integer not null default 0 check (probability between 0 and 100),
      source               text check (source is null or length(source) <= 100),
      notes                text check (notes is null or length(notes) <= 4000),
      lost_reason          text check (lost_reason is null or length(lost_reason) <= 500),
      closed_at            timestamptz,
      stage_changed_at     timestamptz not null default now(),
      version              integer not null default 1,
      created_by           uuid,
      created_at           timestamptz not null default now(),
      updated_at           timestamptz not null default now(),
      constraint deals_tenant_id_id_key unique (tenant_id, id),
      constraint deals_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint deals_owner_fkey foreign key (tenant_id, owner_id) references users (tenant_id, id),
      constraint deals_stage_fkey foreign key (tenant_id, stage_id) references pipeline_stages (tenant_id, id),
      constraint deals_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint deals_lost_needs_reason check (status <> 'lost' or lost_reason is not null)
    );
    create index deals_tenant_owner_idx on deals (tenant_id, owner_id);
    create index deals_tenant_stage_idx on deals (tenant_id, stage_id) where status = 'open';
    create index deals_tenant_customer_idx on deals (tenant_id, customer_id);
    create index deals_tenant_created_idx on deals (tenant_id, created_at desc);
    create index deals_tenant_closed_idx on deals (tenant_id, closed_at desc) where closed_at is not null;

    create table deal_activities (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      deal_id     uuid not null,
      type        text not null check (type in ('created', 'stage_changed', 'owner_changed', 'file', 'note', 'call', 'meeting', 'task')),
      body        text check (body is null or length(body) <= 4000),
      due_at      timestamptz,
      done_at     timestamptz,
      file_id     uuid references tenant_files (id) on delete restrict,
      meta        jsonb not null default '{}'::jsonb,
      created_by  uuid,
      created_at  timestamptz not null default now(),
      constraint deal_activities_tenant_id_id_key unique (tenant_id, id),
      constraint deal_activities_deal_fkey foreign key (tenant_id, deal_id) references deals (tenant_id, id),
      constraint deal_activities_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint deal_activities_file_check check ((type = 'file') = (file_id is not null))
    );
    create index deal_activities_tenant_deal_idx on deal_activities (tenant_id, deal_id, created_at desc);
    create unique index deal_activities_file_key on deal_activities (tenant_id, file_id) where file_id is not null;
    create index deal_activities_open_tasks_idx on deal_activities (tenant_id, due_at) where type = 'task' and done_at is null;
  `);

  for (const table of ['pipeline_stages', 'deals', 'deal_activities']) {
    await enableTenantRls(knex, table);
  }
  await grantToApp(
    knex,
    'select, insert (tenant_id, name, position, kind, probability, is_active), update (name, position, kind, probability, is_active, updated_at)',
    'table pipeline_stages',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, title, customer_id, contact_id, owner_id, stage_id, status, value, currency, expected_close_date, probability, source, notes, lost_reason, closed_at, created_by), ' +
      'update (title, contact_id, owner_id, stage_id, status, value, currency, expected_close_date, probability, source, notes, lost_reason, closed_at, stage_changed_at, version, updated_at)',
    'table deals',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, deal_id, type, body, due_at, file_id, meta, created_by), update (done_at), delete',
    'table deal_activities',
  );

  // Default stages for companies that already exist (docs/product/sales-and-quotations.md).
  await knex.raw(`
    insert into pipeline_stages (tenant_id, name, position, kind, probability)
    select t.id, s.name, s.position, s.kind, s.probability
    from tenants t
    cross join (values
      ('New', 1, 'open', 10),
      ('Qualified', 2, 'open', 25),
      ('Requirement/Proposal', 3, 'open', 40),
      ('Quotation Sent', 4, 'open', 60),
      ('Negotiation', 5, 'open', 80),
      ('Won', 6, 'won', 100),
      ('Lost', 7, 'lost', 0)
    ) as s (name, position, kind, probability)
    where not exists (select 1 from pipeline_stages p where p.tenant_id = t.id)
  `);
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(
    'drop table if exists deal_activities; drop table if exists deals; drop table if exists pipeline_stages;',
  );
}
