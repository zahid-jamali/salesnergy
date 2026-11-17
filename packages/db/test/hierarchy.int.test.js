// Reporting lines (closure table), roles and departments: correctness and company separation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantContext, withTenant } from '../src/index.js';
import { createTestDatabase, hasAdminUrl } from '../src/testing.js';

describe.skipIf(!hasAdminUrl)('hierarchy and roles (Postgres)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let A;
  let B;
  const u = {};
  const asTenant = (tenantId, fn) =>
    runInTenantContext({ tenantId }, () => withTenant(t.appDb, fn));
  const pairs = async (tenantId) =>
    (
      await t
        .ownerDb('user_hierarchy')
        .where({ tenant_id: tenantId })
        .select('ancestor_id', 'descendant_id', 'depth')
    )
      .map((r) => `${name(r.ancestor_id)}>${name(r.descendant_id)}:${r.depth}`)
      .sort();
  const name = (id) => Object.keys(u).find((k) => u[k] === id);

  beforeAll(async () => {
    t = await createTestDatabase();
    [A, B] = (
      await t
        .ownerDb('tenants')
        .insert([
          { code: 'AAAA', name: 'Alpha' },
          { code: 'BBBB', name: 'Beta' },
        ])
        .returning('id')
    ).map((r) => r.id);
    // Insert through the app role, so the trigger runs exactly as it will in the API.
    const add = (tenantId, key, reportsTo) =>
      asTenant(tenantId, async (trx) => {
        const [row] = await trx('users')
          .insert({
            tenant_id: tenantId,
            full_name: key,
            email: `${key.toLowerCase()}@x.test`,
            password_hash: 'x'.repeat(30),
          })
          .returning('id');
        u[key] = row.id;
        if (reportsTo)
          await trx('users').where({ id: row.id }).update({ reports_to: u[reportsTo] });
      });
    await add(A, 'owner');
    await add(A, 'manager', 'owner');
    await add(A, 'director', 'manager');
    await add(A, 'exec', 'director');
    await add(A, 'exec2', 'director');
    await add(B, 'bOwner');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('keeps every ancestor of every user with the right depth', async () => {
    const p = await pairs(A);
    expect(p).toEqual(
      expect.arrayContaining([
        'owner>owner:0',
        'owner>manager:1',
        'owner>director:2',
        'owner>exec:3',
        'manager>exec:2',
        'director>exec:1',
        'director>exec2:1',
      ]),
    );
    expect(p).toHaveLength(5 + 4 + 3 + 2); // self rows + ancestors at each level
  });

  it('moves a whole team when its manager moves', async () => {
    await asTenant(A, (trx) =>
      trx('users').where({ id: u.director }).update({ reports_to: u.owner }),
    );
    const p = await pairs(A);
    expect(p).toContain('owner>director:1');
    expect(p).toContain('owner>exec:2');
    expect(p).not.toContain('manager>exec:2');
    expect(p).not.toContain('manager>director:1');
    // And back again.
    await asTenant(A, (trx) =>
      trx('users').where({ id: u.director }).update({ reports_to: u.manager }),
    );
    expect(await pairs(A)).toContain('manager>exec:2');
  });

  it('refuses a loop in the reporting line', async () => {
    await expect(
      asTenant(A, (trx) => trx('users').where({ id: u.manager }).update({ reports_to: u.exec })),
    ).rejects.toThrow(/loop/);
    await expect(
      asTenant(A, (trx) => trx('users').where({ id: u.exec }).update({ reports_to: u.exec })),
    ).rejects.toThrow(/users_not_own_manager/);
  });

  it('refuses a manager from another company', async () => {
    await expect(
      asTenant(A, (trx) => trx('users').where({ id: u.exec }).update({ reports_to: u.bOwner })),
    ).rejects.toThrow(/foreign key/);
  });

  it('lets the app read but never write the closure table', async () => {
    const rows = await asTenant(A, (trx) => trx('user_hierarchy').select('descendant_id'));
    expect(rows.length).toBeGreaterThan(0);
    await expect(
      asTenant(A, (trx) =>
        trx('user_hierarchy').insert({
          tenant_id: A,
          ancestor_id: u.exec,
          descendant_id: u.owner,
          depth: 1,
        }),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("keeps each company's reporting lines, roles and departments apart", async () => {
    await asTenant(B, async (trx) => {
      await trx('departments').insert({ tenant_id: B, name: 'Sales' });
      await trx('roles').insert({ tenant_id: B, name: 'Seller' });
    });
    await asTenant(A, (trx) => trx('departments').insert({ tenant_id: A, name: 'Sales' }));
    const seenByA = await asTenant(A, async (trx) => ({
      closure: await trx('user_hierarchy').pluck('tenant_id'),
      roles: await trx('roles').pluck('tenant_id'),
      departments: await trx('departments').pluck('tenant_id'),
    }));
    for (const ids of Object.values(seenByA)) expect(ids.every((id) => id === A)).toBe(true);
    await expect(
      asTenant(A, (trx) => trx('roles').insert({ tenant_id: B, name: 'Sneaky' })),
    ).rejects.toThrow(/row-level security/);
  });

  describe('owner role', () => {
    it('is created once per company by ensure_owner_role and only for the current company', async () => {
      const first = await asTenant(A, (trx) => trx.raw('select ensure_owner_role() as id'));
      const again = await asTenant(A, (trx) => trx.raw('select ensure_owner_role() as id'));
      expect(again.rows[0].id).toBe(first.rows[0].id);
      const owners = await t.ownerDb('roles').where({ is_owner: true });
      expect(owners).toHaveLength(1);
      expect(owners[0].tenant_id).toBe(A);
      await expect(t.appDb.raw('select ensure_owner_role()')).rejects.toThrow(/no company context/);
    });

    it('cannot be made or deleted by the app', async () => {
      await expect(
        asTenant(A, (trx) =>
          trx('roles').insert({ tenant_id: A, name: 'Fake owner', is_owner: true }),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asTenant(A, (trx) => trx('roles').where({ is_owner: true }).update({ is_owner: false })),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asTenant(A, (trx) => trx('roles').where({ is_owner: true }).del()),
      ).rejects.toThrow(/cannot be deleted/);
    });
  });

  it('two changes at the same moment cannot together create a loop', async () => {
    // exec and exec2 both report to director. One transaction puts exec under exec2, the other
    // exec2 under exec; each holds its transaction open so they overlap.
    const move = (who, boss) =>
      asTenant(A, async (trx) => {
        await trx('users').where({ id: u[who] }).update({ reports_to: u[boss] });
        await trx.raw('select pg_sleep(0.3)');
      });
    const results = await Promise.allSettled([move('exec', 'exec2'), move('exec2', 'exec')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(String(results.find((r) => r.status === 'rejected').reason)).toMatch(/loop/);

    // The closure table still matches the reporting lines exactly.
    const users = await t.ownerDb('users').where({ tenant_id: A }).select('id', 'reports_to');
    const expected = new Set();
    for (const user of users) {
      for (let cur = user, depth = 0; cur; depth += 1) {
        expected.add(`${cur.id}>${user.id}:${depth}`);
        cur = users.find((x) => x.id === cur.reports_to);
      }
    }
    const actual = await t.ownerDb('user_hierarchy').where({ tenant_id: A });
    expect(new Set(actual.map((r) => `${r.ancestor_id}>${r.descendant_id}:${r.depth}`))).toEqual(
      expected,
    );

    await asTenant(A, (trx) =>
      trx('users').whereIn('id', [u.exec, u.exec2]).update({ reports_to: u.director }),
    );
  });

  it('a level in use cannot be deleted', async () => {
    await asTenant(A, async (trx) => {
      const [lvl] = await trx('hierarchy_levels')
        .insert({ tenant_id: A, name: 'Top', rank: 1 })
        .returning('id');
      await trx('users').where({ id: u.owner }).update({ level_id: lvl.id });
    });
    await expect(asTenant(A, (trx) => trx('hierarchy_levels').del())).rejects.toThrow(
      /foreign key/,
    );
  });
});
