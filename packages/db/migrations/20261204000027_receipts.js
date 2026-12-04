// Goal 20 part 1 (receipts): money accounts, the new system accounts, customer receipts with allocations
// (withholding tax, exchange difference), cheques (pending -> cleared / bounced) and money transfers.
// See docs/planning/goal-20-plan.md decisions 1-4, 8 and 10, and docs/rules/money-accounting.md.
// - Money numeric(18,2), exchange rates numeric(18,6). Nothing is ever deleted (no delete grants).
// - "Allocations never above an invoice's open amount" needs other rows, so the API checks it under a
//   lock on the invoices; the database checks every amount on its own row.
// - Document numbers: 'receipt' (RCT) now, and 'bill', 'vendor_payment', 'expense' reserved for part 2.
// - Journal sources: receipts, cheque clearing and money transfers now; bills, vendor payments and
//   expenses reserved for part 2. Their journals are reversed (void, bounce) instead of edited.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const DOC_TYPES_BEFORE = `'quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order', 'goods_receipt', 'journal', 'credit_note'`;
const DOC_TYPES_AFTER = `${DOC_TYPES_BEFORE}, 'receipt', 'bill', 'vendor_payment', 'expense'`;
const CASES_BEFORE = `when 'journal' then 'JV'
          when 'credit_note' then 'CN'`;
const CASES_AFTER = `${CASES_BEFORE}
          when 'receipt' then 'RCT'
          when 'bill' then 'BILL'
          when 'vendor_payment' then 'PAY'
          when 'expense' then 'EXP'`;

const SOURCES_BEFORE = `'manual', 'invoice', 'credit_note', 'reversal'`;
const SOURCES_AFTER = `${SOURCES_BEFORE}, 'receipt', 'cheque_clearing', 'money_transfer', 'bill', 'vendor_payment', 'expense'`;

const KEYS_BEFORE = `'cash', 'bank', 'receivable', 'withholding_receivable', 'inventory', 'payable',
                    'sales_tax_payable', 'retained_earnings', 'sales', 'sales_returns', 'cogs', 'rounding'`;
const KEYS_AFTER = `${KEYS_BEFORE}, 'petty_cash', 'cheques_in_hand', 'input_sales_tax', 'withholding_payable',
                    'customer_advances', 'exchange_gain_loss'`;

/** next_document_number with the given extra prefixes (same body as migrations 22 and 25 otherwise). */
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

/** Journals of these sources are corrected with a credit note, never reversed. */
const guardFunction = (/** @type {string} */ reversible) => `
    create or replace function journal_entries_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status <> 'posted' or new.status <> 'reversed' or not (${reversible})
         or (to_jsonb(new) - 'status' - 'reversed_by_id' - 'reversed_at')
            <> (to_jsonb(old) - 'status' - 'reversed_by_id' - 'reversed_at') then
        raise exception 'posted journal entries cannot be changed; post a reversal'
          using errcode = 'check_violation', constraint = 'journal_entries_immutable';
      end if;
      return new;
    end
    $$;
`;

const NEW_SYSTEM_KEYS = `'petty_cash', 'cheques_in_hand', 'input_sales_tax', 'withholding_payable', 'customer_advances', 'exchange_gain_loss'`;
const NEW_SOURCES = `'receipt', 'cheque_clearing', 'money_transfer', 'bill', 'vendor_payment', 'expense'`;

/**
 * The default chart (migration 25) plus, from this migration on, the goal 20 system accounts and the
 * money-account flags. @param {boolean} goal20
 */
