// @ts-check
// Goal 6: Company onboarding wizard state, company profile, and activation.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // 1. Saved wizard progress per tenant
  await knex.raw(`
    create table tenant_onboarding (
      tenant_id        uuid primary key references tenants (id) on delete cascade,
      current_step     int not null default 1 check (current_step between 1 and 10),
      completed_steps  int[] not null default '{}',
      step_data        jsonb not null default '{}',
      created_at       timestamptz not null default now(),
      updated_at       timestamptz not null default now()
    );
  `);
  await enableTenantRls(knex, 'tenant_onboarding', 'tenant_id');
  await grantToApp(knex, 'select, insert, update', 'table tenant_onboarding');

  // 2. Company profile (persists the business and tax details collected in the wizard)
  await knex.raw(`
    create table company_profiles (
      tenant_id                uuid primary key references tenants (id) on delete cascade,
      legal_name               text not null check (length(btrim(legal_name)) between 1 and 200),
      brand_name               text check (brand_name is null or length(btrim(brand_name)) between 1 and 200),
      business_type            text,
      industry                 text,
      company_size             text,
      ntn                      text,
      strn                     text,
      registration_number      text,
      website                  text,
      head_office_address      text,
      city                     text,
      country                  text not null default 'Pakistan',
      contact_email            text,
      contact_phone            text,
      billing_address          text,
      shipping_address         text,
      base_currency            text not null default 'PKR',
      extra_currencies         text[] not null default '{}',
      fiscal_year_start_month  int not null default 7 check (fiscal_year_start_month between 1 and 12),
      timezone                 text not null default 'Asia/Karachi',
      date_format              text not null default 'DD/MM/YYYY',
      sales_tax_rate           numeric(5,2) not null default 18.00,
      withholding_tax_rate     numeric(5,2) not null default 4.50,
      settings                 jsonb not null default '{}',
      created_at               timestamptz not null default now(),
      updated_at               timestamptz not null default now()
    );
  `);
  await enableTenantRls(knex, 'company_profiles', 'tenant_id');
  await grantToApp(knex, 'select, insert, update', 'table company_profiles');

  // 3. Activation function (transitions tenant from 'draft' to 'active' and saves company profile)
  await knex.raw(`
    create function tenant_activate_onboarding(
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
        p_brand_name,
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

      -- 3. Mark all steps completed in onboarding table
      insert into public.tenant_onboarding (tenant_id, current_step, completed_steps, updated_at)
      values (v_tenant_id, 10, array[1,2,3,4,5,6,7,8,9,10], now())
      on conflict (tenant_id) do update
      set current_step = 10,
          completed_steps = array[1,2,3,4,5,6,7,8,9,10],
          updated_at = now();

      return true;
    end;
    $$;
    revoke all on function tenant_activate_onboarding(text, text, jsonb, jsonb) from public;
  `);
  await grantToApp(
    knex,
    'execute',
    'function tenant_activate_onboarding(text, text, jsonb, jsonb)',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop function if exists tenant_activate_onboarding(text, text, jsonb, jsonb)');
  await knex.raw('drop table if exists company_profiles cascade');
  await knex.raw('drop table if exists tenant_onboarding cascade');
}
