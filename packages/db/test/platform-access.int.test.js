// The platform role (Salesnergy team) must reach company data only through checked functions, never by
// reading company tables after setting the company context itself (fix of 2026-11-24).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, hasAdminUrl } from '../src/testing.js';

describe.skipIf(!hasAdminUrl)('platform role and company data (Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let tenantId;
  let supportId;
  let billingId;

  beforeAll(async () => {
    t = await createTestDatabase();
    [{ id: tenantId }] = await t
      .ownerDb('tenants')
      .insert({ code: 'PRBE', name: 'Probe Co' })
      .returning('id');
    await t.ownerDb('users').insert({
      tenant_id: tenantId,
      full_name: 'Victim',
      email: 'victim@probe.test',
      password_hash: '$argon2id$v=19$secret-hash-for-probe',
    });
    await t.ownerDb('company_profiles').insert({
      tenant_id: tenantId,
      legal_name: 'Probe Co Pvt Ltd',
      ntn: '1234567-8',
      settings: { bankDetails: 'secret account' },
    });
    const staff = (email, presets) => ({
      email,
      full_name: email,
      password_hash: 'x'.repeat(40),
      role: 'platform_manager',
      presets,
      two_factor_enabled_at: new Date(),
    });
    [{ id: supportId }, { id: billingId }] = await t
      .ownerDb('platform_users')
      .insert([
        staff('support@salesnergy.test', ['support']),
        staff('billing@salesnergy.test', ['billing']),
      ])
      .returning('id');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it.each([
    'users',
    'company_profiles',
    'tenant_subscriptions',
    'tenants',
    'tenant_support_grants',
    'tenant_files',
  ])('cannot read %s even after setting the company context itself', async (table) => {
    await expect(
      t.platformDb.transaction(async (trx) => {
        await trx.raw("select set_config('app.tenant_id', ?, true)", [tenantId]);
        return trx(table).select('*');
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it('company details for the admin portal hold no tax numbers, addresses or settings', async () => {
    const r = await t.platformDb.raw('select platform_get_tenant(?) as data', [tenantId]);
    const { profile, tenant } = r.rows[0].data;
    expect(tenant.code).toBe('PRBE');
    expect(profile.legal_name).toBe('Probe Co Pvt Ltd');
    expect(profile).not.toHaveProperty('ntn');
    expect(profile).not.toHaveProperty('settings');
    expect(JSON.stringify(r.rows[0].data)).not.toContain('secret');
  });

  it('support diagnostics still need the company consent', async () => {
    const diag = (actor) =>
      t.platformDb.raw('select platform_get_tenant_diagnostics(?, ?) as data', [tenantId, actor]);
    await expect(diag(supportId)).rejects.toThrow(/not granted by tenant/);
    await expect(diag(billingId)).rejects.toThrow(/support access preset/);
    await t.ownerDb('tenant_support_grants').insert({
      tenant_id: tenantId,
      reason: 'Help with setup',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    });
    const ok = await diag(supportId);
    expect(ok.rows[0].data.grant_active).toBe(true);
  });
});
