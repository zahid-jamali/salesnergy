// setupDatabase must never alter a superuser (it would strip the superuser's rights).
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { setupDatabase } from '../src/setup.js';
import { adminUrl, hasAdminUrl } from '../src/testing.js';

describe.skipIf(!hasAdminUrl)('setupDatabase safety', () => {
  it('refuses to use the admin superuser as the owner or app role', async () => {
    const admin = new URL(/** @type {string} */ (adminUrl));
    const asAdminUser = new URL(admin);
    asAdminUser.pathname = '/sn_never_created';
    const other = new URL(asAdminUser);
    other.username = 'sn_never_created_app';
    other.password = 'whatever-password';
    const platform = new URL(other);
    platform.username = 'sn_never_created_platform';

    await expect(
      setupDatabase({
        adminUrl: admin.toString(),
        ownerUrl: asAdminUser.toString(),
        appUrl: other.toString(),
        platformUrl: platform.toString(),
        strict: false,
      }),
    ).rejects.toThrow(/is a superuser/);

    // The superuser keeps its rights and nothing was created.
    const client = new pg.Client({ connectionString: admin.toString() });
    await client.connect();
    try {
      const r = await client.query('select rolsuper from pg_roles where rolname = current_user');
      expect(r.rows[0].rolsuper).toBe(true);
      const created = await client.query(
        "select count(*)::int as n from pg_roles where rolname = 'sn_never_created_app'",
      );
      expect(created.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });
});