const seedFunction = (goal20) => `
    create or replace function seed_default_chart_of_accounts()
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
      -- A system account whose code a company already uses gets the first free code of "-S", "-S2",
      -- "-S3"..., so every company always has every system account.
      insert into public.gl_accounts (tenant_id, code, name, type, system_key, is_system)
      select v_tenant,
             (select x.cand from (
                select n, case n when 0 then c.code when 1 then c.code || '-S' else c.code || '-S' || n end as cand
                from generate_series(0, 99) as n) x
              where not exists (select 1 from public.gl_accounts g where g.tenant_id = v_tenant and g.code = x.cand)
              order by x.n limit 1),
             c.name, c.type, c.system_key, c.system_key is not null
      from (values
        ('1000', 'Cash', 'asset', 'cash'),
        ('1010', 'Bank', 'asset', 'bank'),
        ('1020', 'Petty Cash', 'asset', 'petty_cash'),
        ('1050', 'Cheques in Hand', 'asset', 'cheques_in_hand'),
        ('1100', 'Accounts Receivable', 'asset', 'receivable'),
        ('1150', 'Withholding Tax Receivable', 'asset', 'withholding_receivable'),
        ('1160', 'Input Sales Tax', 'asset', 'input_sales_tax'),
        ('1200', 'Inventory', 'asset', 'inventory'),
        ('1300', 'Advances and Prepayments', 'asset', null),
        ('1500', 'Fixed Assets', 'asset', null),
        ('2000', 'Accounts Payable', 'liability', 'payable'),
        ('2100', 'Sales Tax Payable', 'liability', 'sales_tax_payable'),
        ('2150', 'Withholding Tax Payable', 'liability', 'withholding_payable'),
        ('2200', 'Accrued Expenses', 'liability', null),
        ('2300', 'Customer Advances', 'liability', 'customer_advances'),
        ('3000', 'Owner''s Equity', 'equity', null),
        ('3100', 'Retained Earnings', 'equity', 'retained_earnings'),
        ('4000', 'Sales', 'income', 'sales'),
        ('4100', 'Sales Returns', 'income', 'sales_returns'),
        ('4200', 'Other Income', 'income', null),
        ('4300', 'Exchange Gain/Loss', 'income', 'exchange_gain_loss'),
        ('5000', 'Cost of Goods Sold', 'expense', 'cogs'),
        ('5900', 'Rounding', 'expense', 'rounding'),
        ('6000', 'Salaries and Wages', 'expense', null),
        ('6100', 'Rent', 'expense', null),
        ('6200', 'Utilities', 'expense', null),
        ('6300', 'Office Expenses', 'expense', null),
        ('6400', 'Transport and Delivery', 'expense', null),
        ('6500', 'Bank Charges', 'expense', null)
      ) as c (code, name, type, system_key)
      where (${goal20 ? 'true' : `c.system_key is null or c.system_key not in (${NEW_SYSTEM_KEYS})`})
        and ((c.system_key is null and not exists (
              select 1 from public.gl_accounts g where g.tenant_id = v_tenant and g.code = c.code))
         or (c.system_key is not null and not exists (
              select 1 from public.gl_accounts g where g.tenant_id = v_tenant and g.system_key = c.system_key)));
      ${
        goal20
          ? `update public.gl_accounts
      set is_money_account = true, money_kind = system_key
      where tenant_id = v_tenant and system_key in ('cash', 'bank', 'petty_cash') and not is_money_account;`
          : ''
      }
    end
    $$;
`;

