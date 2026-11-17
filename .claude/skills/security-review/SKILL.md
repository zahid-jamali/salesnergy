---
name: security-review
description: Review changes for security problems before merge or release. Use for anything touching auth, permissions, tenants, billing, files, accounting, or before a release.
---
# Security review

Review the changed files against `docs/security/security-baseline.md`. Report findings as: severity, file and line, what is wrong, how to fix. Do not fix silently, list first.

Checklist:
- [ ] Tenant: tables have `tenant_id` and forced RLS; queries use `withTenant`; cross-tenant tests exist and pass.
- [ ] Every route/resolver/socket event has authentication, permission, scope, entitlement.
- [ ] `:id` routes check object visibility, not just login.
- [ ] Client-supplied `tenant_id`, `user_id`, role, price are never trusted.
- [ ] Input validated with Zod, unknown fields stripped, SQL parameterised.
- [ ] No secrets, tokens or personal data in code, logs, tests, fixtures.
- [ ] Passwords/OTP/tokens hashed, expiry and attempt limits in place.
- [ ] Rate limits on public and sensitive routes.
- [ ] Uploads validated (type sniffing, size, no SVG), stored outside web root, downloaded through authorised API.
- [ ] No `eval`, no unsafe HTML, no open redirect, CORS and cookies correct.
- [ ] Money: numeric type, idempotency, audit log, posted entries not edited.
- [ ] GraphQL: read-only, limits, no introspection in prod.
- [ ] New dependencies are free/open source and recorded.
- [ ] Nothing was disabled or weakened to make tests pass.

End with a verdict: Safe to merge, Fix first (list), or Needs human decision.
