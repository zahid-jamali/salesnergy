// Goal 8: Subscriptions and bank transfer billing
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // 1. Platform bank accounts table (Salesnergy official accounts for deposits)
  await knex.raw(`
    create table platform_bank_accounts (
      id              uuid primary key default gen_random_uuid(),
      bank_name       text not null,
      account_title   text not null,
      account_number  text not null,
      iban            text not null unique check (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
      branch_code     text,
      status          text not null default 'active' check (status in ('active', 'inactive')),
      created_at      timestamptz not null default now(),
      updated_at      timestamptz not null default now()
    );
  `);
  await grantToApp(knex, 'select', 'table platform_bank_accounts');

  // Seed default platform bank accounts
  await knex.raw(`
    insert into platform_bank_accounts (bank_name, account_title, account_number, iban, branch_code, status)
    values
      (
        'Meezan Bank Limited',
        'Salesnergy Technologies (Pvt) Ltd',
        '01020304050607',
        'PK36MEZN0001020304050607',
        '0102',
        'active'
      ),
      (
        'Habib Bank Limited (HBL)',
        'Salesnergy Technologies (Pvt) Ltd',
        '12345678901234',
        'PK64HABB0012345678901234',
        '0541',
        'active'
      )
    on conflict (iban) do nothing;
  `);

  // 2. Billing invoices (Tenant-scoped with RLS)
  await knex.raw(`
    create table billing_invoices (
      id                  uuid primary key default gen_random_uuid(),
      tenant_id           uuid not null references tenants (id) on delete restrict,
      invoice_number      text not null unique check (invoice_number ~ '^INV-[0-9]{6}-[0-9]{4}$'),
      payment_reference   text not null unique check (payment_reference ~ '^SN-[A-Z0-9]{6}$'),
      package_id          uuid not null references packages (id) on delete restrict,
      billing_cycle       text not null check (billing_cycle in ('monthly', 'yearly')),
      amount              numeric(12,2) not null check (amount >= 0),
      currency            char(3) not null default 'PKR',
      status              text not null default 'pending' check (status in ('pending', 'submitted', 'paid', 'cancelled', 'overdue')),
      period_starts_at    timestamptz not null,
      period_ends_at      timestamptz not null,
      due_date            timestamptz not null,
      paid_at             timestamptz,
      created_at          timestamptz not null default now(),
      updated_at          timestamptz not null default now()
    );
    create index billing_invoices_tenant_idx on billing_invoices (tenant_id);
    create index billing_invoices_ref_idx on billing_invoices (payment_reference);
    create index billing_invoices_status_idx on billing_invoices (status);
  `);
  await enableTenantRls(knex, 'billing_invoices');
  await grantToApp(
    knex,
    'select, insert, update (status, paid_at, updated_at)',
    'table billing_invoices',
  );

  // 3. Payment submissions (Tenant-scoped with RLS)
  await knex.raw(`
    create table payment_submissions (
      id                     uuid primary key default gen_random_uuid(),
      tenant_id              uuid not null references tenants (id) on delete restrict,
      invoice_id             uuid not null references billing_invoices (id) on delete restrict,
      status                 text not null default 'submitted' check (status in ('submitted', 'under_review', 'approved', 'rejected', 'need_more_info')),
      amount                 numeric(12,2) not null check (amount > 0),
      currency               char(3) not null default 'PKR',
      bank_name              text not null,
      transaction_reference  text not null,
      payment_date           date not null,
      payer_name             text not null,
      proof_file_path        text,
      notes                  text,
      rejection_reason       text,
      reviewer_user_id       uuid references users (id),
      reviewed_at            timestamptz,
      created_at             timestamptz not null default now(),
      updated_at             timestamptz not null default now()
    );
    create index payment_submissions_tenant_idx on payment_submissions (tenant_id);
    create index payment_submissions_invoice_idx on payment_submissions (invoice_id);
    create index payment_submissions_tx_ref_idx on payment_submissions (transaction_reference);
    create index payment_submissions_status_idx on payment_submissions (status);
  `);
  await enableTenantRls(knex, 'payment_submissions');
  // Tenant can insert submission and select their own submissions, but CANNOT update reviewer or approve themselves
  await grantToApp(
    knex,
    'select, insert, update (notes, proof_file_path, updated_at)',
    'table payment_submissions',
  );

  // 4. SECURITY DEFINER functions for atomic payment approval and rejection
  await knex.raw(`
    create or replace function platform_approve_payment_submission(
      p_submission_id uuid,
      p_reviewer_id uuid
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_sub record;
      v_inv record;
      v_cycle text;
    begin
      select * into v_sub from public.payment_submissions where id = p_submission_id;
      if v_sub.id is null then
        raise exception 'payment submission not found';
      end if;
      if v_sub.status = 'approved' then
        return true; -- idempotent
      end if;

      select * into v_inv from public.billing_invoices where id = v_sub.invoice_id;
      if v_inv.id is null then
        raise exception 'invoice not found';
      end if;

      -- 1. Update submission
      update public.payment_submissions
      set status = 'approved',
          reviewer_user_id = p_reviewer_id,
          reviewed_at = now(),
          updated_at = now()
      where id = p_submission_id;

      -- 2. Update invoice
      update public.billing_invoices
      set status = 'paid',
          paid_at = now(),
          updated_at = now()
      where id = v_inv.id;

      -- 3. Extend/update tenant subscription
      v_cycle := v_inv.billing_cycle;
      update public.tenant_subscriptions
      set package_id = v_inv.package_id,
          status = 'active',
          billing_cycle = v_cycle,
          current_period_starts_at = v_inv.period_starts_at,
          current_period_ends_at = v_inv.period_ends_at,
          updated_at = now()
      where tenant_id = v_inv.tenant_id;

      return true;
    end;
    $$;
  `);
  await grantToApp(knex, 'execute', 'function platform_approve_payment_submission(uuid, uuid)');

  await knex.raw(`
    create or replace function platform_reject_payment_submission(
      p_submission_id uuid,
      p_reviewer_id uuid,
      p_reason text
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_sub record;
    begin
      select * into v_sub from public.payment_submissions where id = p_submission_id;
      if v_sub.id is null then
        raise exception 'payment submission not found';
      end if;

      -- 1. Update submission
      update public.payment_submissions
      set status = 'rejected',
          rejection_reason = p_reason,
          reviewer_user_id = p_reviewer_id,
          reviewed_at = now(),
          updated_at = now()
      where id = p_submission_id;

      -- 2. Revert invoice to pending
      update public.billing_invoices
      set status = 'pending',
          updated_at = now()
      where id = v_sub.invoice_id;

      return true;
    end;
    $$;
  `);
  await grantToApp(
    knex,
    'execute',
    'function platform_reject_payment_submission(uuid, uuid, text)',
  );
  await knex.raw(`
    create or replace function platform_check_tx_ref(p_ref text)
    returns boolean
    language sql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select exists(
        select 1 from public.payment_submissions
        where lower(btrim(transaction_reference)) = lower(btrim(p_ref))
      );
    $$;
  `);
  await grantToApp(knex, 'execute', 'function platform_check_tx_ref(text)');

  await knex.raw(`
    create or replace function platform_list_verification_queue()
    returns table (
      id uuid,
      tenant_id uuid,
      invoice_id uuid,
      status text,
      amount numeric(12,2),
      currency char(3),
      bank_name text,
      transaction_reference text,
      payment_date date,
      payer_name text,
      proof_file_path text,
      notes text,
      created_at timestamptz,
      company_code text,
      company_name text,
      invoice_number text,
      payment_reference text,
      package_name text,
      package_code text
    )
    language sql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select
        ps.id,
        ps.tenant_id,
        ps.invoice_id,
        ps.status,
        ps.amount,
        ps.currency,
        ps.bank_name,
        ps.transaction_reference,
        ps.payment_date,
        ps.payer_name,
        ps.proof_file_path,
        ps.notes,
        ps.created_at,
        t.code::text as company_code,
        t.name as company_name,
        bi.invoice_number,
        bi.payment_reference,
        p.name as package_name,
        p.code as package_code
      from public.payment_submissions ps
      join public.billing_invoices bi on ps.invoice_id = bi.id
      join public.tenants t on ps.tenant_id = t.id
      join public.packages p on bi.package_id = p.id
      where ps.status in ('submitted', 'under_review')
      order by ps.created_at asc;
    $$;
  `);
  await grantToApp(knex, 'execute', 'function platform_list_verification_queue()');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop function if exists platform_list_verification_queue();');
  await knex.raw('drop function if exists platform_check_tx_ref(text);');
  await knex.raw('drop function if exists platform_reject_payment_submission(uuid, uuid, text);');
  await knex.raw('drop function if exists platform_approve_payment_submission(uuid, uuid);');
  await knex.raw('drop table if exists payment_submissions cascade;');
  await knex.raw('drop table if exists billing_invoices cascade;');
  await knex.raw('drop table if exists platform_bank_accounts cascade;');
}
