// Goal 19 (accounting core): chart of accounts, fiscal periods, journal entries and lines, with the
// double-entry and period-lock rules enforced in the database as well as in the API.
// See docs/planning/goal-19-plan.md and docs/rules/money-accounting.md.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const DOC_TYPES_WITH_ACCOUNTING = `'quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order', 'goods_receipt', 'journal', 'credit_note'`;
const DOC_TYPES_BEFORE = `'quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order', 'goods_receipt'`;

/** next_document_number with the given extra prefixes (same body as migration 22 otherwise). */
const nextNumberFunction = (/** @type {string} */ extraCases) => `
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
          ${extraCases}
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
`;

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table document_number_series
      drop constraint if exists document_number_series_doc_type_check;
    alter table document_number_series
      add constraint document_number_series_doc_type_check
      check (doc_type in (${DOC_TYPES_WITH_ACCOUNTING}));
    ${nextNumberFunction(`when 'journal' then 'JV'
          when 'credit_note' then 'CN'`)}

    create table gl_accounts (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      code        text not null check (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
      name        text not null check (length(btrim(name)) between 1 and 120),
      type        text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
      parent_id   uuid,
      -- System accounts are the ones postings use (receivable, sales, ...). Set only by the seed.
      system_key  text check (system_key is null or system_key in (
                    'cash', 'bank', 'receivable', 'withholding_receivable', 'inventory', 'payable',
                    'sales_tax_payable', 'retained_earnings', 'sales', 'sales_returns', 'cogs', 'rounding')),
      is_system   boolean not null default false,
      is_active   boolean not null default true,
      version     integer not null default 1,
      created_by  uuid,
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      constraint gl_accounts_tenant_id_id_key unique (tenant_id, id),
      constraint gl_accounts_tenant_code_key unique (tenant_id, code),
      constraint gl_accounts_parent_fkey foreign key (tenant_id, parent_id) references gl_accounts (tenant_id, id),
      constraint gl_accounts_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint gl_accounts_system_flag_check check (system_key is null or is_system),
      constraint gl_accounts_not_own_parent check (parent_id is distinct from id)
    );
    create unique index gl_accounts_tenant_system_key on gl_accounts (tenant_id, system_key) where system_key is not null;
    create index gl_accounts_tenant_type_idx on gl_accounts (tenant_id, type, code);

    -- A system account keeps its type and key and stays active (postings depend on it).
    create function gl_accounts_protect_system() returns trigger
    language plpgsql as $$
    begin
      if old.is_system and (
        new.type <> old.type or new.is_system <> old.is_system
        or new.system_key is distinct from old.system_key or not new.is_active
      ) then
        raise exception 'system accounts cannot change type or be deactivated'
          using errcode = 'check_violation', constraint = 'gl_accounts_system_protected';
      end if;
      return new;
    end
    $$;
    create trigger gl_accounts_protect_system before update on gl_accounts
      for each row execute function gl_accounts_protect_system();

    create table fiscal_periods (
      id           uuid primary key default gen_random_uuid(),
      tenant_id    uuid not null references tenants (id) on delete restrict,
      fiscal_year  integer not null check (fiscal_year between 2000 and 2100),
      period_no    integer not null check (period_no between 1 and 12),
      start_date   date not null,
      end_date     date not null,
      status       text not null default 'open' check (status in ('open', 'locked')),
      locked_by    uuid,
      locked_at    timestamptz,
      version      integer not null default 1,
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now(),
      constraint fiscal_periods_tenant_id_id_key unique (tenant_id, id),
      constraint fiscal_periods_tenant_year_no_key unique (tenant_id, fiscal_year, period_no),
      constraint fiscal_periods_tenant_start_key unique (tenant_id, start_date),
      constraint fiscal_periods_dates_check check (end_date >= start_date),
      constraint fiscal_periods_locked_by_fkey foreign key (tenant_id, locked_by) references users (tenant_id, id),
      constraint fiscal_periods_locked_check check (status <> 'locked' or locked_at is not null)
    );
    create index fiscal_periods_tenant_dates_idx on fiscal_periods (tenant_id, start_date, end_date);

    create table journal_entries (
      id              uuid primary key default gen_random_uuid(),
      tenant_id       uuid not null references tenants (id) on delete restrict,
      number          text not null check (length(number) between 1 and 40),
      entry_date      date not null,
      period_id       uuid not null,
      memo            text not null check (length(btrim(memo)) between 1 and 500),
      source          text not null check (source in ('manual', 'invoice', 'credit_note', 'reversal')),
      source_id       uuid,
      currency        char(3) not null check (currency ~ '^[A-Z]{3}$'),
      total           numeric(18,2) not null check (total > 0),
      status          text not null default 'posted' check (status in ('posted', 'reversed')),
      reversal_of_id  uuid,
      reversed_by_id  uuid,
      reversed_at     timestamptz,
      created_by      uuid,
      created_at      timestamptz not null default now(),
      constraint journal_entries_tenant_id_id_key unique (tenant_id, id),
      constraint journal_entries_tenant_number_key unique (tenant_id, number),
      constraint journal_entries_period_fkey foreign key (tenant_id, period_id) references fiscal_periods (tenant_id, id),
      constraint journal_entries_reversal_of_fkey foreign key (tenant_id, reversal_of_id) references journal_entries (tenant_id, id),
      constraint journal_entries_reversed_by_fkey foreign key (tenant_id, reversed_by_id) references journal_entries (tenant_id, id),
      constraint journal_entries_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint journal_entries_source_id_check check ((source = 'manual') = (source_id is null)),
      constraint journal_entries_reversal_check check ((source = 'reversal') = (reversal_of_id is not null)),
      constraint journal_entries_reversed_check check (status <> 'reversed' or (reversed_by_id is not null and reversed_at is not null))
    );
    -- One entry per source document (idempotent posting); one reversal per entry.
    create unique index journal_entries_tenant_source_key on journal_entries (tenant_id, source, source_id) where source_id is not null;
    create index journal_entries_tenant_date_idx on journal_entries (tenant_id, entry_date desc, number desc);

    create table journal_lines (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      journal_entry_id  uuid not null,
      position          integer not null check (position between 1 and 1000),
      account_id        uuid not null,
      debit             numeric(18,2) not null default 0 check (debit >= 0),
      credit            numeric(18,2) not null default 0 check (credit >= 0),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      memo              text check (memo is null or length(memo) <= 500),
      constraint journal_lines_tenant_id_id_key unique (tenant_id, id),
      constraint journal_lines_entry_position_key unique (tenant_id, journal_entry_id, position),
      constraint journal_lines_entry_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint journal_lines_account_fkey foreign key (tenant_id, account_id) references gl_accounts (tenant_id, id),
      constraint journal_lines_one_side check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0))
    );
    create index journal_lines_tenant_account_idx on journal_lines (tenant_id, account_id, journal_entry_id);

    -- Posted entries change only once: posted -> reversed (with the reversal linked). Nothing else.
    -- Only manual journals are reversed this way; invoices and credit notes are corrected with a
    -- credit note, so their documents and the ledger never disagree.
    create function journal_entries_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status <> 'posted' or new.status <> 'reversed' or old.source <> 'manual'
         or (to_jsonb(new) - 'status' - 'reversed_by_id' - 'reversed_at')
            <> (to_jsonb(old) - 'status' - 'reversed_by_id' - 'reversed_at') then
        raise exception 'posted journal entries cannot be changed; post a reversal'
          using errcode = 'check_violation', constraint = 'journal_entries_immutable';
      end if;
      return new;
    end
    $$;
    create trigger journal_entries_guard_update before update on journal_entries
      for each row execute function journal_entries_guard_update();

    -- Postings into a locked period, or outside the entry's period dates, are refused.
    create function journal_entries_check_period() returns trigger
    language plpgsql as $$
    declare
      v_period fiscal_periods%rowtype;
    begin
      select * into v_period from fiscal_periods
      where tenant_id = new.tenant_id and id = new.period_id;
      if v_period.status is distinct from 'open' then
        raise exception 'this fiscal period is locked'
          using errcode = 'check_violation', constraint = 'journal_period_locked';
      end if;
      if new.entry_date < v_period.start_date or new.entry_date > v_period.end_date then
        raise exception 'the entry date is outside its fiscal period'
          using errcode = 'check_violation', constraint = 'journal_period_dates';
      end if;
      return new;
    end
    $$;
    create trigger journal_entries_check_period before insert on journal_entries
      for each row execute function journal_entries_check_period();

    create function journal_lines_check_period() returns trigger
    language plpgsql as $$
    declare
      v_status text;
      v_entry_status text;
    begin
      select p.status, e.status into v_status, v_entry_status
      from journal_entries e
      join fiscal_periods p on p.tenant_id = e.tenant_id and p.id = e.period_id
      where e.tenant_id = new.tenant_id and e.id = new.journal_entry_id;
      if v_status is distinct from 'open' then
        raise exception 'this fiscal period is locked'
          using errcode = 'check_violation', constraint = 'journal_period_locked';
      end if;
      if v_entry_status is distinct from 'posted' then
        raise exception 'lines cannot be added to a reversed entry'
          using errcode = 'check_violation', constraint = 'journal_entries_immutable';
      end if;
      return new;
    end
    $$;
    create trigger journal_lines_check_period before insert on journal_lines
      for each row execute function journal_lines_check_period();

    -- Debits = credits, at least two lines, and the entry total matching, checked at commit.
    create function journal_check_balance() returns trigger
    language plpgsql as $$
    declare
      -- Lines carry journal_entry_id; for the entry row itself it is its own id.
      v_entry uuid := coalesce((to_jsonb(new) ->> 'journal_entry_id')::uuid, new.id);
      v_count int;
      v_debit numeric;
      v_credit numeric;
      v_total numeric;
    begin
      select total into v_total from journal_entries where tenant_id = new.tenant_id and id = v_entry;
      select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
        into v_count, v_debit, v_credit
      from journal_lines where tenant_id = new.tenant_id and journal_entry_id = v_entry;
      if v_count < 2 or v_debit <> v_credit or v_debit <> v_total then
        raise exception 'journal entry is not balanced (lines %, debit %, credit %)', v_count, v_debit, v_credit
          using errcode = 'check_violation', constraint = 'journal_entries_balanced';
      end if;
      return null;
    end
    $$;
    create constraint trigger journal_entries_balanced after insert on journal_entries
      deferrable initially deferred
      for each row execute function journal_check_balance();
    create constraint trigger journal_lines_balanced after insert on journal_lines
      deferrable initially deferred
      for each row execute function journal_check_balance();

    -- Default chart for the current company (app.tenant_id). Idempotent; used by the migration for
    -- existing companies and by setup finish for new ones. Security definer so the app role never
    -- needs to write is_system or system_key itself.
    create function seed_default_chart_of_accounts()
    returns void
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
    begin
      if v_tenant is null then
        raise exception 'no company context';
      end if;
      insert into public.gl_accounts (tenant_id, code, name, type, system_key, is_system)
      select v_tenant, c.code, c.name, c.type, c.system_key, c.system_key is not null
      from (values
        ('1000', 'Cash', 'asset', 'cash'),
        ('1010', 'Bank', 'asset', 'bank'),
        ('1100', 'Accounts Receivable', 'asset', 'receivable'),
        ('1150', 'Withholding Tax Receivable', 'asset', 'withholding_receivable'),
        ('1200', 'Inventory', 'asset', 'inventory'),
        ('1300', 'Advances and Prepayments', 'asset', null),
        ('1500', 'Fixed Assets', 'asset', null),
        ('2000', 'Accounts Payable', 'liability', 'payable'),
        ('2100', 'Sales Tax Payable', 'liability', 'sales_tax_payable'),
        ('2200', 'Accrued Expenses', 'liability', null),
        ('3000', 'Owner''s Equity', 'equity', null),
        ('3100', 'Retained Earnings', 'equity', 'retained_earnings'),
        ('4000', 'Sales', 'income', 'sales'),
        ('4100', 'Sales Returns', 'income', 'sales_returns'),
        ('4200', 'Other Income', 'income', null),
        ('5000', 'Cost of Goods Sold', 'expense', 'cogs'),
        ('5900', 'Rounding', 'expense', 'rounding'),
        ('6000', 'Salaries and Wages', 'expense', null),
        ('6100', 'Rent', 'expense', null),
        ('6200', 'Utilities', 'expense', null),
        ('6300', 'Office Expenses', 'expense', null),
        ('6400', 'Transport and Delivery', 'expense', null),
        ('6500', 'Bank Charges', 'expense', null)
      ) as c (code, name, type, system_key)
      where not exists (
        select 1 from public.gl_accounts g
        where g.tenant_id = v_tenant and (g.code = c.code or g.system_key = c.system_key)
      );
    end
    $$;
    revoke all on function seed_default_chart_of_accounts() from public;

    -- Existing companies get the default chart now.
    do $$
    declare
      r record;
    begin
      for r in select id from tenants loop
        perform set_config('app.tenant_id', r.id::text, true);
        perform seed_default_chart_of_accounts();
      end loop;
      perform set_config('app.tenant_id', '', true);
    end
    $$;
  `);

  for (const table of ['gl_accounts', 'fiscal_periods', 'journal_entries', 'journal_lines']) {
    await enableTenantRls(knex, table);
  }

  await grantToApp(knex, 'execute', 'function seed_default_chart_of_accounts()');
  await grantToApp(
    knex,
    'select, insert (tenant_id, code, name, type, parent_id, created_by), ' +
      'update (code, name, type, parent_id, is_active, version, updated_at)',
    'table gl_accounts',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, fiscal_year, period_no, start_date, end_date), ' +
      'update (status, locked_by, locked_at, version, updated_at)',
    'table fiscal_periods',
  );
  // Journals are insert-only: the only update is marking an entry reversed. No deletes.
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, entry_date, period_id, memo, source, source_id, currency, total, reversal_of_id, created_by), ' +
      'update (status, reversed_by_id, reversed_at)',
    'table journal_entries',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, journal_entry_id, position, account_id, debit, credit, currency, memo)',
    'table journal_lines',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop table if exists journal_lines;
    drop table if exists journal_entries;
    drop table if exists fiscal_periods;
    drop table if exists gl_accounts;
    drop function if exists journal_check_balance();
    drop function if exists journal_lines_check_period();
    drop function if exists journal_entries_check_period();
    drop function if exists journal_entries_guard_update();
    drop function if exists gl_accounts_protect_system();
    drop function if exists seed_default_chart_of_accounts();
    delete from document_number_series where doc_type in ('journal', 'credit_note');
    alter table document_number_series
      drop constraint if exists document_number_series_doc_type_check;
    alter table document_number_series
      add constraint document_number_series_doc_type_check
      check (doc_type in (${DOC_TYPES_BEFORE}));
    ${nextNumberFunction('')}
  `);
}
