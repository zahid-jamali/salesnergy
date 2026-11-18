// Goal 9, slice 1: Salesnergy team (platform) users, their sessions, recovery codes and audit log.
// Platform tables have no tenant_id and no RLS; they are reached only through platform routes, which
// require a platform token (audience 'platform'). Company tokens never work there.
import { grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table platform_users (
      id                     uuid primary key default gen_random_uuid(),
      email                  text not null unique
                               check (email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
      full_name              text not null check (length(btrim(full_name)) between 1 and 200),
      password_hash          text not null,
      role                   text not null check (role in ('super_user', 'platform_manager')),
      presets                text[] not null default '{}'
                               check (presets <@ array['support', 'billing', 'product']::text[]),
      status                 text not null default 'active' check (status in ('active', 'disabled')),
      password_changed_at    timestamptz not null default now(),
      two_factor_secret_enc  text,
      two_factor_enabled_at  timestamptz,
      two_factor_last_step   bigint,
      created_by             uuid references platform_users (id),
      created_at             timestamptz not null default now(),
      updated_at             timestamptz not null default now()
    );

    create table platform_sessions (
      id              uuid primary key default gen_random_uuid(),
      user_id         uuid not null references platform_users (id),
      family_id       uuid not null,
      token_hash      text not null check (length(token_hash) = 64),
      created_at      timestamptz not null default now(),
      expires_at      timestamptz not null,
      last_used_at    timestamptz,
      revoked_at      timestamptz,
      revoked_reason  text check (revoked_reason in ('rotated', 'logout', 'logout_all', 'reuse_detected', 'password_changed', 'revoked_by_admin')),
      ip              text,
      user_agent      text check (length(user_agent) <= 300)
    );
    create index platform_sessions_user_idx on platform_sessions (user_id, revoked_at);
    create index platform_sessions_family_idx on platform_sessions (family_id);

    create table platform_recovery_codes (
      id          uuid primary key default gen_random_uuid(),
      user_id     uuid not null references platform_users (id),
      code_hash   text not null check (length(code_hash) = 64),
      created_at  timestamptz not null default now(),
      used_at     timestamptz
    );
    create index platform_recovery_codes_user_idx on platform_recovery_codes (user_id);

    create table platform_audit_log (
      id                 uuid primary key default gen_random_uuid(),
      actor_platform_id  uuid references platform_users (id),
      action             text not null check (action ~ '^[a-z0-9_.]{3,100}$'),
      entity_type        text check (length(entity_type) <= 100),
      entity_id          uuid,
      tenant_id          uuid references tenants (id),
      old_values         jsonb,
      new_values         jsonb,
      ip                 text,
      user_agent         text check (length(user_agent) <= 300),
      request_id         text,
      created_at         timestamptz not null default now()
    );
    create index platform_audit_log_created_idx on platform_audit_log (created_at desc);
  `);

  // The app role (shared with the company API) gets the least it needs: read users without the password
  // hash, write sessions and audit entries. It cannot create users, change their role or 2FA, or touch
  // recovery codes: 2FA is enrolled by the server command (owner role) and codes are used through the
  // two functions below. Login reads the hash only through platform_find_login.
  await grantToApp(
    knex,
    'select (id, email, full_name, role, presets, status, password_changed_at, two_factor_secret_enc, two_factor_enabled_at, two_factor_last_step, created_at, updated_at)',
    'table platform_users',
  );
  await grantToApp(
    knex,
    'select, insert, update (revoked_at, revoked_reason, last_used_at)',
    'table platform_sessions',
  );
  await grantToApp(knex, 'insert', 'table platform_audit_log');

  await knex.raw(`
    -- Records a TOTP step as used, only if newer than the last one (replay protection, race safe).
    create function platform_claim_totp_step(p_user_id uuid, p_step bigint)
    returns boolean
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with done as (
        update public.platform_users set two_factor_last_step = p_step
        where id = p_user_id and status = 'active' and two_factor_enabled_at is not null
          and (two_factor_last_step is null or two_factor_last_step < p_step)
        returning 1
      )
      select exists (select 1 from done)
    $$;
    revoke all on function platform_claim_totp_step(uuid, bigint) from public;

    -- Uses one recovery code (sha256 hex) once.
    create function platform_use_recovery_code(p_user_id uuid, p_code_hash text)
    returns boolean
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with done as (
        update public.platform_recovery_codes set used_at = now()
        where user_id = p_user_id and code_hash = p_code_hash and used_at is null
        returning 1
      )
      select exists (select 1 from done)
    $$;
    revoke all on function platform_use_recovery_code(uuid, text) from public;
  `);
  await grantToApp(knex, 'execute', 'function platform_claim_totp_step(uuid, bigint)');
  await grantToApp(knex, 'execute', 'function platform_use_recovery_code(uuid, text)');

  await knex.raw(`
    create function platform_find_login(p_email text)
    returns table (user_id uuid, password_hash text, status text)
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select id, password_hash, status from public.platform_users where email = lower(btrim(p_email))
    $$;
    revoke all on function platform_find_login(text) from public;
  `);
  await grantToApp(knex, 'execute', 'function platform_find_login(text)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists platform_use_recovery_code(uuid, text);
    drop function if exists platform_claim_totp_step(uuid, bigint);
    drop function if exists platform_find_login(text);
    drop table if exists platform_audit_log;
    drop table if exists platform_recovery_codes;
    drop table if exists platform_sessions;
    drop table if exists platform_users;
  `);
}
