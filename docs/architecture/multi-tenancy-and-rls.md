# Multi-tenancy and Row Level Security

Tenant = one company. A tenant must never see another tenant's data, files, chat, jobs, cache or search results.

## Database
- Every tenant table has `tenant_id uuid not null` and an index starting with `tenant_id`.
- `ALTER TABLE x ENABLE ROW LEVEL SECURITY; FORCE ROW LEVEL SECURITY;` with a policy using `current_setting('app.tenant_id')::uuid`.
- The API connects with a role that has **no BYPASSRLS** and is not the table owner. A separate, minimal role is used only for platform jobs and migrations.
- Unique constraints include `tenant_id` (for example `unique (tenant_id, code)`).
- IDs are UUIDs. Times are UTC `timestamptz`. Money is `numeric`.
- Document numbers come from per-tenant sequences inside the transaction.

### How it is built (goal 2)
- In migrations use `enableTenantRls(knex, table)` and `grantToApp(knex, privileges, target)` from `packages/db/src/migration-helpers.js`. The policy uses `nullif(current_setting('app.tenant_id', true), '')::uuid`, so a missing context matches no rows instead of erroring.
- Grant the app role only what it needs, per table. Example: `users` has no DELETE (soft delete) and no SELECT on `password_hash`.
- Foreign keys to tenant tables are composite, `(tenant_id, x_id) references x (tenant_id, id)`, so a row can never point into another company. Every tenant table needs `unique (tenant_id, id)`.
- Functions are not executable by PUBLIC. Grant EXECUTE to the app role explicitly.
- Never grant a company (tenant) table to the platform role: any role can set `app.tenant_id` itself, so the grant would open every company. Give the platform side a SECURITY DEFINER function that checks the platform user (and consent where needed).
- `withTenant(db, fn)` and `runInTenantContext({ tenantId, userId }, fn)` are exported by `@salesnergy/db`. Isolation tests live in `packages/db/test/` and use the harness in `harness.js`.

## Request flow
1. Auth middleware verifies the token and loads user and tenant.
2. Tenant-context middleware stores `tenantId` and `userId` in AsyncLocalStorage.
3. Each request runs its DB work in a transaction that starts with `SET LOCAL app.tenant_id = ...` (use `set_config('app.tenant_id', $1, true)`). Use one helper, `withTenant(fn)`, for all tenant queries. Direct pool queries on tenant tables are forbidden.
4. Login and OTP lookups happen before the tenant is known. Use a small `SECURITY DEFINER` function or a restricted auth role that returns only the fields needed.

## Everything else is tenant-scoped too
- Redis keys: `t:{tenantId}:...`
- Job payloads carry `tenantId`, and workers call `withTenant`.
- Files: `/storage/{tenantId}/yyyy/mm/{uuid}`; downloads only through an authorised API.
- WebSocket rooms: `t:{tenantId}:...`; verify membership on join and on every message.
- Search, exports, reports, GraphQL resolvers: always run inside `withTenant`.
- Logs include tenant id but never personal or financial data.

## Platform tables
Tables without `tenant_id` (plans, platform users, platform invoices) are reachable only through platform routes with platform auth. A tenant user token must be rejected there.

## Tests (required)
For every new tenant table and endpoint: a test that a user from Tenant A cannot read, update or delete Tenant B's record, and that a missing tenant context returns nothing. Use the `tenant-isolation-test` skill.
