// Security fix for goals 7 and 8 (review on 2026-11-18).
// 1. The company app role could run the platform payment functions (approve/reject/list any company's
//    payments). Platform work gets its own login and database access in goal 9; until then nobody
//    reaches these functions through the API.
// 2. The app role could write its own subscription (package, status, period end). Subscriptions are
//    changed only by SECURITY DEFINER functions (onboarding activation, payment approval).
// 3. The app role could mark its own invoice as paid. It may now only move an invoice from pending to
//    submitted (when the owner sends a payment proof).
import { grantToApp, revokeFromApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await revokeFromApp(knex, 'execute', 'function platform_approve_payment_submission(uuid, uuid)');
  await revokeFromApp(
    knex,
    'execute',
    'function platform_reject_payment_submission(uuid, uuid, text)',
  );
  await revokeFromApp(knex, 'execute', 'function platform_list_verification_queue()');

  await revokeFromApp(knex, 'insert, update', 'table tenant_subscriptions');

  await revokeFromApp(knex, 'update', 'table billing_invoices');
  await grantToApp(knex, 'update (status, updated_at)', 'table billing_invoices');
  await knex.raw(`
    create function billing_invoices_guard_status()
    returns trigger
    language plpgsql
    as $$
    begin
      if new.status is distinct from old.status
         and current_user = current_setting('salesnergy.app_role', true)
         and not (old.status = 'pending' and new.status = 'submitted') then
        raise exception 'invoice status can only be changed by Salesnergy billing staff'
          using errcode = '42501';
      end if;
      return new;
    end
    $$;
    create trigger billing_invoices_guard_status before update on billing_invoices
      for each row execute function billing_invoices_guard_status();
  `);
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop trigger if exists billing_invoices_guard_status on billing_invoices;
    drop function if exists billing_invoices_guard_status();
  `);
  await grantToApp(knex, 'update (status, paid_at, updated_at)', 'table billing_invoices');
  await grantToApp(
    knex,
    'insert, update (package_id, status, billing_cycle, current_period_starts_at, current_period_ends_at, trial_ends_at, grace_ends_at, updated_at)',
    'table tenant_subscriptions',
  );
  await grantToApp(knex, 'execute', 'function platform_list_verification_queue()');
  await grantToApp(
    knex,
    'execute',
    'function platform_reject_payment_submission(uuid, uuid, text)',
  );
  await grantToApp(knex, 'execute', 'function platform_approve_payment_submission(uuid, uuid)');
}
