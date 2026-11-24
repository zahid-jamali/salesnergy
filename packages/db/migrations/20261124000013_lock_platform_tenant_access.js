// Security fix (review on 2026-11-24). The platform role had direct SELECT on company tables. Any role
// may set the app.tenant_id setting itself, so with those grants the platform role could read any
// company's users (including password hashes), profiles, subscriptions and file list without the
// company's consent. The platform role now reaches company data only through SECURITY DEFINER
// functions, which check the platform user and, for support access, the company's consent.
// platform_get_tenant is also narrowed to identification fields: billing and product staff must not see
// company business data (docs/product/roles-and-hierarchy.md).
import { grantToPlatform, revokeFromPlatform } from '../src/migration-helpers.js';

const TENANT_TABLES = [
  'users',
  'company_profiles',
  'tenant_subscriptions',
  'tenants',
  'tenant_support_grants',
  'tenant_files',
];

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  for (const table of TENANT_TABLES) {
    await revokeFromPlatform(knex, 'all', `table ${table}`);
  }
  await knex.raw(`
    create or replace function platform_get_tenant(p_tenant_id uuid)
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
        -- Identification and contact only: no tax numbers, addresses, rates or settings.
        'profile', (select to_jsonb(cp) from (
          select legal_name, brand_name, business_type, industry, company_size, city, country,
                 contact_email, contact_phone, created_at
          from public.company_profiles where tenant_id = p_tenant_id) cp),
        'subscription', (
          select to_jsonb(s) from (
            select ts.status, ts.billing_cycle, ts.starts_at, ts.current_period_starts_at,
                   ts.current_period_ends_at, ts.trial_ends_at, ts.grace_ends_at, ts.custom_limits,
                   ts.custom_features, ts.override_reason, p.code as package_code, p.name as package_name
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
  `);
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  for (const table of TENANT_TABLES) {
    await grantToPlatform(knex, 'select', `table ${table}`);
  }
}
