# Work log

Newest entry on top. Every agent session ends with a short entry (use the `update-progress` skill). This lets Claude Code and Antigravity continue each other's work.

Format:
```
## YYYY-MM-DD | tool (Claude Code / Antigravity) | goal numbers
Done: ...
Next: ...
Blockers / questions: ...
```

---

## 2026-11-17 | Claude Code | goal 1
Done:
- Monorepo set up (pnpm workspaces + Turborepo) with apps api, web, admin, worker and packages ui, shared, permissions, db, config.
- API: `/health`, config checked at startup (refuses weak secrets in production), logger that hides passwords and tokens, one safe error handler, security headers.
- Web and admin: empty start page using the white/black design tokens from `packages/ui` (Tailwind v4). Both build.
- Worker: BullMQ skeleton that runs jobs by name. Database package: migration and seed commands (Knex).
- GitHub Actions CI (lint + test), ESLint + Prettier. Lint passes, all tests pass.
- Owner decided: no Docker for now. PostgreSQL runs directly on Windows (15 is already running on port 5432). Redis is optional; `pnpm dev` starts api, web and admin; the worker runs alone with `pnpm dev:worker`.
Next: owner creates the `salesnergy` database and a root `.env` with `DATABASE_URL`, then run `pnpm db:migrate` and start goal 2 (company data separation).
Blockers / questions:
- The local database and `.env` need the owner's Postgres password, so the agent did not create them. Migrations have not been run yet.
- `.env.example` is protected from agents. The owner should add: `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `API_PORT`, `LOG_LEVEL`, `WORKER_CONCURRENCY` (placeholders only).
- Nothing is committed yet. The repo was just created with `git init`.
