// Goal 15: quotations with versions, sections (one per brand) and lines, plus the company's quotation
// rules. Totals are calculated by the shared engine and stored; money is numeric, sent as text.
// See docs/planning/goal-15-plan.md.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table quotation_settings (
      tenant_id                  uuid primary key references tenants (id) on delete restrict,
      validity_days              integer not null default 15 check (validity_days between 1 and 365),
      discount_approval_percent  numeric(5,2) not null default 10 check (discount_approval_percent between 0 and 100),
      min_margin_percent         numeric(5,2) check (min_margin_percent is null or min_margin_percent between -100 and 100),
      low_margin_action          text not null default 'approval' check (low_margin_action in ('approval', 'block')),
      version                    integer not null default 1,
      updated_at                 timestamptz not null default now()
    );

    create table quotations (
      id              uuid primary key default gen_random_uuid(),
      tenant_id       uuid not null references tenants (id) on delete restrict,
      number          text not null check (length(number) between 1 and 40),
      deal_id         uuid not null,
      customer_id     uuid not null,
      owner_id        uuid not null,
      latest_version  integer not null default 1 check (latest_version >= 1),
      created_by      uuid,
      created_at      timestamptz not null default now(),
      updated_at      timestamptz not null default now(),
      constraint quotations_tenant_id_id_key unique (tenant_id, id),
      constraint quotations_tenant_number_key unique (tenant_id, number),
      constraint quotations_deal_fkey foreign key (tenant_id, deal_id) references deals (tenant_id, id),
      constraint quotations_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint quotations_owner_fkey foreign key (tenant_id, owner_id) references users (tenant_id, id),
      constraint quotations_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index quotations_tenant_deal_idx on quotations (tenant_id, deal_id);
    create index quotations_tenant_owner_idx on quotations (tenant_id, owner_id);
    create index quotations_tenant_created_idx on quotations (tenant_id, created_at desc);

    create table quotation_versions (
      id                 uuid primary key default gen_random_uuid(),
      tenant_id          uuid not null references tenants (id) on delete restrict,
      quotation_id       uuid not null,
      version_no         integer not null check (version_no >= 1),
      status             text not null default 'draft'
                         check (status in ('draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected', 'revised')),
      currency           char(3) not null check (currency ~ '^[A-Z]{3}$'),
      exchange_rates     jsonb not null default '{}'::jsonb,
      valid_until        date,
      notes              text check (notes is null or length(notes) <= 4000),
      terms              text check (terms is null or length(terms) <= 8000),
      subtotal           numeric(18,2) not null default 0,
      discount_total     numeric(18,2) not null default 0,
      net_total          numeric(18,2) not null default 0,
      tax_total          numeric(18,2) not null default 0,
      grand_total        numeric(18,2) not null default 0,
      cost_total         numeric(18,2) not null default 0,
      margin_percent     numeric(9,2),
      lowest_margin_percent numeric(9,2),
      approval_needed    boolean not null default false,
      approval_reasons   jsonb not null default '[]'::jsonb,
      approval_by        uuid,
      approval_at        timestamptz,
      approval_note      text check (approval_note is null or length(approval_note) <= 1000),
      submitted_at       timestamptz,
      sent_at            timestamptz,
      decided_at         timestamptz,
      decision_reason    text check (decision_reason is null or length(decision_reason) <= 1000),
      lock_version       integer not null default 1,
      created_by         uuid,
      submitted_by       uuid,
      last_saved_by      uuid,
      created_at         timestamptz not null default now(),
      updated_at         timestamptz not null default now(),
      constraint quotation_versions_tenant_id_id_key unique (tenant_id, id),
      constraint quotation_versions_no_key unique (tenant_id, quotation_id, version_no),
      constraint quotation_versions_quotation_fkey foreign key (tenant_id, quotation_id) references quotations (tenant_id, id),
      constraint quotation_versions_approval_by_fkey foreign key (tenant_id, approval_by) references users (tenant_id, id),
      constraint quotation_versions_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint quotation_versions_submitted_by_fkey foreign key (tenant_id, submitted_by) references users (tenant_id, id),
      constraint quotation_versions_last_saved_by_fkey foreign key (tenant_id, last_saved_by) references users (tenant_id, id)
    );
    create unique index quotation_versions_one_accepted_key on quotation_versions (tenant_id, quotation_id) where status = 'accepted';

    create table quotation_sections (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants (id) on delete restrict,
      version_id    uuid not null,
      position      integer not null check (position between 1 and 50),
      title         text not null check (length(btrim(title)) between 1 and 200),
      brand_id      uuid,
      mode          text not null default 'included' check (mode in ('included', 'optional', 'selected', 'declined')),
      subtotal      numeric(18,2) not null default 0,
      discount_total numeric(18,2) not null default 0,
      net_total     numeric(18,2) not null default 0,
      tax_total     numeric(18,2) not null default 0,
      total         numeric(18,2) not null default 0,
      cost_total    numeric(18,2) not null default 0,
      constraint quotation_sections_tenant_id_id_key unique (tenant_id, id),
      constraint quotation_sections_version_fkey foreign key (tenant_id, version_id) references quotation_versions (tenant_id, id) on delete cascade,
      constraint quotation_sections_brand_fkey foreign key (tenant_id, brand_id) references brands (tenant_id, id)
    );
    create index quotation_sections_version_idx on quotation_sections (tenant_id, version_id, position);

    create table quotation_lines (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      section_id        uuid not null,
      position          integer not null check (position between 1 and 500),
      product_id        uuid,
      description       text not null check (length(btrim(description)) between 1 and 2000),
      quantity          numeric(18,3) not null check (quantity > 0),
      unit              text not null default 'pcs' check (length(btrim(unit)) between 1 and 20),
      unit_price        numeric(18,2) not null check (unit_price >= 0),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      discount_percent  numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
      tax_rate          numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      cost_price        numeric(18,2) check (cost_price is null or cost_price >= 0),
      gross_amount      numeric(18,2) not null default 0,
      discount_amount   numeric(18,2) not null default 0,
      net_amount        numeric(18,2) not null default 0,
      tax_amount        numeric(18,2) not null default 0,
      total_amount      numeric(18,2) not null default 0,
      cost_amount       numeric(18,2),
      constraint quotation_lines_tenant_id_id_key unique (tenant_id, id),
      constraint quotation_lines_section_fkey foreign key (tenant_id, section_id) references quotation_sections (tenant_id, id) on delete cascade,
      constraint quotation_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id)
    );
    create index quotation_lines_section_idx on quotation_lines (tenant_id, section_id, position);
  `);

  for (const table of [
    'quotation_settings',
    'quotations',
    'quotation_versions',
    'quotation_sections',
    'quotation_lines',
  ]) {
    await enableTenantRls(knex, table);
  }
  await grantToApp(
    knex,
    'select, insert (tenant_id, validity_days, discount_approval_percent, min_margin_percent, low_margin_action), ' +
      'update (validity_days, discount_approval_percent, min_margin_percent, low_margin_action, version, updated_at)',
    'table quotation_settings',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, deal_id, customer_id, owner_id, created_by), update (latest_version, updated_at)',
    'table quotations',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, quotation_id, version_no, status, currency, exchange_rates, valid_until, notes, terms, created_by, last_saved_by), ' +
      'update (status, currency, exchange_rates, valid_until, notes, terms, subtotal, discount_total, net_total, tax_total, grand_total, cost_total, ' +
      'margin_percent, lowest_margin_percent, approval_needed, approval_reasons, approval_by, approval_at, approval_note, submitted_at, sent_at, ' +
      'decided_at, decision_reason, lock_version, submitted_by, last_saved_by, updated_at)',
    'table quotation_versions',
  );
  // Draft saves replace a version's sections and lines, so those can be deleted (only for drafts; the
  // service checks the status inside the same transaction).
  await grantToApp(
    knex,
    'select, insert (tenant_id, version_id, position, title, brand_id, mode, subtotal, discount_total, net_total, tax_total, total, cost_total), ' +
      'update (mode, subtotal, discount_total, net_total, tax_total, total, cost_total), delete',
    'table quotation_sections',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, section_id, position, product_id, description, quantity, unit, unit_price, currency, discount_percent, tax_rate, ' +
      'cost_price, gross_amount, discount_amount, net_amount, tax_amount, total_amount, cost_amount), delete',
    'table quotation_lines',
  );

  // Database guard behind the service checks: the content of a version changes only while it is a draft
  // (the one exception: accepting a sent version sets the section modes and totals), and accepted or
  // revised versions are final. Runs as the caller, so RLS still applies to the parent lookups.
  await knex.raw(`
    create function quotation_content_guard()
    returns trigger
    language plpgsql
    security invoker
    as $$
    declare
      v_version uuid;
      v_status text;
    begin
      if tg_table_name = 'quotation_lines' then
        select version_id into v_version from quotation_sections
        where id = case when tg_op = 'DELETE' then old.section_id else new.section_id end;
        if tg_op = 'UPDATE' and new.section_id is distinct from old.section_id then
          raise exception 'quotation lines cannot move between sections' using errcode = '55000';
        end if;
      else
        v_version := case when tg_op = 'DELETE' then old.version_id else new.version_id end;
        if tg_op = 'UPDATE' and new.version_id is distinct from old.version_id then
          raise exception 'quotation sections cannot move between versions' using errcode = '55000';
        end if;
      end if;
      select status into v_status from quotation_versions where id = v_version;
      if v_status = 'draft'
         or (tg_table_name = 'quotation_sections' and tg_op = 'UPDATE' and v_status = 'sent') then
        return case when tg_op = 'DELETE' then old else new end;
      end if;
      raise exception 'quotation version % is not a draft', v_version using errcode = '55000';
    end
    $$;

    create trigger quotation_sections_guard
      before insert or update or delete on quotation_sections
      for each row execute function quotation_content_guard();
    create trigger quotation_lines_guard
      before insert or update or delete on quotation_lines
      for each row execute function quotation_content_guard();

    create function quotation_version_final_guard()
    returns trigger
    language plpgsql
    security invoker
    as $$
    begin
      if old.status in ('accepted', 'revised') then
        raise exception 'quotation version % is final', old.id using errcode = '55000';
      end if;
      return new;
    end
    $$;

    create trigger quotation_versions_final_guard
      before update on quotation_versions
      for each row execute function quotation_version_final_guard();
  `);

  // Companies that already exist get the default rules.
  await knex.raw(
    'insert into quotation_settings (tenant_id) select id from tenants on conflict (tenant_id) do nothing',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop table if exists quotation_lines;
    drop table if exists quotation_sections;
    drop table if exists quotation_versions;
    drop table if exists quotations;
    drop table if exists quotation_settings;
    drop function if exists quotation_content_guard();
    drop function if exists quotation_version_final_guard();
  `);
}
