# Login, sessions and 2FA (company users)

Built in goal 3. Code: `apps/api/src/modules/auth/`, middleware `apps/api/src/middleware/authenticate.js`, tables in `packages/db/migrations/20261117000002_auth_sessions_audit.js`.

## Login
1. `POST /api/v1/auth/login` with company code + email or phone + password.
2. The account is found with `auth_find_login` (SECURITY DEFINER, works before the tenant is known).
3. Wrong code, wrong email/phone and wrong password all give the same `401 INVALID_LOGIN`, and take about the same time (a dummy argon2 check runs for unknown accounts).
4. If 2FA is on, the answer is `{ twoFactorRequired: true, challengeToken }` (5 minutes). The client then calls `POST /login/2fa` with a 6-digit code or a recovery code.

## Tokens
| Token | Where | Life | Notes |
|---|---|---|---|
| Access token (JWT, HS256, audience `company`) | `Authorization: Bearer` header, kept in memory by the web app | 15 min | `sub` user, `tid` tenant, `sid` login (session family). Checked against the `sessions` table on every request, so logout works at once |
| Refresh token (opaque) | `sn_rt` cookie: httpOnly, Secure, SameSite=Strict, path `/api/v1/auth` | 14 days without use, 30 days max | Rotated on every refresh. Using an old one again (after 10 s) ends the whole login and writes `auth.refresh_reuse_detected` to the audit log |
| 2FA challenge (JWT, audience `company-2fa`) | Response body | 5 min | Not accepted as an access token |
| Password reset (opaque) | Email link, in the URL fragment `#token=` | 30 min, single use | Fragment keeps it out of server logs |

Cookie endpoints (`/refresh`, `/logout`) also need the header `X-Requested-With: salesnergy` (CSRF protection).

## Limits and lockout
Stored in PostgreSQL (`auth_rate_limits`, keys are hashed). See `LIMITS` in `rate-limit.js`.

## Events in the audit log
`auth.login`, `auth.login_failed`, `auth.2fa_failed`, `auth.logout`, `auth.logout_all`, `auth.session_revoked`, `auth.refresh_reuse_detected`, `auth.password_changed`, `auth.password_reset_requested`, `auth.password_reset`, `auth.2fa_enabled`, `auth.2fa_disabled`.

## Web screens (apps/web)
`/login`, `/login/code` (2FA step), `/forgot-password`, `/reset-password` (reads `#token=` and removes it from the address bar), `/account/security`. The API client (`apps/web/src/lib/api.js`) keeps the access token in memory only and refreshes it once on a 401. Sign-in screens come before any company is known, so they do not use the company UI config.

## For later goals
- Platform users (goal 9) get audience `platform`; company tokens never work there.
- Signup (goal 5) creates users with `hashPassword` and the same password policy (`passwordProblem`).
- Admin "force logout" (goals 4 and 12) uses `revokeUserSessions`.
