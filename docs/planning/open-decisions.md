# Open decisions

Add a line when a doc is silent and you chose the simplest safe option, or when a human decision is needed. Mark resolved items.

| # | Question | Default used for now | Owner | Status |
|---|---|---|---|---|
| 1 | SMS provider and sender ID for verification codes | Console provider in development | Project owner | Open |
| 2 | Package names, limits and prices (what Free includes) | Example only in packages doc | Project owner / management | Open |
| 3 | Is Free forever or a time-limited trial? | Free forever | Management | Open |
| 4 | Query layer: Knex with pg (alternatives: Drizzle, Prisma) | Knex. It runs plain SQL for RLS, policies and SECURITY DEFINER functions, and transactions work well with `withTenant`. Prisma and Drizzle add little for plain JavaScript and make per-transaction `set_config` harder | Tech lead | Decided 2026-11-17 (goal 2) |
| 5 | Hierarchy storage: closure table or ltree | Closure table | Tech lead | Open |
| 6 | Final fonts for the legacy look | Georgia-style serif, Arial-style sans (Gelasio, Arimo self-hosted) | Project owner | Open |
| 7 | Hosting provider and region | Single VPS with Docker | Management | Open |
| 8 | Tax and invoice formats confirmed by a tax consultant | Configurable tax data | Management | Open |
| 9 | "Messages" means internal chat only in Phase 1 | Internal chat only | Project owner | Assumed |
| 10 | Chat retention default and file sharing in chat | 1 year, allowed within quota | Project owner | Open |
| 11 | Tailwind v4 has no JS preset; how are tokens shared? | `packages/ui/src/tokens.css` (CSS variables) mapped in `theme.css` with `@theme inline`; apps import `@salesnergy/ui/theme.css` | Tech lead | Assumed |
| 12 | ESLint 10 is not supported by eslint-plugin-react | Plugin not used; ESLint 10 tracks JSX references itself; `dangerouslySetInnerHTML` banned with `no-restricted-syntax` | Tech lead | Assumed |
| 14 | Local development without Docker | PostgreSQL installed on Windows (this machine has 15 running on 5432; docs ask for 16+, 15 supports everything Goal 2 needs). Redis is optional until a feature uses it; worker runs separately with `pnpm dev:worker` | Project owner | Decided 2026-11-17 |
| 15 | How users log in and how unique emails are | Company code (4 chars, system-generated, look-alike characters 0/O/1/I/L not generated) + email or phone + password. Email and phone unique per company. The code identifies the company; it is not a secret, so rate limits and lockout (goal 3) still protect login | Project owner | Decided 2026-11-17 |
| 16 | Database roles | Three URLs: `DATABASE_ADMIN_URL` (superuser, only for `pnpm db:setup` and tests), `DATABASE_MIGRATION_URL` (owner role, BYPASSRLS, migrations and seeds only), `DATABASE_URL` (app role, NOBYPASSRLS, owns nothing). Migrations grant to the app role through the `salesnergy.app_role` database setting | Tech lead | Decided 2026-11-17 (goal 2) |
| 17 | Isolation tests without Testcontainers | Tests create a throw-away database and roles on the local Postgres (needs `DATABASE_ADMIN_URL` in `.env`); skipped locally if it is missing, required in CI (GitHub Actions Postgres service) | Project owner | Decided 2026-11-17 |
| 18 | Login must not reveal which part was wrong (goal 3) | `auth_find_login` returns no row for an unknown code or user. The login service must still run a dummy argon2 verify, rate-limit per IP and per code+identifier, and return one generic "wrong details" message | Tech lead | To do in goal 3 |
| 19 | Outgoing email provider | Google SMTP for now (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, STARTTLS, Google App Password in `SMTP_PASSWORD`). Owner will change the provider later; only `.env` changes | Project owner | Assumed, to be updated |
| 13 | How apps load `.env` locally | Node's built-in `--env-file-if-exists=../../.env` (no dotenv dependency) | Tech lead | Assumed |
