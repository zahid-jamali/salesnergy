---
name: new-module
description: Create a new backend module in apps/api with routes, service, repository, validation, permissions and tests, following project layering and tenant rules.
---
# New API module

Inputs: module name, resources, permission keys.

1. Create `apps/api/src/modules/<name>/` with: `routes.js`, `controller.js`, `service.js`, `repository.js`, `schema.js`, `permissions.js`, `<name>.test.js`.
2. `schema.js`: Zod schemas for params, query, body. Strip unknown fields.
3. `routes.js`: each route declares `authenticate`, `requirePermission('module.resource.action')`, `requireFeature(...)` if package-gated, and validation.
4. `controller.js`: parse input, call service, shape the response (`{ data, meta }`). No SQL.
5. `service.js`: business rules, permission scope via `visibleUserIds(scope)`, transactions, audit log entries, idempotency where money is involved.
6. `repository.js`: SQL only, always inside `withTenant`. Parameterised queries. Every list query applies the visibility scope and pagination.
7. `permissions.js`: export the permission keys. Register them in `packages/permissions` and run the `add-permission` skill.
8. If new tables are needed, run the `new-migration` skill first.
9. Tests: happy path, 403 without permission, 404 or empty for another tenant (run the `tenant-isolation-test` skill), validation errors, scope (own vs team vs all).
10. Add the routes to the OpenAPI spec. Run `pnpm lint` and `pnpm test`.
11. Finish with `update-progress`.

Do not call another module's repository. Call its service.
