// @ts-check
// Goal 5: owner signup, verification codes for email and SMS, and verification timestamps.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // 1. Allow 'draft' status on tenants (created at signup, activated after onboarding wizard)
  await knex.raw(`
    alter table tenants drop constraint tenants_status_check;
    alter table tenants add constraint tenants_status_check
      check (status in ('draft', 'active', 'suspended', 'closed'));
  `);

  // 2. Add verification timestamps on users
  await knex.raw(`
    alter table users
      add column email_verified_at timestamptz,
      add column phone_verified_at timestamptz;
  `);
  await grantToApp(
    knex,
    'select (email_verified_at, phone_verified_at), update (email_verified_at, phone_verified_at)',
    'table users',
  );

  // 3. Verification codes table (Email OTP/link & SMS OTP)
  await knex.raw(`
    create table verification_codes (
      id                  uuid primary key default gen_random_uuid(),
      tenant_id           uuid not null references tenants (id) on delete cascade,
      user_id             uuid not null,
      channel             text not null check (channel in ('email', 'sms')),
      target              text not null check (length(target) between 3 and 254),
      code_hash           text not null check (length(code_hash) = 64),
      token_hash          text check (token_hash is null or length(token_hash) = 64),
      expires_at          timestamptz not null,
      attempts            int not null default 0 check (attempts between 0 and 10),
      resend_available_at timestamptz not null,
      used_at             timestamptz,
      created_at          timestamptz not null default now(),
      constraint verification_codes_tenant_id_id_key unique (tenant_id, id),
      constraint verification_codes_user_fkey foreign key (tenant_id, user_id)
        references users (tenant_id, id) on delete cascade
    );
    create index verification_codes_tenant_user_channel_idx
      on verification_codes (tenant_id, user_id, channel, created_at desc);
    create index verification_codes_tenant_token_idx
      on verification_codes (tenant_id, token_hash) where token_hash is not null;
  `);

  await enableTenantRls(knex, 'verification_codes');
  await grantToApp(
    knex,
    'select, insert, update (attempts, used_at, resend_available_at)',
    'table verification_codes',
  );

  // 4. Atomic signup function (runs as owner, SECURITY DEFINER, pre-tenant context)
  await knex.raw(`
    create function auth_signup_owner(
      p_company_code text,
      p_full_name text,
      p_email text,
      p_phone text,
      p_password_hash text
    )
    returns table (tenant_id uuid, user_id uuid, company_code text)
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_tenant_id uuid;
      v_user_id uuid;
      v_code text := upper(btrim(p_company_code));
      v_owner_role_id uuid;
    begin
      if not (v_code ~ '^[A-Z0-9]{4}$') then
        raise exception 'invalid company code' using errcode = '22023';
      end if;
      if length(btrim(p_full_name)) < 1 then
        raise exception 'name required' using errcode = '22023';
      end if;

      insert into public.tenants (code, name, status)
      values (v_code, btrim(p_full_name) || ' Company', 'draft')
      returning id into v_tenant_id;

      insert into public.users (tenant_id, full_name, email, phone, password_hash, status)
      values (v_tenant_id, btrim(p_full_name), lower(btrim(p_email)), btrim(p_phone), p_password_hash, 'active')
      returning id into v_user_id;

      insert into public.roles (tenant_id, name, description, template_key, is_owner)
      values (v_tenant_id, 'Owner', 'Everything in the company, including billing and security.', 'owner', true)
      returning id into v_owner_role_id;

      insert into public.user_roles (tenant_id, user_id, role_id)
      values (v_tenant_id, v_user_id, v_owner_role_id);

      return query select v_tenant_id, v_user_id, v_code;
    end;
    $$;
    revoke all on function auth_signup_owner(text, text, text, text, text) from public;
  `);
  await grantToApp(knex, 'execute', 'function auth_signup_owner(text, text, text, text, text)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop function if exists auth_signup_owner(text, text, text, text, text)');
  await knex.raw('drop table if exists verification_codes cascade');
  await knex.raw(`
    alter table users
      drop column if exists email_verified_at,
      drop column if exists phone_verified_at;
  `);
  await knex.raw(`
    alter table tenants drop constraint if exists tenants_status_check;
    alter table tenants add constraint tenants_status_check
      check (status in ('active', 'suspended', 'closed'));
  `);
}
