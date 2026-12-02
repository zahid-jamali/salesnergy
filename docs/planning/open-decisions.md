# Open decisions

Add a line when a doc is silent and you chose the simplest safe option, or when a human decision is needed. Mark resolved items.

| # | Question | Default used for now | Owner | Status |
|---|---|---|---|---|
| 1 | SMS provider and sender ID for verification codes | Console provider in development | Project owner | Open |
| 2 | Package names, limits and prices (what Free includes) | Example only in packages doc | Project owner / management | Open |
| 3 | Is Free forever or a time-limited trial? | Free forever | Management | Open |
| 4 | Query layer: Knex with pg (alternatives: Drizzle, Prisma) | Knex. It runs plain SQL for RLS, policies and SECURITY DEFINER functions, and transactions work well with `withTenant`. Prisma and Drizzle add little for plain JavaScript and make per-transaction `set_config` harder | Tech lead | Decided 2026-11-17 (goal 2) |
| 5 | Hierarchy storage: closure table or ltree | Closure table `user_hierarchy`, kept correct by a database trigger on `users.reports_to` | Tech lead | Decided 2026-11-17 (goal 4) |
| 6 | Final fonts for the legacy look | Georgia-style serif, Arial-style sans (Gelasio, Arimo self-hosted) | Project owner | Open |
| 7 | Hosting provider and region | Single VPS with Docker | Management | Open |
| 8 | Tax and invoice formats confirmed by a tax consultant | Configurable tax data | Management | Open |
| 9 | "Messages" means internal chat only in Phase 1 | Internal chat only | Project owner | Assumed |
| 10 | Chat retention default and file sharing in chat | 1 year, allowed within quota | Project owner | Open |
| 11 | Tailwind v4 has no JS preset; how are tokens shared? | `packages/ui/src/tokens.css` (CSS variables) mapped in `theme.css` with `@theme inline`; apps import `@salesnergy/ui/theme.css` | Tech lead | Assumed |
| 12 | ESLint 10 is not supported by eslint-plugin-react | Plugin not used; ESLint 10 tracks JSX references itself; `dangerouslySetInnerHTML` banned with `no-restricted-syntax` | Tech lead | Assumed |
| 14 | Local development without Docker | PostgreSQL installed on Windows. This machine serves PostgreSQL 14 on port 5432 (15 is also installed on another port). Migrations must run on 14+; production should use 16+. Redis is optional until a feature uses it; worker runs separately with `pnpm dev:worker` | Project owner | Decided 2026-11-17 |
| 15 | How users log in and how unique emails are | Company code (4 chars, system-generated, look-alike characters 0/O/1/I/L not generated) + email or phone + password. Email and phone unique per company. The code identifies the company; it is not a secret, so rate limits and lockout (goal 3) still protect login | Project owner | Decided 2026-11-17 |
| 16 | Database roles | Three URLs: `DATABASE_ADMIN_URL` (superuser, only for `pnpm db:setup` and tests), `DATABASE_MIGRATION_URL` (owner role, BYPASSRLS, migrations and seeds only), `DATABASE_URL` (app role, NOBYPASSRLS, owns nothing). Migrations grant to the app role through the `salesnergy.app_role` database setting | Tech lead | Decided 2026-11-17 (goal 2) |
| 17 | Isolation tests without Testcontainers | Tests create a throw-away database and roles on the local Postgres (needs `DATABASE_ADMIN_URL` in `.env`); skipped locally if it is missing, required in CI (GitHub Actions Postgres service) | Project owner | Decided 2026-11-17 |
| 18 | Login must not reveal which part was wrong (goal 3) | `auth_find_login` returns no row for an unknown code or user. The login service must still run a dummy argon2 verify, rate-limit per IP and per code+identifier, and return one generic "wrong details" message | Tech lead | To do in goal 3 |
| 19 | Outgoing email provider | Google SMTP for now (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, STARTTLS, Google App Password in `SMTP_PASSWORD`). Owner will change the provider later; only `.env` changes | Project owner | Assumed, to be updated |
| 20 | Where login counters and lockouts live | PostgreSQL (`auth_rate_limits` + functions), works across pm2 processes. Move to Redis only if load needs it | Project owner | Decided 2026-11-17 |
| 21 | Password reset channel | Email only (link valid 30 minutes, single use). Phone/SMS reset waits for the SMS provider (#1) | Project owner | Decided 2026-11-17 |
| 22 | Platform (Salesnergy team) login | Built in goal 9 on the same pieces with its own token audience `platform` and mandatory 2FA | Project owner | Decided 2026-11-17 |
| 23 | Emails are sent inside the API process, not through a queue | Without Redis there is no BullMQ queue yet. Reset emails are sent right after the response; a failure is logged. Move to a worker job when Redis is added | Tech lead | Assumed |
| 24 | Password and session rules | Password 10 to 128 characters, not a common password, not containing own name/email/company code. Access token 15 min. Login lasts up to 30 days, 14 days without use. Lockout: 5 wrong passwords or 2FA codes in 15 min locks for 15 min; 100 login tries per IP per 15 min (offices and mobile networks share IPs). Tries are counted before the password is checked | Tech lead | Assumed, owner may adjust |
| 25 | Force logout by company admin | Service function `revokeUserSessions` exists; deactivating a person on the Team page (goal 12) ends all their logins | Tech lead | Done 2026-11-26 |
| 26 | Departments | Company-defined list, starting with Sales, Operations, Finance. A person is in at most one department. Deleting a department keeps its people, without a department | Project owner | Decided 2026-11-17 |
| 27 | Who may change reporting lines | Only people whose every scoped permission is company-wide (owner, Company Manager by default), so nobody widens their own team. Revisit if managers must reorganise their own teams | Tech lead | Assumed |
| 28 | Goal 4 screens | Engine and API only; roles/hierarchy screens in goal 6 (wizard step 7) and goal 12 (users and teams) | Project owner | Decided 2026-11-17 |
| 29 | Platform permissions | `platform.*` keys live in `PLATFORM_PERMISSIONS`, separate from the company catalog, so no company role can hold them. Platform users get them only through the platform login (goal 9) | Tech lead | Decided 2026-11-18 |
| 30 | Package chosen in the setup wizard | Saved as `company_profiles.settings.requestedPackage`; the company starts on Free and a paid package activates only after an approved payment | Tech lead | Decided 2026-11-18 (follows packages-and-billing.md rule 7) |
| 31 | Package codes in billing schema | `packageCodeSchema` still lists free/starter/growth/enterprise; the docs say packages are not hardcoded. Change to "any active package code" when the admin portal can create packages (goal 9) | Tech lead | To do in goal 9 |
| 32 | Platform database access | Third database role `DATABASE_PLATFORM_URL` (NOBYPASSRLS, owns nothing). It can only run the platform functions migrations grant to it (payment queue and review) and write the platform audit log. The company app role can run none of them | Tech lead | Decided 2026-11-18 (goal 9) |
| 33 | Platform role and company tables | The platform role has no direct access to company tables (any role can set app.tenant_id, so a table grant means every company). Company data reaches the admin side only through SECURITY DEFINER functions that check the platform user and, for support, the company's consent | Tech lead | Decided 2026-11-24 |
| 34 | Adding people | By email invitation only (link 7 days, single use, person picks own password). Open invitations take a seat until accepted or cancelled. Max 30 invitation emails per hour per sender, 3 re-sends per hour per person | Tech lead | Assumed 2026-11-26 (goal 12) |
| 35 | Changing someone else's email or mobile | Only people with company-wide access (owner, Company Manager). Team managers can rename their people but not move their sign-in address, so they cannot take over a member's login. The new address must be verified again | Tech lead | Assumed 2026-11-26, owner may adjust |
| 36 | Suspended company and users | Can view the team and deactivate people, but cannot invite, edit or reactivate until renewed | Tech lead | Assumed 2026-11-26 |
| 13 | How apps load `.env` locally | Node's built-in `--env-file-if-exists=../../.env` (no dotenv dependency) | Tech lead | Assumed |
