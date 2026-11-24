// Goal 11: company profile editing (optimistic locking) and gap-free document number series that reset
// every financial year (owner decision 2026-11-24).
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const DOCUMENT_TYPES = ['quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order'];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table company_profiles add column version int not null default 1;

    create table document_number_series (
      tenant_id    uuid not null references tenants (id) on delete restrict,
      doc_type     text not null check (doc_type in (${DOCUMENT_TYPES.map((t) => `'${t}'`).join(', ')})),
      prefix       text not null check (prefix ~ '^[A-Z0-9]{1,6}$'),
      padding      int not null default 4 check (padding between 3 and 8),
      fiscal_year  int not null check (fiscal_year between 2000 and 2999),
      next_number  int not null default 1 check (next_number >= 1),
      updated_at   timestamptz not null default now(),
      primary key (tenant_id, doc_type)
    );
  `);
  await enableTenantRls(knex, 'document_number_series');
  // Prefix and padding are edited through settings; the counter only moves through next_document_number.
  await grantToApp(
    knex,
    'select, insert (tenant_id, doc_type, prefix, padding, fiscal_year), update (prefix, padding, updated_at)',
    'table document_number_series',
  );

  await knex.raw(`
    -- Financial year a date falls in, named by the calendar year it starts in (July 2026 - June 2027 = 2026).
    create function fiscal_year_of(p_date date, p_start_month int)
    returns int
    language sql
    immutable
    as $$
      select case when extract(month from p_date)::int >= p_start_month
                  then extract(year from p_date)::int
                  else extract(year from p_date)::int - 1 end
    $$;

    -- Takes the next number for the current company. Call it inside the transaction that saves the
    -- document: the row lock makes concurrent callers wait, and a rollback gives the number back, so
    -- there are no gaps. The counter restarts at 1 when a new financial year begins.
    create function next_document_number(p_doc_type text)
    returns text
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
      v_start int;
      v_year int;
      v_row public.document_number_series;
      v_number int;
    begin
      if v_tenant is null then
        raise exception 'no company context';
      end if;
      select coalesce((select fiscal_year_start_month from public.company_profiles where tenant_id = v_tenant), 7)
        into v_start;
      v_year := public.fiscal_year_of((now() at time zone 'Asia/Karachi')::date, v_start);

      insert into public.document_number_series (tenant_id, doc_type, prefix, fiscal_year)
      values (v_tenant, p_doc_type,
              case p_doc_type when 'quotation' then 'QT' when 'sales_order' then 'SO' when 'invoice' then 'INV'
                              when 'delivery_note' then 'DN' else 'PO' end,
              v_year)
      on conflict (tenant_id, doc_type) do nothing;

      select * into v_row from public.document_number_series
      where tenant_id = v_tenant and doc_type = p_doc_type for update;
      if v_row.fiscal_year <> v_year then
        v_row.fiscal_year := v_year;
        v_row.next_number := 1;
      end if;
      v_number := v_row.next_number;
      update public.document_number_series
      set fiscal_year = v_row.fiscal_year, next_number = v_number + 1, updated_at = now()
      where tenant_id = v_tenant and doc_type = p_doc_type;
      return v_row.prefix || '-' || v_row.fiscal_year || '-' || lpad(v_number::text, v_row.padding, '0');
    end
    $$;
    revoke all on function next_document_number(text) from public;
    revoke all on function fiscal_year_of(date, int) from public;
  `);
  await grantToApp(knex, 'execute', 'function next_document_number(text)');
  await grantToApp(knex, 'execute', 'function fiscal_year_of(date, int)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists next_document_number(text);
    drop function if exists fiscal_year_of(date, int);
    drop table if exists document_number_series;
    alter table company_profiles drop column if exists version;
  `);
}
