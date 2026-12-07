import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, hasAdminUrl } from '../src/testing.js';

const tenantTables = `
  select c.oid, c.relname, c.relowner, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and c.relname <> 'platform_audit_log'
    and exists (
      select from pg_attribute a
      where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
    )
`;

describe.skipIf(!hasAdminUrl)('Goal 25 database security inventory', () => {
  let t;

  beforeAll(async () => {
    t = await createTestDatabase();
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('requires and forces row-level security on company tables', async () => {
    const { rows } = await t.ownerDb.raw(tenantTables);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ relname: 'billing_invoices' }),
        expect.objectContaining({ relname: 'payment_submissions' }),
        expect.objectContaining({ relname: 'journal_entries' }),
      ]),
    );
    expect(rows.filter((table) => !table.relrowsecurity || !table.relforcerowsecurity)).toEqual([]);
  });

  it('keeps application and platform runtime roles separate from company table ownership', async () => {
    const roles = [t.appRole, t.platformRole];
    const { rows } = await t.ownerDb.raw(
      `select r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole,
         exists (select from (${tenantTables}) t where t.relowner = r.oid) as owns_tenant_table
       from pg_roles r where r.rolname = any(?::text[]) order by r.rolname`,
      [roles],
    );
    expect(rows).toHaveLength(roles.length);
    for (const role of rows) {
      expect(role).toMatchObject({
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        owns_tenant_table: false,
      });
    }
    const direct = await t.ownerDb.raw(
      `select t.relname from (${tenantTables}) t
       where has_any_column_privilege(?, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(?, t.oid, 'DELETE,TRUNCATE,TRIGGER')`,
      [t.platformRole, t.platformRole],
    );
    expect(direct.rows).toEqual([]);
  });

  it('enforces billing reference scope and reserves review fields for platform decisions', async () => {
    const {
      rows: [row],
    } = await t.ownerDb.raw(
      `select has_column_privilege(?, 'payment_submissions', 'status', 'INSERT') as payment_status,
        has_column_privilege(?, 'payment_submissions', 'reviewed_by_platform_id', 'INSERT') as reviewer,
        has_column_privilege(?, 'billing_invoices', 'paid_at', 'INSERT') as paid_at,
        has_function_privilege(?, 'platform_check_tx_ref(text)', 'EXECUTE') as global_lookup`,
      Array(4).fill(t.appRole),
    );
    expect(row).toEqual({
      payment_status: false,
      reviewer: false,
      paid_at: false,
      global_lookup: false,
    });
    const { rows } = await t.ownerDb.raw(
      `select conname from pg_constraint where convalidated and contype = 'f'
        and conname = any(?::text[]) order by conname`,
      [
        [
          'deal_activity_file_tenant_fkey',
          'deal_contact_tenant_fkey',
          'file_uploader_tenant_fkey',
          'payment_invoice_tenant_fkey',
          'payment_legacy_reviewer_tenant_fkey',
          'support_grantor_tenant_fkey',
        ],
      ],
    );
    expect(rows).toHaveLength(6);
  });
});
