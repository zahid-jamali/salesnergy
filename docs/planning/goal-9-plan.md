# Goal 9 plan: Salesnergy admin portal

Branch `feat/platform-admin`. Built in small, separately tested slices.

## Decisions already made
- First super user: created by a server command (`pnpm platform:create-superuser`), no public signup page.
- Platform permissions live in `PLATFORM_PERMISSIONS` (company roles can never hold them).
- Platform users must use 2FA (docs/product/roles-and-hierarchy.md).

## Slices
1. **Platform users and login** (done 2026-11-18)
   - Tables `platform_users` and `platform_sessions` (no `tenant_id`, no RLS; reachable only through platform routes).
   - Login with email + password + mandatory 2FA. Access token audience `platform`; a company token is refused on every platform route and the other way round (test both).
   - Same lockout, refresh rotation and audit rules as company login. Audit to `platform_audit_log`.
   - `pnpm platform:create-superuser` command.
2. **Platform database access** (done 2026-11-18: role `DATABASE_PLATFORM_URL`)
   - Separate least-privilege role or SECURITY DEFINER functions for cross-company reads; the company app role stays unable to call them (test).
3. **Platform managers and presets**
   - `super_user` (everything) and `platform_manager` with presets Support, Billing, Product. Billing and Product never see company business data.
4. **Payment review queue** (done 2026-11-18; moved here from goal 8)
   - Queue, approve, reject, need-more-info, duplicate reference and amount mismatch warnings, audited, guarded by `platform.payment.verify`.
5. **Tenants and packages**
   - List and search companies, suspend/reactivate, per-company overrides with a reason (audited). Create and edit packages; package codes no longer hardcoded (open decision 31).
6. **Admin web app** (`apps/admin`)
   - Login with 2FA setup, payment queue, companies, packages, platform users.
7. **Support access** to company data needs the company's consent, is time-limited and audited (may be split into its own goal if large).

## Tests to add
Platform vs company token separation, 2FA enforced, permission per preset, payment approval audited, company cannot reach any platform route or function, Billing/Product presets cannot read company business data.
