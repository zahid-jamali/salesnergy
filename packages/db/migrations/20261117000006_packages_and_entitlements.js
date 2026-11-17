// Goal 7: Packages, limits and entitlement enforcement
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // 1. Platform packages table (not tenant-scoped, shared by all tenants)
  await knex.raw(`
    create table packages (
      id                uuid primary key default gen_random_uuid(),
      code              text not null unique check (code ~ '^[a-z0-9_-]+$'),
      name              text not null,
      description       text not null default '',
      status            text not null default 'active' check (status in ('draft', 'active', 'archived')),
      visibility        text not null default 'public' check (visibility in ('public', 'private')),
      price_monthly     numeric(12,2) not null default 0 check (price_monthly >= 0),
      price_yearly      numeric(12,2) not null default 0 check (price_yearly >= 0),
      trial_days        int not null default 0 check (trial_days >= 0),
      extra_seat_price  numeric(12,2) not null default 0 check (extra_seat_price >= 0),
      limits            jsonb not null default '{}'::jsonb,
      features          jsonb not null default '{}'::jsonb,
      created_at        timestamptz not null default now(),
      updated_at        timestamptz not null default now()
    );
  `);
  // App role can only read packages
  await grantToApp(knex, 'select', 'table packages');

  // 2. Tenant subscriptions (tenant-scoped with RLS)
  await knex.raw(`
    create table tenant_subscriptions (
      id                        uuid primary key default gen_random_uuid(),
      tenant_id                 uuid not null references tenants (id) on delete restrict,
      package_id                uuid not null references packages (id) on delete restrict,
      status                    text not null default 'active' check (status in ('trial', 'active', 'past_due', 'suspended', 'cancelled')),
      billing_cycle             text not null default 'monthly' check (billing_cycle in ('monthly', 'yearly')),
      starts_at                 timestamptz not null default now(),
      current_period_starts_at  timestamptz not null default now(),
      current_period_ends_at    timestamptz,
      trial_ends_at             timestamptz,
      grace_ends_at             timestamptz,
      custom_limits             jsonb default null,
      custom_features           jsonb default null,
      override_reason           text default null,
      created_at                timestamptz not null default now(),
      updated_at                timestamptz not null default now(),
      constraint tenant_subscriptions_tenant_id_unique unique (tenant_id)
    );
    create index tenant_subscriptions_package_idx on tenant_subscriptions (package_id);
    create index tenant_subscriptions_status_idx on tenant_subscriptions (status);
  `);
  await enableTenantRls(knex, 'tenant_subscriptions');
  // App role can select, insert, and update standard subscription fields.
  // Note: custom_limits, custom_features and override_reason cannot be changed by the app role (only platform admin)
  await grantToApp(
    knex,
    'select, insert, update (package_id, status, billing_cycle, current_period_starts_at, current_period_ends_at, trial_ends_at, grace_ends_at, updated_at)',
    'table tenant_subscriptions',
  );

  // 3. Seed standard packages
  await knex.raw(`
    insert into packages (code, name, description, status, visibility, price_monthly, price_yearly, trial_days, extra_seat_price, limits, features)
    values
      (
        'free',
        'Free Forever',
        'Essential CRM for micro IT resellers starting out.',
        'active',
        'public',
        0,
        0,
        0,
        0,
        '{"maxUsers": 2, "storageGb": 1, "maxFileMb": 5, "auditRetentionDays": 30, "importRowLimit": 100}'::jsonb,
        '{"sales": true, "operations": false, "finance": false, "multiBrandQuotations": false, "customRoles": false, "auditLog": true, "companyUiSettings": true, "advancedReports": false}'::jsonb
      ),
      (
        'starter',
        'Starter',
        'Multi-brand quotations, purchase orders and stock for growing resellers.',
        'active',
        'public',
        5000,
        51000,
        14,
        1500,
        '{"maxUsers": 5, "storageGb": 5, "maxFileMb": 15, "auditRetentionDays": 90, "importRowLimit": 500}'::jsonb,
        '{"sales": true, "operations": true, "finance": false, "multiBrandQuotations": true, "customRoles": false, "auditLog": true, "companyUiSettings": true, "advancedReports": false}'::jsonb
      ),
      (
        'growth',
        'Growth',
        'Full CRM, operations and basic accounting for established resellers.',
        'active',
        'public',
        15000,
        153000,
        14,
        1200,
        '{"maxUsers": 15, "storageGb": 20, "maxFileMb": 25, "auditRetentionDays": 365, "importRowLimit": 2000}'::jsonb,
        '{"sales": true, "operations": true, "finance": true, "multiBrandQuotations": true, "customRoles": true, "auditLog": true, "companyUiSettings": true, "advancedReports": true}'::jsonb
      ),
      (
        'enterprise',
        'Enterprise',
        'Advanced operations, financial reporting and compliance for large system integrators.',
        'active',
        'public',
        35000,
        357000,
        30,
        1000,
        '{"maxUsers": 50, "storageGb": 100, "maxFileMb": 50, "auditRetentionDays": 1825, "importRowLimit": 10000}'::jsonb,
        '{"sales": true, "operations": true, "finance": true, "multiBrandQuotations": true, "customRoles": true, "auditLog": true, "companyUiSettings": true, "advancedReports": true, "unlimitedCustomRoles": true, "apiAccess": true}'::jsonb
      )
    on conflict (code) do nothing;
  `);

  // 4. Update tenant_activate_onboarding function to also link tenant_subscriptions
  await knex.raw(`
    create or replace function tenant_activate_onboarding(
      p_legal_name text,
      p_brand_name text,
      p_profile jsonb,
      p_settings jsonb
    )
    returns boolean
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      v_tenant_id uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
      v_display_name text := coalesce(nullif(btrim(p_brand_name), ''), btrim(p_legal_name));
      v_extra_curr text[];
      v_package_code text := coalesce(p_settings->'package'->>'packageCode', 'free');
      v_cycle text := coalesce(p_settings->'package'->>'billingCycle', 'monthly');
      v_pkg_id uuid;
    begin
      if v_tenant_id is null then
        raise exception 'no tenant context';
      end if;

      if jsonb_exists(p_profile, 'extraCurrencies') and jsonb_typeof(p_profile->'extraCurrencies') = 'array' then
        select coalesce(array_agg(value::text), '{}'::text[])
        into v_extra_curr
        from jsonb_array_elements_text(p_profile->'extraCurrencies') as value;
      else
        v_extra_curr := '{}'::text[];
      end if;

      -- 1. Activate tenant and update display name
      update public.tenants
      set name = v_display_name,
          status = 'active',
          updated_at = now(),
          version = version + 1
      where id = v_tenant_id;

      -- 2. Upsert company profile
      insert into public.company_profiles (
        tenant_id, legal_name, brand_name, business_type, industry, company_size,
        ntn, strn, registration_number, website, head_office_address, city, country,
        contact_email, contact_phone, billing_address, shipping_address,
        base_currency, extra_currencies, fiscal_year_start_month, timezone, date_format,
        sales_tax_rate, withholding_tax_rate, settings, updated_at
      )
      values (
        v_tenant_id,
        p_legal_name,
        nullif(btrim(p_brand_name), ''),
        p_profile->>'businessType',
        p_profile->>'industry',
        p_profile->>'companySize',
        p_profile->>'ntn',
        p_profile->>'strn',
        p_profile->>'registrationNumber',
        p_profile->>'website',
        p_profile->>'headOfficeAddress',
        coalesce(p_profile->>'city', 'Karachi'),
        coalesce(p_profile->>'country', 'Pakistan'),
        p_profile->>'contactEmail',
        p_profile->>'contactPhone',
        p_profile->>'billingAddress',
        p_profile->>'shippingAddress',
        coalesce(p_profile->>'baseCurrency', 'PKR'),
        v_extra_curr,
        coalesce((p_profile->>'fiscalYearStartMonth')::int, 7),
        coalesce(p_profile->>'timezone', 'Asia/Karachi'),
        coalesce(p_profile->>'dateFormat', 'DD/MM/YYYY'),
        coalesce((p_profile->>'salesTaxRate')::numeric, 18.00),
        coalesce((p_profile->>'withholdingTaxRate')::numeric, 4.50),
        p_settings,
        now()
      )
      on conflict (tenant_id) do update
      set legal_name = excluded.legal_name,
          brand_name = excluded.brand_name,
          business_type = excluded.business_type,
          industry = excluded.industry,
          company_size = excluded.company_size,
          ntn = excluded.ntn,
          strn = excluded.strn,
          registration_number = excluded.registration_number,
          website = excluded.website,
          head_office_address = excluded.head_office_address,
          city = excluded.city,
          country = excluded.country,
          contact_email = excluded.contact_email,
          contact_phone = excluded.contact_phone,
          billing_address = excluded.billing_address,
          shipping_address = excluded.shipping_address,
          base_currency = excluded.base_currency,
          extra_currencies = excluded.extra_currencies,
          fiscal_year_start_month = excluded.fiscal_year_start_month,
          timezone = excluded.timezone,
          date_format = excluded.date_format,
          sales_tax_rate = excluded.sales_tax_rate,
          withholding_tax_rate = excluded.withholding_tax_rate,
          settings = excluded.settings,
          updated_at = now();

      -- 3. Upsert tenant subscription
      select id into v_pkg_id from public.packages where code = v_package_code;
      if v_pkg_id is null then
        select id into v_pkg_id from public.packages where code = 'free';
      end if;

      if v_pkg_id is not null then
        insert into public.tenant_subscriptions (
          tenant_id, package_id, status, billing_cycle,
          starts_at, current_period_starts_at, current_period_ends_at
        )
        values (
          v_tenant_id,
          v_pkg_id,
          'active',
          v_cycle,
          now(),
          now(),
          case when v_cycle = 'yearly' then now() + interval '1 year' else now() + interval '1 month' end
        )
        on conflict (tenant_id) do update
        set package_id = excluded.package_id,
            billing_cycle = excluded.billing_cycle,
            updated_at = now();
      end if;

      return true;
    end;
    $$;
  `);

  await grantToApp(
    knex,
    'execute',
    'function tenant_activate_onboarding(text, text, jsonb, jsonb)',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop table if exists tenant_subscriptions cascade;');
  await knex.raw('drop table if exists packages cascade;');
}
