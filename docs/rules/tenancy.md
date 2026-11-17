# Tenancy rules (short)
Full design: `docs/architecture/multi-tenancy-and-rls.md`.
- Every tenant table: `tenant_id uuid not null`, index starting with `tenant_id`, RLS enabled AND forced, policy on `app.tenant_id`.
- All tenant DB access goes through `withTenant(fn)` (transaction + `set_config('app.tenant_id', id, true)`). Never query tenant tables from the raw pool.
- The API database role has no BYPASSRLS and does not own tables.
- Unique constraints include `tenant_id`.
- Redis keys `t:{tenantId}:*`, socket rooms `t:{tenantId}:*`, file paths `{tenantId}/...`, job payloads carry `tenantId`.
- Every new table or endpoint ships with a cross-tenant test (skill: `tenant-isolation-test`).
