# Open decisions

Add a line when a doc is silent and you chose the simplest safe option, or when a human decision is needed. Mark resolved items.

| # | Question | Default used for now | Owner | Status |
|---|---|---|---|---|
| 1 | SMS provider and sender ID for verification codes | Console provider in development | Project owner | Open |
| 2 | Package names, limits and prices (what Free includes) | Example only in packages doc | Project owner / management | Open |
| 3 | Is Free forever or a time-limited trial? | Free forever | Management | Open |
| 4 | Query layer: Knex with pg (alternatives: Drizzle, Prisma) | Knex | Tech lead | Open: confirm with RLS spike |
| 5 | Hierarchy storage: closure table or ltree | Closure table | Tech lead | Open |
| 6 | Final fonts for the legacy look | Georgia-style serif, Arial-style sans (Gelasio, Arimo self-hosted) | Project owner | Open |
| 7 | Hosting provider and region | Single VPS with Docker | Management | Open |
| 8 | Tax and invoice formats confirmed by a tax consultant | Configurable tax data | Management | Open |
| 9 | "Messages" means internal chat only in Phase 1 | Internal chat only | Project owner | Assumed |
| 10 | Chat retention default and file sharing in chat | 1 year, allowed within quota | Project owner | Open |
| 11 | Tailwind v4 has no JS preset; how are tokens shared? | `packages/ui/src/tokens.css` (CSS variables) mapped in `theme.css` with `@theme inline`; apps import `@salesnergy/ui/theme.css` | Tech lead | Assumed |
| 12 | ESLint 10 is not supported by eslint-plugin-react | Plugin not used; ESLint 10 tracks JSX references itself; `dangerouslySetInnerHTML` banned with `no-restricted-syntax` | Tech lead | Assumed |
| 14 | Local development without Docker | PostgreSQL installed on Windows (this machine has 15 running on 5432; docs ask for 16+, 15 supports everything Goal 2 needs). Redis is optional until a feature uses it; worker runs separately with `pnpm dev:worker` | Project owner | Decided 2026-11-17 |
| 13 | How apps load `.env` locally | Node's built-in `--env-file-if-exists=../../.env` (no dotenv dependency) | Tech lead | Assumed |
