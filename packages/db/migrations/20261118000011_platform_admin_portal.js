// Goal 9 (slices 3, 5, 7): Salesnergy admin portal operations.
// Support grants, cross-company tenant management, package catalog editing,
// platform manager lifecycle, and consented support diagnostics.
// All run through the separate platform database role (salesnergy_platform).
import { enableTenantRls, grantToApp, grantToPlatform } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    -- Slice 7: Consented, time-limited support access to company data.
    create table tenant_support_grants (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id),
      granted_by  uuid references users (id),
      reason      text not null check (length(btrim(reason)) >= 5),
      expires_at  timestamptz not null,
      revoked_at  timestamptz,
      created_at  timestamptz not null default now()
    );
    create index tenant_support_grants_tenant_idx on tenant_support_grants (tenant_id, expires_at);
  `);

  await enableTenantRls(knex, 'tenant_support_grants');

  await grantToApp(knex, 'select, insert, update (revoked_at)', 'table tenant_support_grants');
  await grantToPlatform(knex, 'select', 'table tenant_support_grants');
  await grantToPlatform(knex, 'select', 'table platform_users');
  await grantToPlatform(knex, 'select, insert, update', 'table packages');
  await grantToPlatform(knex, 'select', 'table tenants');
  await grantToPlatform(knex, 'select', 'table company_profiles');
  await grantToPlatform(knex, 'select', 'table tenant_subscriptions');
  await grantToPlatform(knex, 'select', 'table users');
  await grantToPlatform(knex, 'select, insert, delete', 'table platform_recovery_codes');
  await grantToPlatform(knex, 'select', 'table platform_sessions');

  await knex.raw(`
    -- Platform tenant listing with subscription and requested package metadata.
    create function platform_list_tenants(p_search text default null)
    returns table (
      id uuid, name text, code text, status text, created_at timestamptz,
      owner_email text, user_count bigint, subscription_status text,
      package_code text, package_name text, current_period_ends_at timestamptz,
      requested_package text
    )
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select
        t.id,
        t.name,
        t.code::text,
        t.status,
        t.created_at,
        (
          select u.email from public.users u
          join public.user_roles ur on ur.user_id = u.id and ur.tenant_id = t.id
          join public.roles r on r.id = ur.role_id and r.tenant_id = t.id
          where u.tenant_id = t.id and r.is_owner = true and u.status = 'active'
          limit 1
        ) as owner_email,
        (select count(*) from public.users u where u.tenant_id = t.id and u.status = 'active') as user_count,
        coalesce(ts.status, 'none') as subscription_status,
        coalesce(p.code, 'free') as package_code,
        coalesce(p.name, 'Free') as package_name,
        ts.current_period_ends_at,
        cp.settings->>'requestedPackage' as requested_package
      from public.tenants t
      left join public.tenant_subscriptions ts on ts.tenant_id = t.id
      left join public.packages p on p.id = ts.package_id
      left join public.company_profiles cp on cp.tenant_id = t.id
      where (
        p_search is null
        or btrim(p_search) = ''
        or lower(t.name) like '%' || lower(btrim(p_search)) || '%'
        or lower(t.code::text) like '%' || lower(btrim(p_search)) || '%'
      )
      order by t.created_at desc;
    $$;
    revoke all on function platform_list_tenants(text) from public;

    -- Platform single tenant detail view (SECURITY DEFINER to bypass cross-company RLS safely).
    create function platform_get_tenant(p_tenant_id uuid)
    returns jsonb
    language plpgsql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_res jsonb;
    begin
      select jsonb_build_object(
        'tenant', (select to_jsonb(t) from (select id, name, code, status, created_at, updated_at from public.tenants where id = p_tenant_id) t),
        'profile', (select to_jsonb(cp) from (select * from public.company_profiles where tenant_id = p_tenant_id) cp),
        'subscription', (
          select to_jsonb(s) from (
            select ts.*, p.code as package_code, p.name as package_name
            from public.tenant_subscriptions ts
            left join public.packages p on p.id = ts.package_id
            where ts.tenant_id = p_tenant_id
          ) s
        ),
        'activeUserCount', (select count(*) from public.users where tenant_id = p_tenant_id and status = 'active')
      ) into v_res;
      return v_res;
    end;
    $$;
    revoke all on function platform_get_tenant(uuid) from public;

    -- List active consented support sessions (SECURITY DEFINER to bypass cross-company RLS safely).
    create function platform_list_support_grants()
    returns table (
      id uuid, tenant_id uuid, company_name text, company_code text,
      reason text, expires_at timestamptz, created_at timestamptz
    )
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select
        g.id, g.tenant_id, t.name as company_name, t.code::text as company_code,
        g.reason, g.expires_at, g.created_at
      from public.tenant_support_grants g
      join public.tenants t on t.id = g.tenant_id
      where g.revoked_at is null and g.expires_at > now()
      order by g.created_at desc;
    $$;
    revoke all on function platform_list_support_grants() from public;

    -- Update company status (active <-> suspended).
    create function platform_set_tenant_status(
      p_tenant_id uuid, p_status text, p_reason text, p_actor_id uuid
    )
    returns text
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_prev text;
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_actor_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and (u.role = 'super_user' or 'support' = any (u.presets) or 'billing' = any (u.presets))
      ) then
        raise exception 'actor may not change company status' using errcode = '42501';
      end if;

      if p_status not in ('active', 'suspended') then
        raise exception 'invalid tenant status' using errcode = '22023';
      end if;

      if length(btrim(coalesce(p_reason, ''))) < 5 then
        raise exception 'a reason of at least 5 characters is required' using errcode = '22023';
      end if;

      select status into v_prev from public.tenants where id = p_tenant_id;
      if not found then
        raise exception 'tenant not found' using errcode = 'P0002';
      end if;

      update public.tenants set status = p_status, updated_at = now() where id = p_tenant_id;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id, tenant_id,
        old_values, new_values
      ) values (
        p_actor_id,
        'tenant.status_change',
        'tenant',
        p_tenant_id,
        p_tenant_id,
        jsonb_build_object('status', v_prev),
        jsonb_build_object('status', p_status, 'reason', p_reason)
      );

      return p_status;
    end;
    $$;
    revoke all on function platform_set_tenant_status(uuid, text, text, uuid) from public;

    -- Update per-tenant custom limits/features overrides.
    create function platform_set_subscription_overrides(
      p_tenant_id uuid, p_custom_limits jsonb, p_custom_features text[], p_reason text, p_actor_id uuid
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_old_limits jsonb;
      v_old_features text[];
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_actor_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and (u.role = 'super_user' or 'billing' = any (u.presets))
      ) then
        raise exception 'actor may not manage subscription overrides' using errcode = '42501';
      end if;

      if length(btrim(coalesce(p_reason, ''))) < 5 then
        raise exception 'a reason of at least 5 characters is required' using errcode = '22023';
      end if;

      select custom_limits, custom_features into v_old_limits, v_old_features
      from public.tenant_subscriptions where tenant_id = p_tenant_id;

      if not found then
        insert into public.tenant_subscriptions (
          tenant_id, package_id, status, custom_limits, custom_features, override_reason
        ) values (
          p_tenant_id,
          (select id from public.packages where code = 'free'),
          'active',
          p_custom_limits,
          to_jsonb(p_custom_features),
          p_reason
        );
      else
        update public.tenant_subscriptions
        set custom_limits = p_custom_limits,
            custom_features = to_jsonb(p_custom_features),
            override_reason = p_reason,
            updated_at = now()
        where tenant_id = p_tenant_id;
      end if;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id, tenant_id,
        old_values, new_values
      ) values (
        p_actor_id,
        'subscription.overrides_updated',
        'tenant_subscription',
        p_tenant_id,
        p_tenant_id,
        jsonb_build_object('custom_limits', v_old_limits, 'custom_features', v_old_features),
        jsonb_build_object('custom_limits', p_custom_limits, 'custom_features', p_custom_features, 'reason', p_reason)
      );

      return true;
    end;
    $$;
    revoke all on function platform_set_subscription_overrides(uuid, jsonb, text[], text, uuid) from public;

    -- Create new platform manager (Slice 3).
    create function platform_create_manager(
      p_email text, p_full_name text, p_password_hash text, p_presets text[],
      p_totp_secret_enc text, p_actor_id uuid
    )
    returns uuid
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_new_id uuid;
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_actor_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and u.role = 'super_user'
      ) then
        raise exception 'only super users may create platform managers' using errcode = '42501';
      end if;

      insert into public.platform_users (
        email, full_name, password_hash, role, presets, status,
        two_factor_secret_enc, two_factor_enabled_at, created_by
      ) values (
        lower(btrim(p_email)),
        btrim(p_full_name),
        p_password_hash,
        'platform_manager',
        p_presets,
        'active',
        p_totp_secret_enc,
        now(),
        p_actor_id
      )
      returning id into v_new_id;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id, new_values
      ) values (
        p_actor_id,
        'platform_user.created',
        'platform_user',
        v_new_id,
        jsonb_build_object('email', lower(btrim(p_email)), 'full_name', btrim(p_full_name), 'presets', p_presets)
      );

      return v_new_id;
    end;
    $$;
    revoke all on function platform_create_manager(text, text, text, text[], text, uuid) from public;

    -- Update platform manager presets or status (Slice 3).
    create function platform_update_manager(
      p_user_id uuid, p_presets text[], p_status text, p_actor_id uuid
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_old_presets text[];
      v_old_status text;
      v_target_role text;
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_actor_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and u.role = 'super_user'
      ) then
        raise exception 'only super users may update platform managers' using errcode = '42501';
      end if;

      select role, presets, status into v_target_role, v_old_presets, v_old_status
      from public.platform_users where id = p_user_id;

      if not found then
        raise exception 'user not found' using errcode = 'P0002';
      end if;

      if p_status = 'disabled' and v_target_role = 'super_user' then
        if (select count(*) from public.platform_users where role = 'super_user' and status = 'active') <= 1 then
          raise exception 'cannot disable the only active super user' using errcode = '22023';
        end if;
      end if;

      update public.platform_users
      set presets = coalesce(p_presets, presets),
          status = coalesce(p_status, status),
          updated_at = now()
      where id = p_user_id;

      if p_status = 'disabled' then
        update public.platform_sessions
        set revoked_at = now(), revoked_reason = 'revoked_by_admin'
        where user_id = p_user_id and revoked_at is null;
      end if;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id, old_values, new_values
      ) values (
        p_actor_id,
        'platform_user.updated',
        'platform_user',
        p_user_id,
        jsonb_build_object('presets', v_old_presets, 'status', v_old_status),
        jsonb_build_object('presets', coalesce(p_presets, v_old_presets), 'status', coalesce(p_status, v_old_status))
      );

      return true;
    end;
    $$;
    revoke all on function platform_update_manager(uuid, text[], text, uuid) from public;

    -- Reset 2FA for a platform user (Slice 3).
    create function platform_reset_manager_2fa(
      p_user_id uuid, p_new_secret_enc text, p_actor_id uuid
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    begin
      if not exists (
        select 1 from public.platform_users u
        where u.id = p_actor_id and u.status = 'active' and u.two_factor_enabled_at is not null
          and u.role = 'super_user'
      ) then
        raise exception 'only super users may reset 2FA' using errcode = '42501';
      end if;

      update public.platform_users
      set two_factor_secret_enc = p_new_secret_enc,
          two_factor_enabled_at = now(),
          two_factor_last_step = null,
          updated_at = now()
      where id = p_user_id;

      delete from public.platform_recovery_codes where user_id = p_user_id;

      update public.platform_sessions
      set revoked_at = now(), revoked_reason = 'revoked_by_admin'
      where user_id = p_user_id and revoked_at is null;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id
      ) values (
        p_actor_id,
        'platform_user.2fa_reset',
        'platform_user',
        p_user_id
      );

      return true;
    end;
    $$;
    revoke all on function platform_reset_manager_2fa(uuid, text, uuid) from public;

    -- Consented support diagnostics (Slice 7).
    create function platform_get_tenant_diagnostics(
      p_tenant_id uuid, p_actor_id uuid
    )
    returns jsonb
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_actor public.platform_users;
      v_res jsonb;
    begin
      select * into v_actor from public.platform_users
      where id = p_actor_id and status = 'active' and two_factor_enabled_at is not null;

      if not found then
        raise exception 'unauthorized support actor' using errcode = '42501';
      end if;

      if v_actor.role <> 'super_user' and not ('support' = any (v_actor.presets)) then
        raise exception 'actor lacks support access preset' using errcode = '42501';
      end if;

      -- Support managers require an unexpired, unrevoked support grant from the tenant.
      if v_actor.role <> 'super_user' and not exists (
        select 1 from public.tenant_support_grants
        where tenant_id = p_tenant_id and revoked_at is null and expires_at > now()
      ) then
        raise exception 'support access not granted by tenant' using errcode = '42501';
      end if;

      insert into public.platform_audit_log (
        actor_platform_id, action, entity_type, entity_id, tenant_id
      ) values (
        p_actor_id,
        'support.diagnostics.viewed',
        'tenant',
        p_tenant_id,
        p_tenant_id
      );

      select jsonb_build_object(
        'tenant', (select to_jsonb(t) from (select id, name, code, status, created_at from public.tenants where id = p_tenant_id) t),
        'profile', (select to_jsonb(cp) from (select legal_name, business_type, city, settings from public.company_profiles where tenant_id = p_tenant_id) cp),
        'subscription', (select to_jsonb(ts) from (select status, billing_cycle, current_period_ends_at, custom_limits, custom_features from public.tenant_subscriptions where tenant_id = p_tenant_id) ts),
        'active_users_count', (select count(*) from public.users where tenant_id = p_tenant_id and status = 'active'),
        'grant_active', exists (select 1 from public.tenant_support_grants where tenant_id = p_tenant_id and revoked_at is null and expires_at > now())
      ) into v_res;

      return v_res;
    end;
    $$;
    revoke all on function platform_get_tenant_diagnostics(uuid, uuid) from public;
  `);

  await grantToPlatform(knex, 'execute', 'function platform_list_tenants(text)');
  await grantToPlatform(knex, 'execute', 'function platform_get_tenant(uuid)');
  await grantToPlatform(knex, 'execute', 'function platform_list_support_grants()');
  await grantToPlatform(
    knex,
    'execute',
    'function platform_set_tenant_status(uuid, text, text, uuid)',
  );
  await grantToPlatform(
    knex,
    'execute',
    'function platform_set_subscription_overrides(uuid, jsonb, text[], text, uuid)',
  );
  await grantToPlatform(
    knex,
    'execute',
    'function platform_create_manager(text, text, text, text[], text, uuid)',
  );
  await grantToPlatform(
    knex,
    'execute',
    'function platform_update_manager(uuid, text[], text, uuid)',
  );
  await grantToPlatform(knex, 'execute', 'function platform_reset_manager_2fa(uuid, text, uuid)');
  await grantToPlatform(knex, 'execute', 'function platform_get_tenant_diagnostics(uuid, uuid)');
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop function if exists platform_list_support_grants();
    drop function if exists platform_get_tenant(uuid);
    drop function if exists platform_get_tenant_diagnostics(uuid, uuid);
    drop function if exists platform_reset_manager_2fa(uuid, text, uuid);
    drop function if exists platform_update_manager(uuid, text[], text, uuid);
    drop function if exists platform_create_manager(text, text, text, text[], text, uuid);
    drop function if exists platform_set_subscription_overrides(uuid, jsonb, text[], text, uuid);
    drop function if exists platform_set_tenant_status(uuid, text, text, uuid);
    drop function if exists platform_list_tenants(text);
    drop table if exists tenant_support_grants;
  `);
}
