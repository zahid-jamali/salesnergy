# Stack and structure

## Decided stack
| Area | Choice |
|---|---|
| Monorepo | pnpm workspaces + Turborepo |
| Language | JavaScript (ESM), Node 22 LTS. Types through JSDoc (`// @ts-check` in shared packages). Zod for runtime validation |
| API | Express. REST under `/api/v1`. GraphQL (read-only, dashboards) under `/graphql` using GraphQL Yoga + DataLoader |
| Web | React + Vite, React Router, TanStack Query, React Hook Form + Zod, Tailwind CSS |
| Database | PostgreSQL 16+, Row Level Security. Query layer: `pg` with Knex for migrations and queries (confirm in an early spike) |
| Cache, queue | Redis: rate limits, short-lived caches, token deny list, BullMQ jobs, Socket.IO adapter |
| Realtime | Socket.IO on the API server |
| Files | Local disk behind `StorageService` (S3 driver later) |
| PDF | Playwright (HTML to PDF) in the worker |
| Excel/CSV | exceljs, papaparse |
| Auth | argon2 (argon2id), JWT access token + rotating refresh token, TOTP 2FA |
| Tests | Vitest, Supertest, Testcontainers (Postgres, Redis), Playwright |
| Lint/format | ESLint, Prettier |
| Docs | OpenAPI for REST |

Every library must be free and open source. Record additions in `docs/decisions/dependencies.md`.

## Layout
```
apps/api/src
  modules/<name>/   routes.js, controller.js, service.js, repository.js, schema.js, permissions.js, *.test.js
  middleware/       auth, tenant-context, permission, entitlement, rate-limit, error-handler
  graphql/          schema + resolvers for dashboards only
  realtime/         socket gateway
  lib/              logger, config, storage, mailer, sms
apps/web/src        features/<name>/, components/, routes/, lib/
apps/admin/src      same style as web (platform portal)
apps/worker/src     jobs/<name>.js
packages/ui         components, tokens (CSS variables), Tailwind preset
packages/shared     Zod schemas, constants
packages/permissions  permission keys, role templates
packages/db         migrations/, seeds/, helpers
```
Module boundaries: auth, verification, onboarding, billing, entitlements, tenancy, rbac, hierarchy, ui-config, sales, ops, finance, reports, files, jobs, audit, desk, chat.

## Layering
route > controller (parse, call service) > service (business rules, permissions, transactions) > repository (SQL only). Controllers never contain SQL. Repositories never contain business rules. Cross-module calls go through the other module's service, never its repository.

## Environments
local (PostgreSQL installed directly on the developer machine, no Docker; Redis and a mail catcher added when a feature needs them), dev, staging, prod. Phase 1 runs on one server with Docker, nginx, HTTPS. Backups for database and files are mandatory.

## Config
All configuration from environment variables validated at startup by one Zod schema in `apps/api/src/lib/config.js`. The app must refuse to start with missing or weak production secrets.
