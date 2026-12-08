# Salesnergy: Agent Instructions

Salesnergy is a multi-tenant SaaS (CRM + Operations + Finance) for Pakistani SMEs, starting with IT resellers and system integrators.
These instructions apply to every AI agent working in this repo (Claude Code, Antigravity/Gemini, or any other). Read this file fully before every task.

## Non-negotiables
1. **Security first.** Customers trust us with business and accounting data. Never weaken a security control to make something work or a test pass. See `docs/rules/security.md`.
2. **Tenant isolation.** Every company's data is separate. Every tenant table has `tenant_id` and PostgreSQL Row Level Security. See `docs/rules/tenancy.md`.
3. **Simplicity.** A non-technical user must use every screen without training. Fewer fields, plain words, one clear action per screen. See `docs/rules/frontend-ui.md`.
4. **Server decides access.** Every endpoint checks login, permission, data scope and package entitlement on the server. Hiding a button is never enough.
5. **Money is exact.** PostgreSQL `numeric`, never JavaScript floats. Posted accounting entries are reversed, never edited. See `docs/rules/money-accounting.md`.
6. **Free and open source only** for libraries and tools. Check the licence. Record every new dependency in `docs/decisions/dependencies.md`.
7. **Ask before guessing** when the task touches security, permissions, money, accounting or tenant data and the docs do not answer it.
8. **Stay in scope.** We are building Phase 1 only. Do not build email/WhatsApp, AI agents, mobile app, LMS, forum, SEO website unless the user says so.

## Stack (decided)
Monorepo (pnpm workspaces + Turborepo), plain **JavaScript (ESM, Node 22 LTS)** with JSDoc types and Zod validation, **Express** API, **React + Vite**, **Tailwind CSS**, **PostgreSQL**, **Redis**, local file storage behind a `StorageService`.
REST for everything. **GraphQL only for read-only dashboards.** Details: `docs/architecture/stack-and-structure.md`.

## Repo map
```
apps/api        Express API (REST + GraphQL dashboards + WebSocket)
apps/web        Company portal (React)
apps/admin      Salesnergy platform admin portal (React)
apps/website    Public marketing website (Next.js)
apps/worker     Background jobs (BullMQ)
packages/ui         Shared components + design tokens
packages/shared     Zod schemas and shared constants
packages/permissions  Permission keys + role templates
packages/db         Migrations, seeds, DB helpers
packages/config     ESLint, Prettier, shared config
docs/           Product, architecture, rules, planning (the source of truth)
.agents/        Antigravity rules + skills (source). Copied to .claude/ by scripts/sync-agent-files.mjs
```

## Commands
Keep this list correct when scripts change.
Local setup has no Docker. PostgreSQL runs as a normal Windows install (port 5432). Background imports and exports require Redis and a running worker.
- `pnpm install`: install all workspaces
- `pnpm dev`: run api (4000), web (5173), admin (5174) and the website (5175) together. Reads the root `.env`
- `pnpm --filter @salesnergy/website dev`: run the marketing website on port 5175. Live pricing needs the existing API.
- `pnpm dev:worker`: run the background worker. For import and export set `REDIS_URL` and the app-role `DATABASE_URL`. If you set `STORAGE_PATH`, use the same absolute path for the API and worker.
- `pnpm lint`: ESLint + Prettier check · `pnpm format`: apply Prettier
- `pnpm test`: Vitest in every workspace (through Turborepo)
- `node --test scripts/ops.test.mjs`: backup and monitoring unit tests. The [operations runbook](docs/operations/phase-1-launch.md) covers the synthetic PostgreSQL and restic restore test.
- `pnpm db:setup`: one-time (safe to repeat) creation of the database and its three roles: owner (migrations), app (company API) and platform (Salesnergy team work such as payment review). Needs `DATABASE_ADMIN_URL`, `DATABASE_MIGRATION_URL`, `DATABASE_URL`, `DATABASE_PLATFORM_URL`
- `pnpm db:migrate` / `pnpm db:seed`: Knex migrations and seeds from `packages/db`, run as the owner role (`DATABASE_MIGRATION_URL`)
- `pnpm platform:create-superuser`: create a Salesnergy super user on the server, with two-step sign-in (asks name, email, password and a code from the authenticator app; needs `DATABASE_MIGRATION_URL` and `JWT_ACCESS_SECRET`, plus `TWO_FACTOR_ENCRYPTION_KEY` in production)
- `pnpm agents:sync`: copy `.agents/skills` to `.claude/skills`

## Where to look (read before working on that area)
| Working on | Read first |
|---|---|
| Anything | `docs/product/overview.md`, `docs/planning/phase-1-goals.md` |
| Signup, company wizard | `docs/product/company-onboarding.md` |
| Login, sessions, 2FA, password reset | `docs/architecture/auth-and-sessions.md` |
| Users, roles, hierarchy, visibility | `docs/product/roles-and-hierarchy.md` |
| Packages, billing | `docs/product/packages-and-billing.md` |
| Sales, quotations, targets | `docs/product/sales-and-quotations.md` |
| Company UI settings | `docs/product/company-ui-settings.md` |
| Company settings, document numbers | `docs/planning/goal-11-plan.md` (number series: call `next_document_number(doc_type)` inside the transaction that saves the document) |
| Folder layout, libraries | `docs/architecture/stack-and-structure.md` |
| Database, RLS | `docs/architecture/multi-tenancy-and-rls.md` |
| REST and GraphQL | `docs/architecture/api-rest-graphql.md` |
| Any UI | `docs/design/ui-guidelines.md` |
| Security review | `docs/security/security-baseline.md` |
Short coding rules are in `docs/rules/` (security, tenancy, backend, database, frontend-ui, money-accounting, testing-git).

## How to work
1. Read the goal in `docs/planning/phase-1-goals.md` and the docs above. Do not invent requirements. If a doc is silent, pick the simplest safe option and write it in `docs/planning/open-decisions.md`.
2. For anything larger than a small fix, write a short plan first (files to touch, tests to add), then implement in small steps.
3. Keep changes small and focused. Do not refactor unrelated code. Do not rename or move files unless the task needs it.
4. Write tests with the code. Run lint and tests before saying a task is done.
5. Never fake results. If you could not run something, say so.
6. Never commit secrets. Use `.env` (ignored) and update `.env.example` with placeholders only.
7. When a session ends, run the `update-progress` skill: update goal status and add a short note to `docs/planning/work-log.md`. The project owner reads this to report progress to management.

## Definition of done
Works, has tests, passes lint, respects tenant isolation and permissions, matches `docs/design/ui-guidelines.md`, docs updated, progress file updated.

## Git
Branch `feat/<area>-<name>`, `fix/<name>`, `chore/<name>`. Conventional Commits (`feat(sales): add quotation totals engine`). One logical change per commit. Details: `docs/rules/testing-git.md`.
