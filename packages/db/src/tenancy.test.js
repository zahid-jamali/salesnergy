import { describe, expect, it, vi } from 'vitest';
import { getTenantContext, runInTenantContext, withTenant } from './tenancy.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

/** Minimal Knex stand-in that records raw calls made inside the transaction. */
function fakeDb() {
  const raw = vi.fn().mockResolvedValue(undefined);
  return { raw, transaction: (fn) => fn({ raw }) };
}

describe('runInTenantContext', () => {
  it('exposes the context only inside the callback', () => {
    expect(getTenantContext()).toBeUndefined();
    runInTenantContext({ tenantId: TENANT, userId: USER }, () => {
      expect(getTenantContext()).toEqual({ tenantId: TENANT, userId: USER });
    });
    expect(getTenantContext()).toBeUndefined();
  });

  it('keeps the context across awaits', async () => {
    await runInTenantContext({ tenantId: TENANT }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(getTenantContext()?.tenantId).toBe(TENANT);
    });
  });

  it('rejects a missing or malformed tenant id', () => {
    expect(() => runInTenantContext({}, () => {})).toThrow(/valid tenantId/);
    expect(() => runInTenantContext({ tenantId: "x' or 1=1" }, () => {})).toThrow(/valid tenantId/);
  });

  it('rejects a malformed user id', () => {
    expect(() => runInTenantContext({ tenantId: TENANT, userId: 'nope' }, () => {})).toThrow(
      /invalid userId/,
    );
  });

  it('cannot be changed from inside the callback', () => {
    runInTenantContext({ tenantId: TENANT }, () => {
      expect(() => {
        getTenantContext().tenantId = 'other';
      }).toThrow();
    });
  });
});

describe('withTenant', () => {
  it('fails without a tenant context', async () => {
    await expect(withTenant(fakeDb(), async () => 1)).rejects.toThrow(/without a tenant context/);
  });

  it('sets the tenant and user as bound parameters before running the callback', async () => {
    const db = fakeDb();
    const result = await runInTenantContext({ tenantId: TENANT, userId: USER }, () =>
      withTenant(db, async () => 'ok'),
    );
    expect(result).toBe('ok');
    expect(db.raw).toHaveBeenCalledWith(
      expect.stringContaining("set_config('app.tenant_id', ?, true)"),
      [TENANT, USER],
    );
  });
});
