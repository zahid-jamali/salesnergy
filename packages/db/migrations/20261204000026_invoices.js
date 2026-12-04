// Goal 19 (invoicing): customer invoices from sales orders or delivery notes, credit notes against posted
// invoices, and the tax per rate of every posted document (for the goal 21 tax report).
// See docs/planning/goal-19-plan.md items 6-8 and docs/rules/money-accounting.md.
// - Money numeric(18,2), quantities numeric(18,3), exchange rates numeric(18,6).
// - Posted documents carry their journal entry and are never changed again, except the invoice status
//   moving on with payments (goal 20). Nothing is ever deleted (no delete grants).
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const TABLES = [
  'invoices',
  'invoice_lines',
  'credit_notes',
  'credit_note_lines',
  'document_tax_lines',
];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table invoices (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      sales_order_id    uuid not null,
      delivery_note_id  uuid,
      customer_id       uuid not null,
      status            text not null default 'draft'
                        check (status in ('draft', 'posted', 'partially_paid', 'paid', 'cancelled')),
      invoice_date      date not null,
      due_date          date,
      notes             text check (notes is null or length(notes) <= 4000),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal          numeric(18,2) not null check (subtotal >= 0),
      discount_total    numeric(18,2) not null check (discount_total >= 0),
      net_total         numeric(18,2) not null check (net_total >= 0),
      tax_total         numeric(18,2) not null check (tax_total >= 0),
      grand_total       numeric(18,2) not null check (grand_total >= 0),
      base_currency     char(3) not null check (base_currency ~ '^[A-Z]{3}$'),
      base_rate         numeric(18,6) check (base_rate is null or base_rate > 0),
      base_net_total    numeric(18,2),
      base_tax_total    numeric(18,2),
      base_grand_total  numeric(18,2),
      journal_entry_id  uuid,
      posted_at         timestamptz,
      posted_by         uuid,
      cancelled_at      timestamptz,
      cancel_reason     text check (cancel_reason is null or length(cancel_reason) <= 1000),
      version           integer not null default 1,
      created_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint invoices_tenant_id_id_key unique (tenant_id, id),
      constraint invoices_tenant_number_key unique (tenant_id, number),
      constraint invoices_so_fkey foreign key (tenant_id, sales_order_id) references sales_orders (tenant_id, id),
      constraint invoices_dn_fkey foreign key (tenant_id, delivery_note_id) references delivery_notes (tenant_id, id),
      constraint invoices_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint invoices_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint invoices_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint invoices_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint invoices_totals_check check (
        net_total = subtotal - discount_total and grand_total = net_total + tax_total
      ),
      constraint invoices_due_date_check check (due_date is null or due_date >= invoice_date),
      constraint invoices_posted_check check (
        status in ('draft', 'cancelled') or (
          journal_entry_id is not null and posted_at is not null and base_rate is not null
          and base_net_total is not null and base_tax_total is not null and base_grand_total is not null
        )
      ),
      constraint invoices_cancelled_check check (
        (status = 'cancelled') = (cancelled_at is not null) and (status <> 'cancelled' or journal_entry_id is null)
      )
    );
    -- A delivery note is invoiced once (a cancelled draft frees it again).
    create unique index invoices_dn_once on invoices (tenant_id, delivery_note_id)
      where delivery_note_id is not null and status <> 'cancelled';
    create unique index invoices_tenant_journal_key on invoices (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index invoices_so_idx on invoices (tenant_id, sales_order_id);
    create index invoices_customer_idx on invoices (tenant_id, customer_id, invoice_date desc);
    create index invoices_tenant_date_idx on invoices (tenant_id, invoice_date desc, number desc);

    create table invoice_lines (
      id                   uuid primary key default gen_random_uuid(),
      tenant_id            uuid not null references tenants (id) on delete restrict,
      invoice_id           uuid not null,
      position             integer not null check (position between 1 and 5000),
      sales_order_line_id  uuid not null,
      product_id           uuid,
      description          text not null check (length(description) between 1 and 2000),
      quantity             numeric(18,3) not null check (quantity > 0),
      credited_quantity    numeric(18,3) not null default 0
                           check (credited_quantity >= 0 and credited_quantity <= quantity),
      unit                 text not null check (length(unit) between 1 and 20),
      unit_price           numeric(18,2) not null check (unit_price >= 0),
      currency             char(3) not null check (currency ~ '^[A-Z]{3}$'),
      discount_percent     numeric(5,2) not null default 0,
      tax_rate             numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      gross_amount         numeric(18,2) not null check (gross_amount >= 0),
      discount_amount      numeric(18,2) not null check (discount_amount >= 0),
      net_amount           numeric(18,2) not null check (net_amount >= 0),
      tax_amount           numeric(18,2) not null check (tax_amount >= 0),
      total_amount         numeric(18,2) not null check (total_amount >= 0),
      constraint invoice_lines_tenant_id_id_key unique (tenant_id, id),
      constraint invoice_lines_position_key unique (tenant_id, invoice_id, position),
      constraint invoice_lines_invoice_fkey foreign key (tenant_id, invoice_id) references invoices (tenant_id, id),
      constraint invoice_lines_so_line_fkey foreign key (tenant_id, sales_order_line_id) references sales_order_lines (tenant_id, id),
      constraint invoice_lines_product_fkey foreign key (tenant_id, product_id) references products (tenant_id, id),
      constraint invoice_lines_amounts_check check (
        net_amount = gross_amount - discount_amount and total_amount = net_amount + tax_amount
      )
    );
    create index invoice_lines_invoice_idx on invoice_lines (tenant_id, invoice_id, position);
    create index invoice_lines_so_line_idx on invoice_lines (tenant_id, sales_order_line_id);

    create table credit_notes (
      id                uuid primary key default gen_random_uuid(),
      tenant_id         uuid not null references tenants (id) on delete restrict,
      number            text not null check (length(number) between 1 and 40),
      invoice_id        uuid not null,
      customer_id       uuid not null,
      status            text not null default 'draft' check (status in ('draft', 'posted')),
      credit_date       date not null,
      reason            text not null check (length(btrim(reason)) between 3 and 1000),
      currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
      subtotal          numeric(18,2) not null check (subtotal >= 0),
      discount_total    numeric(18,2) not null check (discount_total >= 0),
      net_total         numeric(18,2) not null check (net_total >= 0),
      tax_total         numeric(18,2) not null check (tax_total >= 0),
      grand_total       numeric(18,2) not null check (grand_total >= 0),
      base_currency     char(3) not null check (base_currency ~ '^[A-Z]{3}$'),
      base_rate         numeric(18,6) check (base_rate is null or base_rate > 0),
      base_net_total    numeric(18,2),
      base_tax_total    numeric(18,2),
      base_grand_total  numeric(18,2),
      journal_entry_id  uuid,
      posted_at         timestamptz,
      posted_by         uuid,
      version           integer not null default 1,
      created_by        uuid,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now(),
      constraint credit_notes_tenant_id_id_key unique (tenant_id, id),
      constraint credit_notes_tenant_number_key unique (tenant_id, number),
      constraint credit_notes_invoice_fkey foreign key (tenant_id, invoice_id) references invoices (tenant_id, id),
      constraint credit_notes_customer_fkey foreign key (tenant_id, customer_id) references customers (tenant_id, id),
      constraint credit_notes_journal_fkey foreign key (tenant_id, journal_entry_id) references journal_entries (tenant_id, id),
      constraint credit_notes_posted_by_fkey foreign key (tenant_id, posted_by) references users (tenant_id, id),
      constraint credit_notes_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id),
      constraint credit_notes_totals_check check (
        net_total = subtotal - discount_total and grand_total = net_total + tax_total
      ),
      constraint credit_notes_posted_check check (
        status = 'draft' or (
          journal_entry_id is not null and posted_at is not null and base_rate is not null
          and base_net_total is not null and base_tax_total is not null and base_grand_total is not null
        )
      )
    );
    create unique index credit_notes_tenant_journal_key on credit_notes (tenant_id, journal_entry_id)
      where journal_entry_id is not null;
    create index credit_notes_invoice_idx on credit_notes (tenant_id, invoice_id);
    create index credit_notes_tenant_date_idx on credit_notes (tenant_id, credit_date desc, number desc);

    create table credit_note_lines (
      id               uuid primary key default gen_random_uuid(),
      tenant_id        uuid not null references tenants (id) on delete restrict,
      credit_note_id   uuid not null,
      position         integer not null check (position between 1 and 5000),
      invoice_line_id  uuid not null,
      description      text not null check (length(description) between 1 and 2000),
      quantity         numeric(18,3) not null check (quantity > 0),
      unit             text not null check (length(unit) between 1 and 20),
      unit_price       numeric(18,2) not null check (unit_price >= 0),
      discount_percent numeric(5,2) not null default 0,
      tax_rate         numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
      gross_amount     numeric(18,2) not null check (gross_amount >= 0),
      discount_amount  numeric(18,2) not null check (discount_amount >= 0),
      net_amount       numeric(18,2) not null check (net_amount >= 0),
      tax_amount       numeric(18,2) not null check (tax_amount >= 0),
      total_amount     numeric(18,2) not null check (total_amount >= 0),
      constraint cn_lines_tenant_id_id_key unique (tenant_id, id),
      constraint cn_lines_position_key unique (tenant_id, credit_note_id, position),
      constraint cn_lines_invoice_line_once unique (tenant_id, credit_note_id, invoice_line_id),
      constraint cn_lines_cn_fkey foreign key (tenant_id, credit_note_id) references credit_notes (tenant_id, id),
      constraint cn_lines_invoice_line_fkey foreign key (tenant_id, invoice_line_id) references invoice_lines (tenant_id, id),
      constraint cn_lines_amounts_check check (
        net_amount = gross_amount - discount_amount and total_amount = net_amount + tax_amount
      )
    );
    create index cn_lines_invoice_line_idx on credit_note_lines (tenant_id, invoice_line_id);

    -- Tax per rate of each posted document. kind tells the sign: an invoice adds tax, a credit note
    -- takes it back. Amounts are stored positive in the document and in the base currency.
    create table document_tax_lines (
      id                   uuid primary key default gen_random_uuid(),
      tenant_id            uuid not null references tenants (id) on delete restrict,
      kind                 text not null check (kind in ('invoice', 'credit_note')),
      invoice_id           uuid,
      credit_note_id       uuid,
      document_date        date not null,
      tax_rate             numeric(5,2) not null check (tax_rate between 0 and 100),
      currency             char(3) not null check (currency ~ '^[A-Z]{3}$'),
      taxable_amount       numeric(18,2) not null check (taxable_amount >= 0),
      tax_amount           numeric(18,2) not null check (tax_amount >= 0),
      base_taxable_amount  numeric(18,2) not null check (base_taxable_amount >= 0),
      base_tax_amount      numeric(18,2) not null check (base_tax_amount >= 0),
      created_at           timestamptz not null default now(),
      constraint dtl_tenant_id_id_key unique (tenant_id, id),
      constraint dtl_invoice_fkey foreign key (tenant_id, invoice_id) references invoices (tenant_id, id),
      constraint dtl_cn_fkey foreign key (tenant_id, credit_note_id) references credit_notes (tenant_id, id),
      constraint dtl_kind_check check (
        (kind = 'invoice' and invoice_id is not null and credit_note_id is null)
        or (kind = 'credit_note' and credit_note_id is not null and invoice_id is null)
      )
    );
    create unique index dtl_invoice_rate_key on document_tax_lines (tenant_id, invoice_id, tax_rate)
      where invoice_id is not null;
    create unique index dtl_cn_rate_key on document_tax_lines (tenant_id, credit_note_id, tax_rate)
      where credit_note_id is not null;
    create index dtl_tenant_date_idx on document_tax_lines (tenant_id, document_date);

    -- Once posted, an invoice changes only its status (posted -> partially_paid -> paid, goal 20) with
    -- the version. Cancelled invoices never change.
    create function invoices_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status = 'cancelled'
         or (old.status <> 'draft' and (
           new.status not in ('posted', 'partially_paid', 'paid')
           or (to_jsonb(new) - 'status' - 'version' - 'updated_at')
              <> (to_jsonb(old) - 'status' - 'version' - 'updated_at'))) then
        raise exception 'posted or cancelled invoices cannot be changed'
          using errcode = 'check_violation', constraint = 'invoices_immutable';
      end if;
      return new;
    end
    $$;
    create trigger invoices_guard_update before update on invoices
      for each row execute function invoices_guard_update();

    create function credit_notes_guard_update() returns trigger
    language plpgsql as $$
    begin
      if old.status <> 'draft' then
        raise exception 'posted credit notes cannot be changed'
          using errcode = 'check_violation', constraint = 'credit_notes_immutable';
      end if;
      return new;
    end
    $$;
    create trigger credit_notes_guard_update before update on credit_notes
      for each row execute function credit_notes_guard_update();

    -- Lines are added only to drafts. A credit note's line amounts are worked out again when it posts
    -- (still a draft then); invoice lines only ever gain credited quantity.
    create function document_lines_guard() returns trigger
    language plpgsql as $$
    declare
      v_status text;
    begin
      if tg_table_name = 'invoice_lines' then
        if tg_op = 'UPDATE' then
          if new.credited_quantity < old.credited_quantity
             or (to_jsonb(new) - 'credited_quantity') <> (to_jsonb(old) - 'credited_quantity') then
            raise exception 'invoice lines only gain credited quantity'
              using errcode = 'check_violation', constraint = 'invoice_lines_immutable';
          end if;
          return new;
        end if;
        select status into v_status from invoices
        where tenant_id = new.tenant_id and id = new.invoice_id;
      else
        select status into v_status from credit_notes
        where tenant_id = new.tenant_id and id = new.credit_note_id;
        if tg_op = 'UPDATE' and (to_jsonb(new) - 'gross_amount' - 'discount_amount' - 'net_amount'
            - 'tax_amount' - 'total_amount') <> (to_jsonb(old) - 'gross_amount' - 'discount_amount'
            - 'net_amount' - 'tax_amount' - 'total_amount') then
          v_status := 'changed';
        end if;
      end if;
      if v_status is distinct from 'draft' then
        raise exception 'lines can only be added to or changed on a draft'
          using errcode = 'check_violation', constraint = 'document_lines_draft_only';
      end if;
      return new;
    end
    $$;
    create trigger invoice_lines_guard before insert or update on invoice_lines
      for each row execute function document_lines_guard();
    create trigger credit_note_lines_guard before insert or update on credit_note_lines
      for each row execute function document_lines_guard();
  `);

  for (const table of TABLES) await enableTenantRls(knex, table);

  await grantToApp(
    knex,
    'select, insert (tenant_id, number, sales_order_id, delivery_note_id, customer_id, invoice_date, due_date, notes, currency, ' +
      'subtotal, discount_total, net_total, tax_total, grand_total, base_currency, created_by), ' +
      'update (status, invoice_date, due_date, notes, base_rate, base_net_total, base_tax_total, base_grand_total, ' +
      'journal_entry_id, posted_at, posted_by, cancelled_at, cancel_reason, version, updated_at)',
    'table invoices',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, invoice_id, position, sales_order_line_id, product_id, description, quantity, unit, ' +
      'unit_price, currency, discount_percent, tax_rate, gross_amount, discount_amount, net_amount, tax_amount, total_amount), ' +
      'update (credited_quantity)',
    'table invoice_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, number, invoice_id, customer_id, credit_date, reason, currency, subtotal, discount_total, ' +
      'net_total, tax_total, grand_total, base_currency, created_by), ' +
      'update (status, subtotal, discount_total, net_total, tax_total, grand_total, base_rate, base_net_total, base_tax_total, ' +
      'base_grand_total, journal_entry_id, posted_at, posted_by, version, updated_at)',
    'table credit_notes',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, credit_note_id, position, invoice_line_id, description, quantity, unit, unit_price, ' +
      'discount_percent, tax_rate, gross_amount, discount_amount, net_amount, tax_amount, total_amount), ' +
      'update (gross_amount, discount_amount, net_amount, tax_amount, total_amount)',
    'table credit_note_lines',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, kind, invoice_id, credit_note_id, document_date, tax_rate, currency, taxable_amount, ' +
      'tax_amount, base_taxable_amount, base_tax_amount)',
    'table document_tax_lines',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop table if exists document_tax_lines;
    drop table if exists credit_note_lines;
    drop table if exists credit_notes;
    drop table if exists invoice_lines;
    drop table if exists invoices;
    drop function if exists invoices_guard_update();
    drop function if exists credit_notes_guard_update();
    drop function if exists document_lines_guard();
  `);
}
