// Every migration must roll back cleanly and apply again (forward-only in production, but `down` must work).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, hasAdminUrl } from '../src/testing.js';

describe.skipIf(!hasAdminUrl)('migrations', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it('roll back to the goal 2 schema with a working password function, then forward again', async () => {
    await t.ownerDb.migrate.down();
    const [tenant] = await t
      .ownerDb('tenants')
      .insert({ code: 'RRRR', name: 'Rollback' })
      .returning('id');
    const [user] = await t
      .ownerDb('users')
      .insert({
        tenant_id: tenant.id,
        full_name: 'R',
        email: 'r@r.test',
        password_hash: 'x'.repeat(30),
      })
      .returning('id');
    // auth_set_password must not reference columns that the rollback removed.
    const ok = await t.ownerDb.transaction(async (trx) => {
      await trx.raw("select set_config('app.tenant_id', ?, true)", [tenant.id]);
      return (await trx.raw('select auth_set_password(?, ?) as ok', [user.id, 'y'.repeat(30)]))
        .rows[0].ok;
    });
    expect(ok).toBe(true);

    await t.ownerDb.migrate.rollback(undefined, true);
    expect((await t.ownerDb.raw("select to_regclass('public.users') as t")).rows[0].t).toBeNull();

    const [, applied] = await t.ownerDb.migrate.latest();
    expect(applied.length).toBeGreaterThanOrEqual(2);
  });
});
