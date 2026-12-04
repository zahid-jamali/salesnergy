// Goal 20 part 2: vendor bills, vendor payments with allocations, and expenses.
// See docs/planning/goal-20-plan.md decisions 5-7, 9 and 10, and docs/rules/money-accounting.md.
// - Money numeric(18,2), quantities numeric(18,3). Nothing is ever deleted (no delete grants): when a draft's
//   lines are replaced, the document's lines_revision goes up and only lines of that revision count.
// - Rules that need other rows (billed quantity never above received, allocations never above a bill's
//   open amount, the payment amount = allocations - withholding) are checked by the API under row locks;
//   the database checks every row on its own and keeps posted rows unchanged.
// - Nobody approves a bill or expense they created, last edited or submitted (also checked by the API).
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/**
 * Posted journals change only to reversed (and nothing else on the row). @param {string} reversible
 * which journals may become reversed.
 */
const journalGuard = (reversible) => `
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
// Manual journals are reversed directly. A document's journal (receipt, bill, payment, expense, cheque
// clearing, transfer) only by its own service, which names the journal in app.document_reversal for
// this transaction. Invoices, credit notes and reversals are never reversed.
const GUARD_NOW = `old.source = 'manual' or (old.source not in ('invoice', 'credit_note', 'reversal')
           and coalesce(current_setting('app.document_reversal', true), '') = old.id::text)`;
const GUARD_BEFORE = `old.source not in ('invoice', 'credit_note', 'reversal')`;

const TABLES = [
  'bills',
  'bill_lines',
  'vendor_payments',
  'vendor_payment_allocations',
  'expenses',
  'expense_lines',
];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    ${journalGuard(GUARD_NOW)}

    create table bills (
      id                 uuid primary key default gen_random_uuid(),
      tenant_id          uuid not null references tenants (id) on delete restrict,
      number             text not null check (length(number) between 1 and 40),
      vendor_id          uuid not null,
      vendor_bill_number text not null check (length(btrim(vendor_bill_number)) between 1 and 60),
      purchase_order_id  uuid,
      goods_receipt_id   uuid,
      bill_date          date not null,
      due_date           date,
      currency           char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal           numeric(18,2) not null check (subtotal >= 0),
      tax_total          numeric(18,2) not null check (tax_total >= 0),
      grand_total        numeric(18,2) not null check (grand_total >= 0),
      notes              text check (notes is null or length(notes) <= 4000),
      lines_revision     integer not null default 1 check (lines_revision >= 1),
      status             text not null default 'draft'
                         check (status in ('draft', 'submitted', 'approved', 'posted', 'partially_paid', 'paid', 'void')),
      submitted_by       uuid,
      submitted_at       timestamptz,
      approved_by        uuid,
      approved_at        timestamptz,
      journal_entry_id   uuid,
      posted_at          timestamptz,
      posted_by          uuid,
      voided_at          timestamptz,
      voided_by          uuid,
      void_reason        text check (void_reason is null or length(btrim(void_reason)) between 3 and 1000),
      version            integer not null default 1,
      created_by         uuid,
      updated_by         uuid,
      created_at         timestamptz not null default now(),
      updated_at         timestamptz not null default now(),
      constraint bills_tenant_id_id_key unique (tenant_id, id),
      constraint bills_tenant_number_key unique (tenant_id, number),
      constraint bills_vendor_fkey foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
      constraint bills_po_fkey foreign key (tenant_id, purchase_order_id) references purchase_orders (tenant_id, id),
      constraint bills_gr_fkey foreign key (tenant_id, goods_receipt_id) references goods_receipts (tenant_id, id),
      constraint bills_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint bills_submitted_by_fkey foreign key (tenant_id, submitted_by) references users (tenant_id, id),
      constraint bills_approved_by_fkey foreign key (tenant_id, approved_by) references users (tenant_id, id),
      constraint bills_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint bills_voided_by_fkey foreign key (tenant_id, voided_by) references users (tenant_id, id),
      constraint bills_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint bills_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id),
      constraint bills_totals_check check (grand_total = subtotal + tax_total),
      constraint bills_due_check check (due_date is null or due_date >= bill_date),
      constraint bills_gr_needs_po check (goods_receipt_id is null or purchase_order_id is not null),
      constraint bills_posted_check check (
        (status in ('draft', 'submitted', 'approved') and journal_entry_id is null and posted_at is null)
        or (status in ('posted', 'partially_paid', 'paid') and journal_entry_id is not null and posted_at is not null)
        or (status = 'void' and (journal_entry_id is null) = (posted_at is null))
      ),
      constraint bills_approved_check check (status <> 'approved' or approved_by is not null),
      constraint bills_void_check check ((status = 'void') = (voided_at is not null and void_reason is not null)),
      constraint bills_no_self_approval check (
        approved_by is null or (
          approved_by is distinct from created_by
          and approved_by is distinct from updated_by
          and approved_by is distinct from submitted_by
        )
      )
    );
    -- The vendor's own bill number is entered once per vendor (a void bill frees it).
    create unique index bills_vendor_bill_number_key
      on bills (tenant_id, vendor_id, lower(btrim(vendor_bill_number))) where status <> 'void';
    create unique index bills_tenant_journal_key on bills (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index bills_tenant_date_idx on bills (tenant_id, bill_date desc, number desc);
    create index bills_vendor_idx on bills (tenant_id, vendor_id, bill_date desc);
    create index bills_po_idx on bills (tenant_id, purchase_order_id) where purchase_order_id is not null;

    create table bill_lines (
      id                     uuid primary key default gen_random_uuid(),
      tenant_id              uuid not null references tenants (id) on delete restrict,
      bill_id                uuid not null,
      revision               integer not null check (revision >= 1),
      position               integer not null check (position between 1 and 500),
      description            text not null check (length(btrim(description)) between 1 and 2000),
      account_id             uuid not null,
      quantity               numeric(18,3) not null check (quantity > 0),
      unit_price             numeric(18,2) not null check (unit_price >= 0),
      tax_rate               numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      net_amount             numeric(18,2) not null,
      tax_amount             numeric(18,2) not null,
      total_amount           numeric(18,2) not null,
      purchase_order_line_id uuid,
      goods_receipt_line_id  uuid,
      created_at             timestamptz not null default now(),
      constraint bill_lines_tenant_id_id_key unique (tenant_id, id),
      constraint bill_lines_position_key unique (tenant_id, bill_id, revision, position),
      constraint bill_lines_bill_fkey foreign key (tenant_id, bill_id) references bills (tenant_id, id),
      constraint bill_lines_account_fkey foreign key (tenant_id, account_id) references gl_accounts (tenant_id, id),
      constraint bill_lines_po_line_fkey foreign key (tenant_id, purchase_order_line_id) references purchase_order_lines (tenant_id, id),
      constraint bill_lines_gr_line_fkey foreign key (tenant_id, goods_receipt_line_id) references goods_receipt_lines (tenant_id, id),
      constraint bill_lines_gr_needs_po check (goods_receipt_line_id is null or purchase_order_line_id is not null),
      constraint bill_lines_amounts_check check (
        net_amount = round(quantity * unit_price, 2)
        and tax_amount = round(net_amount * tax_rate / 100, 2)
        and total_amount = net_amount + tax_amount
      )
    );
    create index bill_lines_bill_idx on bill_lines (tenant_id, bill_id, revision, position);
    create index bill_lines_po_line_idx on bill_lines (tenant_id, purchase_order_line_id)
      where purchase_order_line_id is not null;
    create index bill_lines_gr_line_idx on bill_lines (tenant_id, goods_receipt_line_id)
      where goods_receipt_line_id is not null;

    create table vendor_payments (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      vendor_id         uuid not null,
      payment_date      date not null,
      money_account_id  uuid not null,
      method            text not null check (method in ('cash', 'bank_transfer', 'cheque', 'card')),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      amount            numeric(18,2) not null check (amount > 0),
      reference         text check (reference is null or length(reference) <= 100),
      notes             text check (notes is null or length(notes) <= 2000),
      cheque_number     text check (cheque_number is null or length(btrim(cheque_number)) between 1 and 40),
      cheque_bank       text check (cheque_bank is null or length(btrim(cheque_bank)) between 1 and 120),
      cheque_date       date,
      status            text not null default 'draft' check (status in ('draft', 'posted', 'void')),
      journal_entry_id  uuid,
      posted_at         timestamptz,
      posted_by         uuid,
      voided_at         timestamptz,
      voided_by         uuid,
      void_reason       text check (void_reason is null or length(btrim(void_reason)) between 3 and 1000),
      version           integer not null default 1,
      created_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint vendor_payments_tenant_id_id_key unique (tenant_id, id),
      constraint vendor_payments_tenant_number_key unique (tenant_id, number),
      constraint vendor_payments_vendor_fkey foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
      constraint vendor_payments_money_account_fkey foreign key (tenant_id, money_account_id) references gl_accounts (tenant_id, id),
      constraint vendor_payments_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint vendor_payments_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint vendor_payments_voided_by_fkey foreign key (tenant_id, voided_by) references users (tenant_id, id),
      constraint vendor_payments_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint vendor_payments_cheque_check check (
        (method = 'cheque') = (cheque_number is not null and cheque_bank is not null and cheque_date is not null)
      ),
      constraint vendor_payments_posted_check check (
        (status = 'draft' and journal_entry_id is null and posted_at is null)
        or (status = 'posted' and journal_entry_id is not null and posted_at is not null)
        or (status = 'void' and (journal_entry_id is null) = (posted_at is null))
      ),
      constraint vendor_payments_void_check check ((status = 'void') = (voided_at is not null and void_reason is not null))
    );
    create unique index vendor_payments_tenant_journal_key on vendor_payments (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index vendor_payments_tenant_date_idx on vendor_payments (tenant_id, payment_date desc, number desc);
    create index vendor_payments_vendor_idx on vendor_payments (tenant_id, vendor_id, payment_date desc);

    -- amount: what this payment settles of the bill, withholding included; the vendor gets amount -
    -- withholding_amount, and the withholding is owed to the tax office.
    create table vendor_payment_allocations (
      id                  uuid primary key default gen_random_uuid(),
      tenant_id           uuid not null references tenants (id) on delete restrict,
      vendor_payment_id   uuid not null,
      bill_id             uuid not null,
      amount              numeric(18,2) not null check (amount > 0),
      withholding_amount  numeric(18,2) not null default 0 check (withholding_amount >= 0),
      created_at          timestamptz not null default now(),
      constraint vp_allocations_tenant_id_id_key unique (tenant_id, id),
      constraint vp_allocations_bill_once unique (tenant_id, vendor_payment_id, bill_id),
      constraint vp_allocations_payment_fkey foreign key (tenant_id, vendor_payment_id) references vendor_payments (tenant_id, id),
      constraint vp_allocations_bill_fkey foreign key (tenant_id, bill_id) references bills (tenant_id, id),
      constraint vp_allocations_wht_check check (withholding_amount <= amount)
    );
    create index vp_allocations_bill_idx on vendor_payment_allocations (tenant_id, bill_id);
    create index vp_allocations_payment_idx on vendor_payment_allocations (tenant_id, vendor_payment_id);

    create table expenses (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      expense_date      date not null,
      money_account_id  uuid not null,
      payee             text not null check (length(btrim(payee)) between 1 and 200),
      reference         text check (reference is null or length(reference) <= 100),
      notes             text check (notes is null or length(notes) <= 2000),
      receipt_file_id   uuid,
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal          numeric(18,2) not null check (subtotal > 0),
      tax_total         numeric(18,2) not null check (tax_total >= 0),
      grand_total       numeric(18,2) not null check (grand_total > 0),
      lines_revision    integer not null default 1 check (lines_revision >= 1),
      status            text not null default 'draft'
                        check (status in ('draft', 'submitted', 'approved', 'posted', 'void')),
      submitted_by      uuid,
      submitted_at      timestamptz,
      approved_by       uuid,
      approved_at       timestamptz,
      journal_entry_id  uuid,
      posted_at         timestamptz,
      posted_by         uuid,
      voided_at         timestamptz,
      voided_by         uuid,
      void_reason       text check (void_reason is null or length(btrim(void_reason)) between 3 and 1000),
      version           integer not null default 1,
      created_by        uuid,
      updated_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint expenses_tenant_id_id_key unique (tenant_id, id),
      constraint expenses_tenant_number_key unique (tenant_id, number),
      constraint expenses_money_account_fkey foreign key (tenant_id, money_account_id) references gl_accounts (tenant_id, id),
      constraint expenses_file_fkey foreign key (tenant_id, receipt_file_id) references tenant_files (tenant_id, id),
      constraint expenses_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint expenses_submitted_by_fkey foreign key (tenant_id, submitted_by) references users (tenant_id, id),
      constraint expenses_approved_by_fkey foreign key (tenant_id, approved_by) references users (tenant_id, id),
      constraint expenses_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint expenses_voided_by_fkey foreign key (tenant_id, voided_by) references users (tenant_id, id),
      constraint expenses_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint expenses_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id),
      constraint expenses_totals_check check (grand_total = subtotal + tax_total),
      constraint expenses_posted_check check (
        (status in ('draft', 'submitted', 'approved') and journal_entry_id is null and posted_at is null)
        or (status = 'posted' and journal_entry_id is not null and posted_at is not null)
        or (status = 'void' and (journal_entry_id is null) = (posted_at is null))
      ),
      constraint expenses_approved_check check (status <> 'approved' or approved_by is not null),
      constraint expenses_void_check check ((status = 'void') = (voided_at is not null and void_reason is not null)),
      constraint expenses_no_self_approval check (
        approved_by is null or (
          approved_by is distinct from created_by
          and approved_by is distinct from updated_by
          and approved_by is distinct from submitted_by
        )
      )
    );
    -- One file is the receipt of one expense.
    create unique index expenses_receipt_file_key on expenses (tenant_id, receipt_file_id)
      where receipt_file_id is not null;
    create unique index expenses_tenant_journal_key on expenses (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index expenses_tenant_date_idx on expenses (tenant_id, expense_date desc, number desc);
    create index expenses_money_account_idx on expenses (tenant_id, money_account_id, expense_date desc);

    create table expense_lines (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants (id) on delete restrict,
      expense_id    uuid not null,
      revision      integer not null check (revision >= 1),
      position      integer not null check (position between 1 and 200),
      account_id    uuid not null,
      description   text check (description is null or length(description) <= 2000),
      amount        numeric(18,2) not null check (amount > 0),
      tax_rate      numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      tax_amount    numeric(18,2) not null,
      total_amount  numeric(18,2) not null,
      created_at    timestamptz not null default now(),
      constraint expense_lines_tenant_id_id_key unique (tenant_id, id),
      constraint expense_lines_position_key unique (tenant_id, expense_id, revision, position),
      constraint expense_lines_expense_fkey foreign key (tenant_id, expense_id) references expenses (tenant_id, id),
      constraint expense_lines_account_fkey foreign key (tenant_id, account_id) references gl_accounts (tenant_id, id),
      constraint expense_lines_amounts_check check (
        tax_amount = round(amount * tax_rate / 100, 2) and total_amount = amount + tax_amount
      )
    );
    create index expense_lines_expense_idx on expense_lines (tenant_id, expense_id, revision, position);

    -- Bills: a draft changes freely; submitted and approved bills keep their content; posted bills only
    -- move between posted / partially_paid / paid and to void; void bills never change.
    create function bills_guard_update() returns trigger
    language plpgsql as $$
    declare
      v_content_new jsonb := to_jsonb(new) - 'status' - 'submitted_by' - 'submitted_at' - 'approved_by'
        - 'approved_at' - 'journal_entry_id' - 'posted_at' - 'posted_by' - 'voided_at' - 'voided_by'
        - 'void_reason' - 'version' - 'updated_at';
      v_content_old jsonb := to_jsonb(old) - 'status' - 'submitted_by' - 'submitted_at' - 'approved_by'
        - 'approved_at' - 'journal_entry_id' - 'posted_at' - 'posted_by' - 'voided_at' - 'voided_by'
        - 'void_reason' - 'version' - 'updated_at';
    begin
      if old.status = 'void'
         or (old.status in ('submitted', 'approved') and v_content_new <> v_content_old)
         or (old.status in ('posted', 'partially_paid', 'paid') and (
           new.status not in ('posted', 'partially_paid', 'paid', 'void')
           or v_content_new <> v_content_old
           or new.journal_entry_id is distinct from old.journal_entry_id
           or new.posted_at is distinct from old.posted_at
           or new.posted_by is distinct from old.posted_by
           or new.approved_by is distinct from old.approved_by
           or new.submitted_by is distinct from old.submitted_by)) then
        raise exception 'this bill cannot be changed'
          using errcode = 'check_violation', constraint = 'bills_immutable';
      end if;
      return new;
    end
    $$;
    create trigger bills_guard_update before update on bills
      for each row execute function bills_guard_update();

    -- Expenses: the same life without the paid states.
    create function expenses_guard_update() returns trigger
    language plpgsql as $$
    declare
      v_content_new jsonb := to_jsonb(new) - 'status' - 'submitted_by' - 'submitted_at' - 'approved_by'
        - 'approved_at' - 'journal_entry_id' - 'posted_at' - 'posted_by' - 'voided_at' - 'voided_by'
        - 'void_reason' - 'version' - 'updated_at';
      v_content_old jsonb := to_jsonb(old) - 'status' - 'submitted_by' - 'submitted_at' - 'approved_by'
        - 'approved_at' - 'journal_entry_id' - 'posted_at' - 'posted_by' - 'voided_at' - 'voided_by'
        - 'void_reason' - 'version' - 'updated_at';
    begin
      if old.status = 'void'
         or (old.status in ('submitted', 'approved') and v_content_new <> v_content_old)
         or (old.status = 'posted' and (
           new.status not in ('posted', 'void')
           or v_content_new <> v_content_old
           or new.journal_entry_id is distinct from old.journal_entry_id
           or new.posted_at is distinct from old.posted_at
           or new.posted_by is distinct from old.posted_by
           or new.approved_by is distinct from old.approved_by
           or new.submitted_by is distinct from old.submitted_by)) then
        raise exception 'this expense cannot be changed'
          using errcode = 'check_violation', constraint = 'expenses_immutable';
      end if;
      return new;
    end
    $$;
    create trigger expenses_guard_update before update on expenses
      for each row execute function expenses_guard_update();

    -- Vendor payments: a posted payment only becomes void; void payments never change.
    create function vendor_payments_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status = 'void'
         or (old.status = 'posted' and (
           new.status not in ('posted', 'void')
           or (to_jsonb(new) - 'status' - 'voided_at' - 'voided_by' - 'void_reason' - 'version' - 'updated_at')
              <> (to_jsonb(old) - 'status' - 'voided_at' - 'voided_by' - 'void_reason' - 'version' - 'updated_at'))) then
        raise exception 'posted vendor payments cannot be changed'
          using errcode = 'check_violation', constraint = 'vendor_payments_immutable';
      end if;
      return new;
    end
    $$;
    create trigger vendor_payments_guard_update before update on vendor_payments
      for each row execute function vendor_payments_guard_update();

    -- Lines are only added to a draft, at its current lines revision. Allocations only to a draft payment.
    create function bill_lines_guard() returns trigger
    language plpgsql as $$
    begin
      if not exists (select 1 from bills b where b.tenant_id = new.tenant_id and b.id = new.bill_id
                     and b.status = 'draft' and b.lines_revision = new.revision) then
        raise exception 'lines can only be added to a draft bill'
          using errcode = 'check_violation', constraint = 'bill_lines_draft_only';
      end if;
      return new;
    end
    $$;
    create trigger bill_lines_guard before insert on bill_lines
      for each row execute function bill_lines_guard();

    create function expense_lines_guard() returns trigger
    language plpgsql as $$
    begin
      if not exists (select 1 from expenses e where e.tenant_id = new.tenant_id and e.id = new.expense_id
                     and e.status = 'draft' and e.lines_revision = new.revision) then
        raise exception 'lines can only be added to a draft expense'
          using errcode = 'check_violation', constraint = 'expense_lines_draft_only';
      end if;
      return new;
    end
    $$;
    create trigger expense_lines_guard before insert on expense_lines
      for each row execute function expense_lines_guard();

    create function vp_allocations_guard() returns trigger
    language plpgsql as $$
    begin
      if not exists (select 1 from vendor_payments p where p.tenant_id = new.tenant_id
                     and p.id = new.vendor_payment_id and p.status = 'draft') then
        raise exception 'allocations can only be added to a draft payment'
          using errcode = 'check_violation', constraint = 'vp_allocations_draft_only';
      end if;
      return new;
    end
    $$;
    create trigger vp_allocations_guard before insert on vendor_payment_allocations
      for each row execute function vp_allocations_guard();
  `);

  for (const table of TABLES) await enableTenantRls(knex, table);

  await grantToApp(
    knex,
    'select, insert (tenant_id, number, vendor_id, vendor_bill_number, purchase_order_id, goods_receipt_id, ' +
      'bill_date, due_date, currency, subtotal, tax_total, grand_total, notes, created_by, updated_by), ' +
      'update (vendor_bill_number, bill_date, due_date, subtotal, tax_total, grand_total, notes, lines_revision, ' +
      'status, submitted_by, submitted_at, approved_by, approved_at, journal_entry_id, posted_at, posted_by, ' +
      'voided_at, voided_by, void_reason, version, updated_by, updated_at)',
    'table bills',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, bill_id, revision, position, description, account_id, quantity, unit_price, ' +
      'tax_rate, net_amount, tax_amount, total_amount, purchase_order_line_id, goods_receipt_line_id)',
    'table bill_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, vendor_id, payment_date, money_account_id, method, currency, amount, ' +
      'reference, notes, cheque_number, cheque_bank, cheque_date, created_by), ' +
      'update (status, journal_entry_id, posted_at, posted_by, voided_at, voided_by, void_reason, version, updated_at)',
    'table vendor_payments',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, vendor_payment_id, bill_id, amount, withholding_amount)',
    'table vendor_payment_allocations',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, expense_date, money_account_id, payee, reference, notes, receipt_file_id, ' +
      'currency, subtotal, tax_total, grand_total, created_by, updated_by), ' +
      'update (expense_date, money_account_id, payee, reference, notes, receipt_file_id, subtotal, tax_total, ' +
      'grand_total, lines_revision, status, submitted_by, submitted_at, approved_by, approved_at, ' +
      'journal_entry_id, posted_at, posted_by, voided_at, voided_by, void_reason, version, updated_by, updated_at)',
    'table expenses',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, expense_id, revision, position, account_id, description, amount, tax_rate, ' +
      'tax_amount, total_amount)',
    'table expense_lines',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    do $$
    begin
      if exists (select 1 from journal_entries where source in ('bill', 'vendor_payment', 'expense')) then
        raise exception 'bills, vendor payments or expenses were posted; this migration cannot be rolled back';
      end if;
    end
    $$;
    drop table if exists expense_lines;
    drop table if exists expenses;
    drop table if exists vendor_payment_allocations;
    drop table if exists vendor_payments;
    drop table if exists bill_lines;
    drop table if exists bills;
    drop function if exists bills_guard_update();
    drop function if exists expenses_guard_update();
    drop function if exists vendor_payments_guard_update();
    drop function if exists bill_lines_guard();
    drop function if exists expense_lines_guard();
    drop function if exists vp_allocations_guard();
    ${journalGuard(GUARD_BEFORE)}
  `);
}
