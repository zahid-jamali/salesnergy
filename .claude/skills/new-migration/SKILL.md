---
name: new-migration
description: Add a database migration for a new or changed table, with tenant_id, Row Level Security, indexes, constraints and a seed update if needed.
---
# New migration

1. Create a new timestamped file in `packages/db/migrations/`. Never edit an applied migration.
2. For a new tenant table include: `id uuid primary key`, `tenant_id uuid not null references tenants(id)`, `created_at`, `updated_at`, `created_by`, `deleted_at` (if records must be kept), `version int not null default 1` (if editable by several people).
3. Enable and force RLS and add the policy:
   - `ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;`
   - `ALTER TABLE <t> FORCE ROW LEVEL SECURITY;`
   - policy `USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (same)`.
4. Grant only needed privileges to the app role (no BYPASSRLS, not owner).
5. Indexes start with `tenant_id`. Unique constraints include `tenant_id`.
6. Money `numeric(18,2)`, times `timestamptz`, status columns with a CHECK constraint, foreign keys everywhere.
7. Naming: `customers` is the CRM account, `gl_accounts` is the ledger.
8. Update seeds if defaults are needed (idempotent).
9. Add or update the cross-tenant test (`tenant-isolation-test` skill).
10. Run `pnpm db:migrate` on a clean database and run tests.
