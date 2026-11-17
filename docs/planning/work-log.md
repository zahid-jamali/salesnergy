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

## 2026-11-17 | Claude Code | goal 2
Done:
- Company data separation built in the database: `tenants` and `users` tables with Row Level Security (forced), so one company can never read or change another company's data, even by mistake in code.
- Two database users: an "owner" for migrations and an "app" user for the API that cannot switch the protection off. `pnpm db:setup` creates both.
- Login lookup by company code + email/phone (`auth_find_login`) and a safe password change function (`auth_set_password`). 4-character company code generator.
- 35 isolation tests (company A cannot read, change, add, move or delete company B's data; nothing is visible without a company context) plus 18 unit tests. Security review done and its findings fixed.
- Also: Salesnergy logo added (`packages/ui/src/assets/logo.png` and `logo-mark.png`, cropped from the owner's `LOGO.jpeg`) and shown on the web and admin start pages, with a favicon. Email settings added to API config, defaulting to Google SMTP.
- Update: all 56 database tests pass on the real local Postgres, including the 35 company-separation tests. Goal 2 completed.
- `pnpm db:setup` now refuses to use or change a superuser (like `postgres`) as the app or owner user, and allows short passwords in development only (production needs 12+ characters).
Next: owner sets new users in `.env` (`salesnergy_owner` in `DATABASE_MIGRATION_URL`, `salesnergy_app` in `DATABASE_URL`), runs `pnpm db:setup` and `pnpm db:migrate` (this also finishes goal 1); then goal 3 (login and account security).
Blockers / questions:
- The local development database is not created yet because both URLs in `.env` use the `postgres` superuser.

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
