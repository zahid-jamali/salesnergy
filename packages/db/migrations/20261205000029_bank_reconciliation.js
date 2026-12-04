// Goal 21 decision 2: bank reconciliation. See docs/planning/goal-21-plan.md.
// - A bank statement belongs to one bank money account (money_kind 'bank'). Its lines come from a CSV
//   import or are typed by hand; amount is signed (money in > 0, money out < 0), never zero.
// - bank_matches: one per statement line (a line is matched once), either to journal lines already in
//   the ledger ('match') or to the journal it produced ('adjustment', source 'bank_adjustment').
//   bank_match_lines: the journal lines of a match; a journal line is matched only once, ever.
// - The database checks: lines are on the statement's bank account, a statement line belongs to the
//   match's statement, and nothing about a closed statement (its row, lines or matches) ever changes.
//   Totals (match total = statement line amount) need other rows, so the API checks them under locks.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const SOURCES_BEFORE = `'manual', 'invoice', 'credit_note', 'reversal', 'receipt', 'cheque_clearing', 'money_transfer', 'bill', 'vendor_payment', 'expense'`;
const SOURCES_AFTER = `${SOURCES_BEFORE}, 'bank_adjustment'`;

const TABLES = ['bank_statements', 'bank_statement_lines', 'bank_matches', 'bank_match_lines'];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table journal_entries drop constraint if exists journal_entries_source_check;
    alter table journal_entries add constraint journal_entries_source_check
      check (source in (${SOURCES_AFTER}));

    create table bank_statements (
      id               uuid primary key default gen_random_uuid(),
      tenant_id        uuid not null references tenants (id) on delete restrict,
      bank_account_id  uuid not null,
      period_start     date not null,
      period_end       date not null,
      opening_balance  numeric(18,2) not null,
      closing_balance  numeric(18,2) not null,
      source           text not null check (source in ('csv', 'manual')),
      file_name        text check (file_name is null or length(file_name) between 1 and 255),
      status           text not null default 'open' check (status in ('open', 'closed')),
      book_balance     numeric(18,2),
      difference       numeric(18,2),
      closed_at        timestamptz,
      closed_by        uuid,
      version          integer not null default 1 check (version >= 1),
      created_by       uuid,
      created_at       timestamptz not null default now(),
      updated_at       timestamptz not null default now(),
      constraint bank_statements_tenant_id_id_key unique (tenant_id, id),
      constraint bank_statements_account_fkey foreign key (tenant_id, bank_account_id) references gl_accounts (tenant_id, id),
      constraint bank_statements_closed_by_fkey foreign key (tenant_id, closed_by) references users (tenant_id, id),
      constraint bank_statements_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint bank_statements_period_check check (
        period_end >= period_start and period_start >= date '2000-01-01' and period_end <= date '2100-12-31'
      ),
      constraint bank_statements_closed_check check (
        (status = 'closed') = (closed_at is not null and book_balance is not null and difference is not null)
        and (status <> 'closed' or difference = 0)
      )
    );
    create index bank_statements_account_idx on bank_statements (tenant_id, bank_account_id, period_end desc);

    create table bank_statement_lines (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants (id) on delete restrict,
      statement_id  uuid not null,
      line_no       integer not null check (line_no between 1 and 100000),
      txn_date      date not null,
      description   text not null check (length(btrim(description)) between 1 and 500),
      reference     text check (reference is null or length(reference) between 1 and 100),
      amount        numeric(18,2) not null check (amount <> 0),
      created_by    uuid,
      created_at    timestamptz not null default now(),
      constraint bank_statement_lines_tenant_id_id_key unique (tenant_id, id),
      constraint bank_statement_lines_statement_id_key unique (tenant_id, statement_id, id),
      constraint bank_statement_lines_line_no_key unique (tenant_id, statement_id, line_no),
      constraint bank_statement_lines_statement_fkey foreign key (tenant_id, statement_id) references bank_statements (tenant_id, id),
      constraint bank_statement_lines_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );

    create table bank_matches (
      id                 uuid primary key default gen_random_uuid(),
      tenant_id          uuid not null references tenants (id) on delete restrict,
      statement_id       uuid not null,
      statement_line_id  uuid not null,
      kind               text not null check (kind in ('match', 'adjustment')),
      journal_entry_id   uuid,
      created_by         uuid,
      created_at         timestamptz not null default now(),
      constraint bank_matches_tenant_id_id_key unique (tenant_id, id),
      constraint bank_matches_line_once unique (tenant_id, statement_line_id),
      constraint bank_matches_line_fkey foreign key (tenant_id, statement_id, statement_line_id)
        references bank_statement_lines (tenant_id, statement_id, id),
      constraint bank_matches_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint bank_matches_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint bank_matches_adjustment_entry_check check ((kind = 'adjustment') = (journal_entry_id is not null))
    );
    create index bank_matches_statement_idx on bank_matches (tenant_id, statement_id);

    create table bank_match_lines (
      id               uuid primary key default gen_random_uuid(),
      tenant_id        uuid not null references tenants (id) on delete restrict,
      match_id         uuid not null,
      journal_line_id  uuid not null,
      constraint bank_match_lines_journal_line_once unique (tenant_id, journal_line_id),
      constraint bank_match_lines_match_fkey foreign key (tenant_id, match_id) references bank_matches (tenant_id, id),
      constraint bank_match_lines_journal_line_fkey foreign key (tenant_id, journal_line_id) references journal_lines (tenant_id, id)
    );
    create index bank_match_lines_match_idx on bank_match_lines (tenant_id, match_id);

    -- Statements are for bank money accounts only.
    create function bank_statements_guard_insert() returns trigger
    language plpgsql as $$
    begin
      if not exists (select 1 from gl_accounts a where a.tenant_id = new.tenant_id and a.id = new.bank_account_id
                     and a.is_money_account and a.money_kind = 'bank') then
        raise exception 'bank statements are for bank accounts only'
          using errcode = 'check_violation', constraint = 'bank_statements_bank_account';
      end if;
      if new.status <> 'open' then
        raise exception 'a new bank statement is open'
          using errcode = 'check_violation', constraint = 'bank_statements_closed_locked';
      end if;
      return new;
    end
    $$;
    create trigger bank_statements_guard_insert before insert on bank_statements
      for each row execute function bank_statements_guard_insert();

    -- A closed statement never changes; an open one changes only its status fields (open -> closed).
    create function bank_statements_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status = 'closed'
         or (to_jsonb(new) - 'status' - 'book_balance' - 'difference' - 'closed_at' - 'closed_by'
             - 'version' - 'updated_at')
            <> (to_jsonb(old) - 'status' - 'book_balance' - 'difference' - 'closed_at' - 'closed_by'
             - 'version' - 'updated_at') then
        raise exception 'closed bank statements cannot be changed'
          using errcode = 'check_violation', constraint = 'bank_statements_closed_locked';
      end if;
      return new;
    end
    $$;
    create trigger bank_statements_guard_update before update on bank_statements
      for each row execute function bank_statements_guard_update();

    -- Lines and matches of a closed statement cannot be added, changed or removed.
    create function bank_statement_open_guard() returns trigger
    language plpgsql as $$
    declare
      v_row record;
      v_statement uuid;
      v_status text;
      v_account uuid;
      v_line_account uuid;
    begin
      if tg_op = 'DELETE' then
        v_row := old;
      else
        v_row := new;
      end if;
      if tg_table_name = 'bank_match_lines' then
        select m.statement_id into v_statement from bank_matches m
        where m.tenant_id = v_row.tenant_id and m.id = v_row.match_id;
      else
        v_statement := v_row.statement_id;
      end if;
      select s.status, s.bank_account_id into v_status, v_account from bank_statements s
      where s.tenant_id = v_row.tenant_id and s.id = v_statement;
      if v_status is distinct from 'open' or tg_op = 'UPDATE' then
        raise exception 'closed bank statements cannot be changed'
          using errcode = 'check_violation', constraint = 'bank_statements_closed_locked';
      end if;
      if tg_table_name = 'bank_match_lines' and tg_op = 'INSERT' then
        select l.account_id into v_line_account from journal_lines l
        where l.tenant_id = v_row.tenant_id and l.id = v_row.journal_line_id;
        if v_line_account is distinct from v_account then
          raise exception 'matched journal lines must be on the statement bank account'
            using errcode = 'check_violation', constraint = 'bank_match_lines_account';
        end if;
      end if;
      return v_row;
    end
    $$;
    create trigger bank_statement_lines_guard before insert or update or delete on bank_statement_lines
      for each row execute function bank_statement_open_guard();
    create trigger bank_matches_guard before insert or update or delete on bank_matches
      for each row execute function bank_statement_open_guard();
    create trigger bank_match_lines_guard before insert or update or delete on bank_match_lines
      for each row execute function bank_statement_open_guard();

    -- Give existing unedited default roles the same access as newly seeded companies.
    insert into role_permissions (tenant_id, role_id, permission_key, effect)
    select r.tenant_id, r.id, p.key, 'allow'
    from roles r
    cross join (values ('finance.report.view'), ('finance.bank.reconcile')) as p(key)
    where r.version = 1 and (
      r.template_key in ('company_manager', 'finance_manager', 'accountant')
      or (r.template_key = 'auditor' and p.key = 'finance.report.view')
    )
    on conflict (role_id, permission_key) do nothing;
  `);

  for (const table of TABLES) await enableTenantRls(knex, table);

  await grantToApp(
    knex,
    'select, insert (tenant_id, bank_account_id, period_start, period_end, opening_balance, closing_balance, ' +
      'source, file_name, created_by), ' +
      'update (status, book_balance, difference, closed_at, closed_by, version, updated_at)',
    'table bank_statements',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, statement_id, line_no, txn_date, description, reference, amount, created_by)',
    'table bank_statement_lines',
  );
  await grantToApp(
    knex,
    'select, delete, insert (tenant_id, statement_id, statement_line_id, kind, journal_entry_id, created_by)',
    'table bank_matches',
  );
  await grantToApp(
    knex,
    'select, delete, insert (tenant_id, match_id, journal_line_id)',
    'table bank_match_lines',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  // The ledger is insert-only, so going back is only possible before anything used goal 21 adjustments.
  await knex.raw(`
    do $$
    begin
      if exists (select 1 from journal_entries where source = 'bank_adjustment') then
        raise exception 'bank adjustment journals exist; this migration cannot be rolled back';
      end if;
    end
    $$;
    drop table if exists bank_match_lines;
    drop table if exists bank_matches;
    drop table if exists bank_statement_lines;
    drop table if exists bank_statements;
    drop function if exists bank_statement_open_guard();
    drop function if exists bank_statements_guard_update();
    drop function if exists bank_statements_guard_insert();
    delete from role_permissions where permission_key in ('finance.report.view', 'finance.bank.reconcile');
    alter table journal_entries drop constraint if exists journal_entries_source_check;
    alter table journal_entries add constraint journal_entries_source_check
      check (source in (${SOURCES_BEFORE}));
  `);
}
