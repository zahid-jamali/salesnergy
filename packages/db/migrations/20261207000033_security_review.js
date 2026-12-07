import { enableTenantRls, grantToApp, revokeFromApp } from '../src/migration-helpers.js';

export async function up(knex) {
  await knex.raw(`
    alter table billing_invoices add constraint billing_invoice_tenant_key unique (tenant_id, id);
    alter table payment_submissions
      add constraint payment_invoice_tenant_fkey foreign key (tenant_id, invoice_id)
        references billing_invoices(tenant_id, id),
      add constraint payment_legacy_reviewer_tenant_fkey foreign key (tenant_id, reviewer_user_id)
        references users(tenant_id, id);
    alter table tenant_files add constraint file_uploader_tenant_fkey foreign key (tenant_id, user_id)
      references users(tenant_id, id);
    alter table tenant_support_grants add constraint support_grantor_tenant_fkey foreign key (tenant_id, granted_by)
      references users(tenant_id, id);
    alter table deals add constraint deal_contact_tenant_fkey foreign key (tenant_id, contact_id)
      references customer_contacts(tenant_id, id);
    alter table deal_activities add constraint deal_activity_file_tenant_fkey foreign key (tenant_id, file_id)
      references tenant_files(tenant_id, id);

    create table journal_request_keys (
      tenant_id uuid not null references tenants(id),
      created_by uuid not null,
      request_key text not null check (length(request_key) between 1 and 128),
      request_hash text not null check (length(request_hash) = 64),
      journal_id uuid not null,
      created_at timestamptz not null default now(),
      primary key (tenant_id, created_by, request_key),
      foreign key (tenant_id, created_by) references users(tenant_id,id),
      foreign key (tenant_id, journal_id) references journal_entries(tenant_id,id)
    );

    create index payment_reference_open_normalized_idx
      on payment_submissions (lower(btrim(transaction_reference)))
      where status in ('submitted', 'under_review', 'approved');
    create function payment_submissions_guard_reference()
    returns trigger
    language plpgsql security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare normalized text := lower(btrim(new.transaction_reference));
    begin
      if new.status not in ('submitted','under_review','approved') then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(normalized, 20261207));
      -- A fresh snapshot after taking the lock includes any earlier submission that committed.
      if exists (
        select 1 from public.payment_submissions
        where lower(btrim(transaction_reference)) = normalized
          and status in ('submitted','under_review','approved')
      ) then
        raise exception 'duplicate transaction reference'
          using errcode = '23505', constraint = 'payment_submissions_open_reference';
      end if;
      return new;
    end
    $$;
    revoke all on function payment_submissions_guard_reference() from public;
    create trigger payment_submissions_guard_reference before insert on payment_submissions
      for each row execute function payment_submissions_guard_reference();
  `);
  await enableTenantRls(knex, 'journal_request_keys');
  await knex.raw(`
    create policy journal_request_actor on journal_request_keys as restrictive
      using (created_by = nullif(current_setting('app.user_id',true),'')::uuid)
      with check (created_by = nullif(current_setting('app.user_id',true),'')::uuid);
  `);
  await grantToApp(knex, 'select, insert', 'table journal_request_keys');
  await revokeFromApp(knex, 'execute', 'function platform_check_tx_ref(text)');
  await revokeFromApp(knex, 'insert', 'table billing_invoices');
  await grantToApp(
    knex,
    'insert (tenant_id, invoice_number, payment_reference, package_id, billing_cycle, amount, currency, period_starts_at, period_ends_at, due_date)',
    'table billing_invoices',
  );
  await revokeFromApp(
    knex,
    'insert, update (notes, proof_file_path, updated_at)',
    'table payment_submissions',
  );
  await grantToApp(
    knex,
    'insert (tenant_id, invoice_id, amount, currency, bank_name, transaction_reference, payment_date, payer_name, notes)',
    'table payment_submissions',
  );
}

export async function down(knex) {
  await knex.raw(`
    drop trigger payment_submissions_guard_reference on payment_submissions;
    drop function payment_submissions_guard_reference();
    drop index payment_reference_open_normalized_idx;
    drop table journal_request_keys;
    alter table deal_activities drop constraint deal_activity_file_tenant_fkey;
    alter table deals drop constraint deal_contact_tenant_fkey;
    alter table tenant_support_grants drop constraint support_grantor_tenant_fkey;
    alter table tenant_files drop constraint file_uploader_tenant_fkey;
    alter table payment_submissions drop constraint payment_invoice_tenant_fkey, drop constraint payment_legacy_reviewer_tenant_fkey;
    alter table billing_invoices drop constraint billing_invoice_tenant_key;
  `);
  await grantToApp(knex, 'execute', 'function platform_check_tx_ref(text)');
  await grantToApp(knex, 'insert', 'table billing_invoices');
  await grantToApp(
    knex,
    'insert, update (notes, proof_file_path, updated_at)',
    'table payment_submissions',
  );
}
