// Goal 9: payment review by Salesnergy billing staff, through the separate platform database role.
// Replaces the goal 8 functions, which approved any submission in any state and recorded the reviewer
// against company users. The company app role cannot run any of these (tested).
import { grantToPlatform } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table payment_submissions
      add column reviewed_by_platform_id uuid references platform_users (id);

    drop function if exists platform_list_verification_queue();
    drop function if exists platform_approve_payment_submission(uuid, uuid);
    drop function if exists platform_reject_payment_submission(uuid, uuid, text);

    -- One waiting proof per invoice at a time.
    create unique index payment_submissions_one_open_per_invoice
      on payment_submissions (invoice_id) where status in ('submitted', 'under_review');

    -- A reference that was rejected or needs more info may be sent again (the real bank reference);
    -- only references of waiting or approved proofs count as duplicates. The queue still warns about
    -- every earlier use.
    create or replace function platform_check_tx_ref(p_ref text)
    returns boolean
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select exists (
        select 1 from public.payment_submissions
        where lower(btrim(transaction_reference)) = lower(btrim(p_ref))
          and status in ('submitted', 'under_review', 'approved')
      )
    $$;

    -- Submissions waiting for review, with warnings the reviewer must see.
    create function platform_list_verification_queue()
    returns table (
      id uuid, tenant_id uuid, invoice_id uuid, status text, amount numeric, invoice_amount numeric,
      currency text, bank_name text, transaction_reference text, payment_date date, payer_name text,
      notes text, created_at timestamptz, company_code text, company_name text, invoice_number text,
      payment_reference text, package_name text, package_code text,
      amount_mismatch boolean, duplicate_reference boolean
    )
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select ps.id, ps.tenant_id, ps.invoice_id, ps.status, ps.amount, bi.amount, ps.currency::text,
             ps.bank_name, ps.transaction_reference, ps.payment_date, ps.payer_name, ps.notes,
             ps.created_at, t.code::text, t.name, bi.invoice_number, bi.payment_reference, p.name, p.code,
             ps.amount <> bi.amount,
             exists (
               select 1 from public.payment_submissions o
               where o.id <> ps.id
                 and lower(btrim(o.transaction_reference)) = lower(btrim(ps.transaction_reference))
             )
      from public.payment_submissions ps
      join public.billing_invoices bi on bi.id = ps.invoice_id
      join public.tenants t on t.id = ps.tenant_id
      join public.packages p on p.id = bi.package_id
      where ps.status in ('submitted', 'under_review')
      order by ps.created_at
    $$;
    revoke all on function platform_list_verification_queue() from public;

    -- One review decision. The database itself checks the reviewer (active platform user with 2FA who
    -- may verify payments) and every state, so a bug in the API cannot approve twice, approve a
    -- rejected proof, approve a cancelled invoice, or undo a paid invoice. Returns the new status.
    create function platform_review_payment(
      p_submission_id uuid, p_reviewer_id uuid, p_decision text, p_reason text
    )
    returns text
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_sub public.payment_submissions;
      v_inv public.billing_invoices;
      v_cur public.tenant_subscriptions;
      v_new text;
      v_start timestamptz;
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_reviewer_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and (u.role = 'super_user' or 'billing' = any (u.presets))
      ) then
        raise exception 'reviewer may not verify payments' using errcode = '42501';
      end if;
      if p_decision not in ('approve', 'reject', 'need_more_info') then
        raise exception 'unknown decision' using errcode = '22023';
      end if;
      if p_decision <> 'approve' and length(btrim(coalesce(p_reason, ''))) < 5 then
        raise exception 'a reason is required' using errcode = '22023';
      end if;

      select * into v_sub from public.payment_submissions where id = p_submission_id for update;
      if v_sub.id is null then
        raise exception 'payment submission not found' using errcode = 'P0002';
      end if;
      -- Lock the company's subscription first, then the invoice, so concurrent reviews queue up.
      select * into v_cur from public.tenant_subscriptions where tenant_id = v_sub.tenant_id for update;
      select * into v_inv from public.billing_invoices where id = v_sub.invoice_id for update;
      if v_sub.status not in ('submitted', 'under_review') then
        raise exception 'payment submission was already reviewed' using errcode = '55000';
      end if;

      v_new := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'need_more_info' end;

      if p_decision = 'approve' then
        if v_inv.status not in ('pending', 'submitted', 'overdue') then
          raise exception 'invoice is % and cannot be paid', v_inv.status using errcode = '55000';
        end if;
        if exists (
          select 1 from public.billing_invoices n
          where n.tenant_id = v_inv.tenant_id and n.status = 'paid' and n.created_at > v_inv.created_at
        ) then
          raise exception 'a newer invoice of this company is already paid' using errcode = '55000';
        end if;
        update public.billing_invoices set status = 'paid', paid_at = now(), updated_at = now()
        where id = v_inv.id;
        -- The paid period starts now, or after the time already paid for, so no paid days are lost.
        v_start := greatest(
          now(),
          case when v_cur.status = 'active' and v_cur.package_id = v_inv.package_id
               then coalesce(v_cur.current_period_ends_at, now()) else now() end
        );
        insert into public.tenant_subscriptions (
          tenant_id, package_id, status, billing_cycle, starts_at, current_period_starts_at, current_period_ends_at
        )
        values (
          v_inv.tenant_id, v_inv.package_id, 'active', v_inv.billing_cycle, now(), v_start,
          v_start + case v_inv.billing_cycle when 'yearly' then interval '1 year' else interval '1 month' end
        )
        on conflict (tenant_id) do update
        set package_id = excluded.package_id,
            status = 'active',
            billing_cycle = excluded.billing_cycle,
            current_period_starts_at = excluded.current_period_starts_at,
            current_period_ends_at = excluded.current_period_ends_at,
            updated_at = now();
      end if;

      update public.payment_submissions
      set status = v_new,
          rejection_reason = case when p_decision = 'approve' then null else btrim(p_reason) end,
          reviewed_by_platform_id = p_reviewer_id,
          reviewed_at = now(),
          updated_at = now()
      where id = v_sub.id;

      -- A refused proof puts the invoice back to "pending" (the company can pay or resubmit), unless it
      -- is already paid or another proof for it is still waiting.
      if p_decision <> 'approve' and v_inv.status = 'submitted' and not exists (
        select 1 from public.payment_submissions o
        where o.invoice_id = v_inv.id and o.id <> v_sub.id and o.status in ('submitted', 'under_review')
      ) then
        update public.billing_invoices set status = 'pending', updated_at = now() where id = v_inv.id;
      end if;

      -- The company sees the decision in its own activity log.
      insert into public.audit_log (tenant_id, action, entity_type, entity_id, new_values)
      values (v_sub.tenant_id, 'billing.payment_' || v_new, 'payment_submission', v_sub.id,
              jsonb_build_object('status', v_new, 'reason', case when p_decision = 'approve' then null else btrim(p_reason) end));
      return v_new;
    end
    $$;
    revoke all on function platform_review_payment(uuid, uuid, text, text) from public;
  `);
  await grantToPlatform(knex, 'execute', 'function platform_list_verification_queue()');
  await grantToPlatform(
    knex,
    'execute',
    'function platform_review_payment(uuid, uuid, text, text)',
  );
  await grantToPlatform(knex, 'insert', 'table platform_audit_log');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists platform_review_payment(uuid, uuid, text, text);
    drop function if exists platform_list_verification_queue();
    drop index if exists payment_submissions_one_open_per_invoice;
    alter table payment_submissions drop column if exists reviewed_by_platform_id;

    -- Earlier migrations' down steps expect the goal 8 functions to exist. They are restored as stubs
    -- that refuse to run: the old unchecked approval must never come back.
    create function platform_list_verification_queue()
    returns setof public.payment_submissions language plpgsql security definer
    set search_path = pg_catalog, pg_temp
    as $$ begin raise exception 'removed: use platform_review_payment'; end $$;
    create function platform_approve_payment_submission(uuid, uuid)
    returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp
    as $$ begin raise exception 'removed: use platform_review_payment'; end $$;
    create function platform_reject_payment_submission(uuid, uuid, text)
    returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp
    as $$ begin raise exception 'removed: use platform_review_payment'; end $$;
    revoke all on function platform_list_verification_queue() from public;
    revoke all on function platform_approve_payment_submission(uuid, uuid) from public;
    revoke all on function platform_reject_payment_submission(uuid, uuid, text) from public;
  `);
}
