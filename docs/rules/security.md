# Security rules (short)
Full list: `docs/security/security-baseline.md`.
- Never trust the client for `tenant_id`, `user_id`, role or price. Take them from the verified session.
- Every route declares authentication, permission key, data scope, entitlement. No route without them.
- Check object access (visibility) on every `:id` route, not just login.
- Validate input with Zod. Strip unknown fields. Parameterised SQL only.
- No secrets in code, logs, tests, screenshots or commits.
- Never log passwords, tokens, OTPs, bank details.
- No `eval`, no `dangerouslySetInnerHTML` with user data, no SVG uploads.
- Files only through `StorageService` and authorised download routes.
- Never disable or weaken a security check, rate limit, RLS policy or test to make something pass. Stop and ask.
- Platform routes and company routes use different token audiences.
- New dependency: free/open source, maintained, recorded in `docs/decisions/dependencies.md`.
