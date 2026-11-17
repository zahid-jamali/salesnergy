# Security baseline

Security is the reason customers trust Salesnergy. Treat every item below as required. When in doubt, choose the safer option and ask.

## Identity and sessions
- Passwords: argon2id, minimum length policy, no password hints, optional breached-password check.
- Access token short (15 min). Refresh token rotating, stored hashed, httpOnly + Secure + SameSite cookie, reuse detection revokes the session family.
- 2FA (TOTP) mandatory for platform users, recommended for owners. Recovery codes hashed.
- Rate limiting and lockout on login, OTP, password reset and signup (per account, per IP). CAPTCHA hook before SMS sends.
- OTP: hashed, single use, 10-minute expiry, 5 attempts, resend cooldown, hourly/daily caps, country allowlist for SMS.
- Session list, logout all, force logout by admin. Never reveal whether an email or phone exists in error messages.

## Access control
- Authentication, permission, data scope and entitlement checked on the server for every route, GraphQL resolver and socket event.
- Object-level checks always: fetching `/deals/:id` must verify the deal is visible to this user (RLS plus scope), not just that the user is logged in.
- Platform and company tokens are different audiences. A company token never works on platform routes.
- Impersonation needs consent or break-glass approval, is time-limited, shows a banner, and every action is audited.

## Tenant isolation
See `docs/architecture/multi-tenancy-and-rls.md`. Cross-tenant tests are release blockers.

## Input and output
- Validate everything with Zod at the edge. Strip unknown fields.
- Parameterised SQL only. Never build SQL by string concatenation.
- Escape output (React does by default). Never use `dangerouslySetInnerHTML` with user data. Sanitise rich text with a vetted sanitiser.
- No `eval`, `new Function`, or shell commands built from user input.
- Spreadsheet exports escape cells starting with `=`, `+`, `-`, `@`.
- Protect against SSRF if the server ever fetches a user-supplied URL (do not do this in Phase 1).

## Web protections
HTTPS only, HSTS, Helmet headers, strict CSP, CORS allow-list (no `*` with credentials), CSRF protection for cookie-based endpoints, secure cookies, rate limits on all public routes.

## Files
Whitelist types (png, jpg, webp, pdf, docx, xlsx, csv, txt). Check magic bytes, not just extension. No SVG uploads. Re-encode images and strip EXIF. Random file names. Store outside the web root. Download only via authorised API streaming. Size limits and per-tenant quota. Antivirus scan (ClamAV) recommended. Private payment proofs.

## Data protection
TLS everywhere. Encrypt database volume, file volume and backups. Daily backups of database and files, offsite copy, monthly restore test. Append-only audit log (who, what, when, old/new value, IP). Retention and deletion policy. No production data on developer machines. Staging uses anonymised data.

## Secrets and config
No secrets in the repo, logs, tests or screenshots. `.env` is git-ignored; `.env.example` has placeholders only. App refuses to boot in production with default or missing secrets. Rotate keys on suspicion.

## Logging and errors
Structured logs with request id and tenant id. Never log passwords, tokens, OTPs, full phone numbers, bank details or card-like data. Users see friendly errors, logs keep detail.

## GraphQL and Redis
Depth and complexity limits, introspection off in production, no mutations. Redis not exposed publicly, password protected, tenant-prefixed keys, TTL on everything cached.

## Dependencies and supply chain
Free and open-source only. Pin versions with the lockfile. Dependabot or similar, `pnpm audit` in CI, secret scanning, review new packages (maintenance, downloads, licence) before adding.

## Money and billing
Idempotency keys on payments and posting. Only `platform.payment.verify` can approve payments. Duplicate reference checks. Everything audited.

## Before every release
Run the `security-review` skill. Tenant isolation tests pass. Dependency audit clean of high issues. Permission matrix tests pass. Penetration test (or at least an independent review) before public launch.

## Common mistakes to avoid
- Returning a record by id without checking visibility.
- Trusting `tenant_id` or `user_id` sent by the client.
- Checking permission in the UI only.
- Using the pool directly instead of `withTenant`.
- Catching an error and returning success.
- Disabling a check "temporarily".
