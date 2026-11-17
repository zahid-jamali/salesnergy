// Goal 3: sessions (rotating refresh tokens), password reset tokens, 2FA, recovery codes, audit log and
// Postgres-backed rate limits.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // --- 2FA and password metadata on users ---------------------------------------------------------
  await knex.raw(`
    alter table users
      add column password_changed_at   timestamptz not null default now(),
      add column two_factor_secret_enc text,
      add column two_factor_pending_enc text,
      add column two_factor_enabled_at timestamptz,
      add column two_factor_last_step  bigint;
  `);
  await grantToApp(
    knex,
    'select (password_changed_at, two_factor_secret_enc, two_factor_pending_enc, two_factor_enabled_at, two_factor_last_step), ' +
      'update (two_factor_secret_enc, two_factor_pending_enc, two_factor_enabled_at, two_factor_last_step)',
    'table users',
  );
  // auth_set_password also records when the password changed.
  await knex.raw(`
    create or replace function auth_set_password(p_user_id uuid, p_password_hash text)
    returns boolean
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with changed as (
        update public.users
        set password_hash = p_password_hash, password_changed_at = now(), updated_at = now(),
            version = version + 1
        where id = p_user_id
          and tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
          and deleted_at is null
          and length(p_password_hash) between 20 and 500
        returning 1
      )
      select exists (select 1 from changed)
    $$;
  `);

  // --- Sessions: one row per refresh token; family_id groups one login ------------------------------
  await knex.raw(`
    create table sessions (
      id              uuid primary key default gen_random_uuid(),
      tenant_id       uuid not null references tenants (id) on delete restrict,
      user_id         uuid not null,
      family_id       uuid not null,
      token_hash      text not null check (length(token_hash) = 64),
      created_at      timestamptz not null default now(),
      expires_at      timestamptz not null,
      last_used_at    timestamptz,
      revoked_at      timestamptz,
      revoked_reason  text check (revoked_reason in ('rotated', 'logout', 'logout_all', 'reuse_detected', 'password_changed', 'revoked_by_user', 'revoked_by_admin')),
      ip              text,
      user_agent      text check (length(user_agent) <= 300),
      constraint sessions_tenant_id_id_key unique (tenant_id, id),
      constraint sessions_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id)
    );
    create index sessions_tenant_user_idx on sessions (tenant_id, user_id, revoked_at);
    create index sessions_tenant_family_idx on sessions (tenant_id, family_id);
  `);
  await enableTenantRls(knex, 'sessions');
  await grantToApp(
    knex,
    'select, insert, update (revoked_at, revoked_reason, last_used_at)',
    'table sessions',
  );

  // --- Password reset tokens -------------------------------------------------------------------------
  await knex.raw(`
    create table password_reset_tokens (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      user_id     uuid not null,
      token_hash  text not null check (length(token_hash) = 64),
      created_at  timestamptz not null default now(),
      expires_at  timestamptz not null,
      used_at     timestamptz,
      ip          text,
      constraint password_reset_tokens_tenant_id_id_key unique (tenant_id, id),
      constraint password_reset_tokens_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id)
    );
    create index password_reset_tokens_tenant_user_idx on password_reset_tokens (tenant_id, user_id);
  `);
  await enableTenantRls(knex, 'password_reset_tokens');
  await grantToApp(knex, 'select, insert, update (used_at)', 'table password_reset_tokens');

  // --- 2FA recovery codes (hashed, single use) -------------------------------------------------------
  await knex.raw(`
    create table user_recovery_codes (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      user_id     uuid not null,
      code_hash   text not null check (length(code_hash) = 64),
      created_at  timestamptz not null default now(),
      used_at     timestamptz,
      constraint user_recovery_codes_tenant_id_id_key unique (tenant_id, id),
      constraint user_recovery_codes_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id)
    );
    create index user_recovery_codes_tenant_user_idx on user_recovery_codes (tenant_id, user_id);
  `);
  await enableTenantRls(knex, 'user_recovery_codes');
  // delete: codes are replaced when 2FA is set up again or turned off.
  await grantToApp(knex, 'select, insert, update (used_at), delete', 'table user_recovery_codes');

  // --- Audit log: append-only ------------------------------------------------------------------------
  await knex.raw(`
    create table audit_log (
      id             uuid primary key default gen_random_uuid(),
      tenant_id      uuid not null references tenants (id) on delete restrict,
      actor_user_id  uuid,
      action         text not null check (action ~ '^[a-z0-9_.]{3,100}$'),
      entity_type    text check (length(entity_type) <= 100),
      entity_id      uuid,
      old_values     jsonb,
      new_values     jsonb,
      ip             text,
      user_agent     text check (length(user_agent) <= 300),
      request_id     text,
      created_at     timestamptz not null default now(),
      constraint audit_log_actor_fkey foreign key (tenant_id, actor_user_id) references users (tenant_id, id)
    );
    create index audit_log_tenant_created_idx on audit_log (tenant_id, created_at desc);
    create index audit_log_tenant_entity_idx on audit_log (tenant_id, entity_type, entity_id);
  `);
  await enableTenantRls(knex, 'audit_log');
  // No update or delete: the log cannot be changed by the app.
  await grantToApp(knex, 'select, insert', 'table audit_log');

  // --- Rate limits (pre-login, so not tenant-scoped) -------------------------------------------------
  // RLS on with no policy: the app role sees nothing and uses only the two functions below.
  await knex.raw(`
    create table auth_rate_limits (
      key            text primary key check (length(key) between 3 and 200),
      window_start   timestamptz not null,
      hits           int not null default 0,
      blocked_until  timestamptz,
      updated_at     timestamptz not null default now()
    );
    alter table auth_rate_limits enable row level security;
    alter table auth_rate_limits force row level security;
    create index auth_rate_limits_updated_idx on auth_rate_limits (updated_at);

    -- Counts one hit. Returns 0 when allowed, otherwise seconds to wait.
    create function auth_rate_limit_hit(p_key text, p_max int, p_window_seconds int, p_block_seconds int)
    returns int
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      r public.auth_rate_limits;
      now_ts timestamptz := clock_timestamp();
    begin
      if p_max < 1 or p_window_seconds < 1 or p_block_seconds < 1 then
        raise exception 'invalid rate limit arguments';
      end if;
      insert into public.auth_rate_limits (key, window_start, hits) values (p_key, now_ts, 0)
      on conflict (key) do nothing;
      select * into r from public.auth_rate_limits where key = p_key for update;
      if r.blocked_until is not null and r.blocked_until > now_ts then
        return greatest(1, ceil(extract(epoch from (r.blocked_until - now_ts)))::int);
      end if;
      if r.window_start + make_interval(secs => p_window_seconds) <= now_ts then
        r.window_start := now_ts;
        r.hits := 0;
      end if;
      r.hits := r.hits + 1;
      r.blocked_until := case when r.hits >= p_max then now_ts + make_interval(secs => p_block_seconds) end;
      update public.auth_rate_limits
      set window_start = r.window_start, hits = r.hits, blocked_until = r.blocked_until, updated_at = now_ts
      where key = p_key;
      -- Housekeeping without a scheduler: now and then remove counters idle for a day.
      if random() < 0.01 then
        delete from public.auth_rate_limits
        where updated_at < now_ts - interval '1 day'
          and (blocked_until is null or blocked_until < now_ts);
      end if;
      -- The hit that reaches the limit is still allowed; the next one waits.
      return 0;
    end
    $$;

    -- Seconds to wait if the key is blocked, else 0. Does not count a hit.
    create function auth_rate_limit_check(p_key text)
    returns int
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select coalesce(
        (select greatest(1, ceil(extract(epoch from (blocked_until - clock_timestamp())))::int)
         from public.auth_rate_limits
         where key = p_key and blocked_until > clock_timestamp()),
        0)
    $$;

    -- Clears a key after a successful login.
    create function auth_rate_limit_reset(p_key text)
    returns void
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      delete from public.auth_rate_limits where key = p_key
    $$;

    revoke all on function auth_rate_limit_hit(text, int, int, int) from public;
    revoke all on function auth_rate_limit_check(text) from public;
    revoke all on function auth_rate_limit_reset(text) from public;
  `);
  await grantToApp(knex, 'execute', 'function auth_rate_limit_hit(text, int, int, int)');
  await grantToApp(knex, 'execute', 'function auth_rate_limit_check(text)');
  await grantToApp(knex, 'execute', 'function auth_rate_limit_reset(text)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists auth_rate_limit_reset(text);
    drop function if exists auth_rate_limit_check(text);
    drop function if exists auth_rate_limit_hit(text, int, int, int);
    drop table if exists auth_rate_limits;
    drop table if exists audit_log;
    drop table if exists user_recovery_codes;
    drop table if exists password_reset_tokens;
    drop table if exists sessions;
    alter table users
      drop column if exists two_factor_last_step,
      drop column if exists two_factor_enabled_at,
      drop column if exists two_factor_pending_enc,
      drop column if exists two_factor_secret_enc,
      drop column if exists password_changed_at;

    -- Restore the goal 2 version, which does not touch password_changed_at.
    create or replace function auth_set_password(p_user_id uuid, p_password_hash text)
    returns boolean
    language sql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with changed as (
        update public.users
        set password_hash = p_password_hash, updated_at = now(), version = version + 1
        where id = p_user_id
          and tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
          and deleted_at is null
          and length(p_password_hash) between 20 and 500
        returning 1
      )
      select exists (select 1 from changed)
    $$;
  `);
}
