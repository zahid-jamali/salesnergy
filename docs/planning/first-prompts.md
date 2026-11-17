# First prompts (copy and paste)

Use the same prompts in Claude Code or Antigravity. Open the repo root as the workspace. Run one prompt per session. After each, check the result and ask the agent to run `update-progress`.

## Prompt 1: Sprint 0, monorepo foundation (goal 1)
```
Read AGENTS.md, docs/architecture/stack-and-structure.md and docs/rules/*.md.
Task: create the Sprint 0 foundation for the Salesnergy monorepo.
- pnpm workspaces + Turborepo with the folders in the repo map (apps/api, apps/web, apps/admin, apps/worker, packages/ui, shared, permissions, db, config).
- Plain JavaScript ESM, Node 22, ESLint + Prettier, Vitest.
- docker-compose.yml with PostgreSQL 16, Redis and Mailpit.
- apps/api: Express app with /health, config module validated by Zod, structured logger, error handler.
- apps/web and apps/admin: Vite + React + Tailwind with an empty page that uses design tokens from packages/ui (white background, black text).
- apps/worker: BullMQ worker skeleton.
- Root scripts: dev, lint, test, db:migrate, db:seed, agents:sync.
- GitHub Actions CI for lint and test.
Plan first, then implement in small commits. Do not add features beyond this. Record new dependencies in docs/decisions/dependencies.md and update the Commands section of AGENTS.md. Finish with the update-progress skill.
```

## Prompt 2: Tenancy spike (goal 2)
```
Read AGENTS.md, docs/architecture/multi-tenancy-and-rls.md, docs/rules/tenancy.md and docs/rules/database.md.
Task: build the multi-tenancy core.
- Migrations for tenants and users with tenant_id, RLS enabled and forced, an app role without BYPASSRLS.
- withTenant(fn) helper using AsyncLocalStorage and set_config('app.tenant_id', id, true) inside a transaction.
- Auth lookup function for pre-tenant login lookups (SECURITY DEFINER, minimal fields).
- A cross-tenant isolation test harness using Testcontainers, with tests proving Tenant A cannot read or write Tenant B rows, and that missing tenant context returns nothing.
Decide Knex vs alternatives in a short note in docs/planning/open-decisions.md. Finish with update-progress.
```

## Next prompts
Continue in the order of `docs/planning/phase-1-goals.md`. For each goal use: "Read AGENTS.md and the docs listed for this area. Implement goal N using the project skills. Plan first. Finish with update-progress."