const TABLES = ['receipts', 'receipt_allocations', 'money_transfers'];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table document_number_series
      drop constraint if exists document_number_series_doc_type_check;
    alter table document_number_series
      add constraint document_number_series_doc_type_check
      check (doc_type in (${DOC_TYPES_AFTER}));
    ${nextNumberFunction(CASES_AFTER)}

    alter table journal_entries drop constraint if exists journal_entries_source_check;
    alter table journal_entries add constraint journal_entries_source_check
      check (source in (${SOURCES_AFTER}));
    ${guardFunction(`old.source not in ('invoice', 'credit_note', 'reversal')`)}

    -- Money accounts (decision 1): asset accounts money goes in or out of.
    alter table gl_accounts drop constraint if exists gl_accounts_system_key_check;
    alter table gl_accounts add constraint gl_accounts_system_key_check
      check (system_key is null or system_key in (${KEYS_AFTER}));
    alter table gl_accounts
      add column is_money_account boolean not null default false,
      add column money_kind text check (money_kind is null or money_kind in ('cash', 'bank', 'petty_cash'));
    alter table gl_accounts add constraint gl_accounts_money_check check (
      (money_kind is not null) = is_money_account and (not is_money_account or type = 'asset')
    );
    create index gl_accounts_tenant_money_idx on gl_accounts (tenant_id, code) where is_money_account;

    -- System accounts keep type, key and active flag; the system Cash, Bank and Petty Cash accounts also
    -- stay money accounts of their kind.
    create or replace function gl_accounts_protect_system() returns trigger
    language plpgsql as $$
    begin
      if old.is_system and (
        new.type <> old.type or new.is_system <> old.is_system
        or new.system_key is distinct from old.system_key or not new.is_active
        or (old.is_money_account and old.system_key in ('cash', 'bank', 'petty_cash') and (
          not new.is_money_account or new.money_kind is distinct from old.money_kind))
      ) then
        raise exception 'system accounts cannot change type or be deactivated'
          using errcode = 'check_violation', constraint = 'gl_accounts_system_protected';
      end if;
      return new;
    end
    $$;

    ${seedFunction(true)}

    -- Existing companies get the new system accounts and flags now.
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

    create table receipts (
      id                   uuid primary key default gen_random_uuid(),
      tenant_id            uuid not null references tenants (id) on delete restrict,
      number               text not null check (length(number) between 1 and 40),
      customer_id          uuid not null,
      receipt_date         date not null,
      money_account_id     uuid not null,
      method               text not null check (method in ('cash', 'bank_transfer', 'cheque', 'card')),
      currency             char(3) not null check (currency ~ '^[A-Z]{3}$'),
      amount               numeric(18,2) not null check (amount > 0),
      unallocated_amount   numeric(18,2) check (unallocated_amount is null or unallocated_amount >= 0),
      reference            text check (reference is null or length(reference) <= 100),
      notes                text check (notes is null or length(notes) <= 2000),
      cheque_number        text check (cheque_number is null or length(btrim(cheque_number)) between 1 and 40),
      cheque_bank          text check (cheque_bank is null or length(btrim(cheque_bank)) between 1 and 120),
      cheque_date          date,
      cheque_status        text check (cheque_status is null or cheque_status in ('pending', 'cleared', 'bounced')),
      cleared_date         date,
      clearing_journal_id  uuid,
      status               text not null default 'draft' check (status in ('draft', 'posted', 'void', 'bounced')),
      journal_entry_id     uuid,
      posted_at            timestamptz,
      posted_by            uuid,
      voided_at            timestamptz,
      voided_by            uuid,
      void_reason          text check (void_reason is null or length(btrim(void_reason)) between 3 and 1000),
      bounced_at           timestamptz,
      bounce_reason        text check (bounce_reason is null or length(btrim(bounce_reason)) between 3 and 1000),
      version              integer not null default 1,
      created_by           uuid,
      created_at           timestamptz not null default now(),
      updated_at           timestamptz not null default now(),
      constraint receipts_tenant_id_id_key unique (tenant_id, id),
      constraint receipts_tenant_number_key unique (tenant_id, number),
      constraint receipts_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint receipts_money_account_fkey foreign key (tenant_id, money_account_id) references gl_accounts (tenant_id, id),
      constraint receipts_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint receipts_clearing_journal_fkey foreign key (tenant_id, clearing_journal_id) references journal_entries (tenant_id, id),
      constraint receipts_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint receipts_voided_by_fkey foreign key (tenant_id, voided_by) references users (tenant_id, id),
      constraint receipts_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint receipts_cheque_check check (
        (method = 'cheque') = (cheque_number is not null and cheque_bank is not null and cheque_date is not null)
        and (method = 'cheque' or cheque_status is null)
      ),
      constraint receipts_posted_check check (
        (status = 'draft' and journal_entry_id is null and posted_at is null)
        or (status in ('posted', 'bounced') and journal_entry_id is not null and posted_at is not null
            and unallocated_amount is not null)
        or (status = 'void' and (journal_entry_id is null) = (posted_at is null))
      ),
      constraint receipts_cheque_posted_check check (
        method <> 'cheque' or (journal_entry_id is null) = (cheque_status is null)
      ),
      constraint receipts_cleared_check check (
        (cleared_date is not null) = (clearing_journal_id is not null)
        and (cheque_status <> 'cleared' or cleared_date is not null)
      ),
      constraint receipts_void_check check ((status = 'void') = (voided_at is not null and void_reason is not null)),
      constraint receipts_bounce_check check (
        (status = 'bounced') = (bounced_at is not null and bounce_reason is not null)
        and (status <> 'bounced' or cheque_status = 'bounced')
      )
    );
    create unique index receipts_tenant_journal_key on receipts (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index receipts_tenant_date_idx on receipts (tenant_id, receipt_date desc, number desc);
    create index receipts_customer_idx on receipts (tenant_id, customer_id, receipt_date desc);
    create index receipts_cheques_idx on receipts (tenant_id, cheque_status, cheque_date)
      where cheque_status is not null;

    -- amount: what this receipt settles of the invoice, in the invoice currency. rate: base per unit of
    -- the invoice currency at settlement (1 for base-currency invoices). base_amount = round(amount x
    -- rate): the value received for it, withholding tax included. At posting: base_carrying_amount is
    -- what leaves Accounts Receivable (the invoice's own rate) and exchange_difference = base_amount -
    -- base_carrying_amount (positive gain, negative loss: the one signed amount).
    create table receipt_allocations (
      id                    uuid primary key default gen_random_uuid(),
      tenant_id             uuid not null references tenants (id) on delete restrict,
      receipt_id            uuid not null,
      invoice_id            uuid not null,
      currency              char(3) not null check (currency ~ '^[A-Z]{3}$'),
      amount                numeric(18,2) not null check (amount > 0),
      rate                  numeric(18,6) not null check (rate > 0),
      base_amount           numeric(18,2) not null check (base_amount >= 0),
      withholding_amount    numeric(18,2) not null default 0 check (withholding_amount >= 0),
      base_carrying_amount  numeric(18,2) check (base_carrying_amount is null or base_carrying_amount >= 0),
      exchange_difference   numeric(18,2),
      created_at            timestamptz not null default now(),
      constraint receipt_allocations_tenant_id_id_key unique (tenant_id, id),
      constraint receipt_allocations_invoice_once unique (tenant_id, receipt_id, invoice_id),
      constraint receipt_allocations_receipt_fkey foreign key (tenant_id, receipt_id) references receipts (tenant_id, id),
      constraint receipt_allocations_invoice_fkey foreign key (tenant_id, invoice_id) references invoices (tenant_id, id),
      constraint receipt_allocations_wht_check check (withholding_amount <= base_amount),
      constraint receipt_allocations_posted_check check (
        (base_carrying_amount is null) = (exchange_difference is null)
        and (exchange_difference is null or exchange_difference = base_amount - base_carrying_amount)
      )
    );
    create index receipt_allocations_invoice_idx on receipt_allocations (tenant_id, invoice_id);
    create index receipt_allocations_receipt_idx on receipt_allocations (tenant_id, receipt_id);

    -- Decision 8: money moved between two money accounts. Insert-only, with its journal.
    create table money_transfers (
      id                uuid primary key,
      tenant_id         uuid not null references tenants (id) on delete restrict,
      transfer_date     date not null,
      from_account_id   uuid not null,
      to_account_id     uuid not null,
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      amount            numeric(18,2) not null check (amount > 0),
      memo              text check (memo is null or length(memo) <= 500),
      request_key       uuid,
      journal_entry_id  uuid not null,
      created_by        uuid,
      created_at        timestamptz not null default now(),
      constraint money_transfers_tenant_id_id_key unique (tenant_id, id),
      constraint money_transfers_from_fkey foreign key (tenant_id, from_account_id) references gl_accounts (tenant_id, id),
      constraint money_transfers_to_fkey foreign key (tenant_id, to_account_id) references gl_accounts (tenant_id, id),
      constraint money_transfers_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint money_transfers_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint money_transfers_accounts_check check (from_account_id <> to_account_id)
    );
    create unique index money_transfers_request_key on money_transfers (tenant_id, request_key)
      where request_key is not null;
    create index money_transfers_tenant_date_idx on money_transfers (tenant_id, transfer_date desc, created_at desc);

    -- A posted receipt changes only along its life: void, cheque cleared, cheque bounced. Void and
    -- bounced receipts never change.
    create function receipts_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status in ('void', 'bounced')
         or (old.status = 'posted' and (
           new.status not in ('posted', 'void', 'bounced')
           or (to_jsonb(new) - 'status' - 'cheque_status' - 'cleared_date' - 'clearing_journal_id'
               - 'voided_at' - 'voided_by' - 'void_reason' - 'bounced_at' - 'bounce_reason'
               - 'version' - 'updated_at')
              <> (to_jsonb(old) - 'status' - 'cheque_status' - 'cleared_date' - 'clearing_journal_id'
               - 'voided_at' - 'voided_by' - 'void_reason' - 'bounced_at' - 'bounce_reason'
               - 'version' - 'updated_at')
           or (old.cheque_status = 'cleared' and new.cheque_status = 'pending'))) then
        raise exception 'posted receipts cannot be changed'
          using errcode = 'check_violation', constraint = 'receipts_immutable';
      end if;
      return new;
    end
    $$;
    create trigger receipts_guard_update before update on receipts
      for each row execute function receipts_guard_update();

    -- Allocations are added to, and worked out on, draft receipts only.
    create function receipt_allocations_guard() returns trigger
    language plpgsql as $$
    declare
      v_status text;
    begin
      select status into v_status from receipts where tenant_id = new.tenant_id and id = new.receipt_id;
      if v_status is distinct from 'draft' or (tg_op = 'UPDATE' and (
          (to_jsonb(new) - 'base_carrying_amount' - 'exchange_difference')
          <> (to_jsonb(old) - 'base_carrying_amount' - 'exchange_difference'))) then
        raise exception 'allocations can only be added to or changed on a draft receipt'
          using errcode = 'check_violation', constraint = 'receipt_allocations_draft_only';
      end if;
      return new;
    end
    $$;
    create trigger receipt_allocations_guard before insert or update on receipt_allocations
      for each row execute function receipt_allocations_guard();
  `);

  for (const table of TABLES) await enableTenantRls(knex, table);

  await grantToApp(knex, 'update (is_money_account, money_kind)', 'table gl_accounts');
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, customer_id, receipt_date, money_account_id, method, currency, amount, ' +
      'reference, notes, cheque_number, cheque_bank, cheque_date, created_by), ' +
      'update (status, unallocated_amount, cheque_status, cleared_date, clearing_journal_id, journal_entry_id, ' +
      'posted_at, posted_by, voided_at, voided_by, void_reason, bounced_at, bounce_reason, version, updated_at)',
    'table receipts',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, receipt_id, invoice_id, currency, amount, rate, base_amount, withholding_amount), ' +
      'update (base_carrying_amount, exchange_difference)',
    'table receipt_allocations',
  );
  await grantToApp(
    knex,
    'select, insert (id, tenant_id, transfer_date, from_account_id, to_account_id, currency, amount, memo, ' +
      'request_key, journal_entry_id, created_by)',
    'table money_transfers',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  // The ledger is insert-only, so going back is only possible before anything used goal 20.
  await knex.raw(`
    do $$
    begin
      if exists (select 1 from journal_entries where source in (${NEW_SOURCES}))
         or exists (select 1 from journal_lines l join gl_accounts a on a.id = l.account_id
                    where a.system_key in (${NEW_SYSTEM_KEYS})) then
        raise exception 'goal 20 postings exist; this migration cannot be rolled back';
      end if;
    end
    $$;
    drop table if exists money_transfers;
    drop table if exists receipt_allocations;
    drop table if exists receipts;
    drop function if exists receipts_guard_update();
    drop function if exists receipt_allocations_guard();
    delete from gl_accounts where system_key in (${NEW_SYSTEM_KEYS});
    delete from document_number_series where doc_type in ('receipt', 'bill', 'vendor_payment', 'expense');
    alter table document_number_series
      drop constraint if exists document_number_series_doc_type_check;
    alter table document_number_series
      add constraint document_number_series_doc_type_check
      check (doc_type in (${DOC_TYPES_BEFORE}));
    ${nextNumberFunction(CASES_BEFORE)}
    alter table journal_entries drop constraint if exists journal_entries_source_check;
    alter table journal_entries add constraint journal_entries_source_check
      check (source in (${SOURCES_BEFORE}));
    ${guardFunction(`old.source = 'manual'`)}
    alter table gl_accounts drop constraint if exists gl_accounts_system_key_check;
    alter table gl_accounts add constraint gl_accounts_system_key_check
      check (system_key is null or system_key in (${KEYS_BEFORE}));
    alter table gl_accounts drop constraint if exists gl_accounts_money_check;
    drop index if exists gl_accounts_tenant_money_idx;
    alter table gl_accounts drop column if exists is_money_account, drop column if exists money_kind;
    create or replace function gl_accounts_protect_system() returns trigger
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
    ${seedFunction(false)}
  `);
}
