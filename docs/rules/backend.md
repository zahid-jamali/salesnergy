# Backend rules (short)
Details: `docs/architecture/stack-and-structure.md`, `docs/architecture/api-rest-graphql.md`.
- JavaScript ESM, Node 22. JSDoc types on exported functions. Zod schemas in `schema.js` per module (shared ones in `packages/shared`).
- Layers: route > controller > service > repository. SQL only in repositories. Business rules and permission checks in services. Controllers stay thin.
- Cross-module calls go through the other module's service.
- Each route: `authenticate`, `requirePermission('module.resource.action')`, scope helper, `requireFeature('feature_key')` where relevant.
- Visibility: use the hierarchy helper `visibleUserIds(scope)` in every list query. Never filter scope in the frontend.
- Errors: throw typed `AppError(code, status, message)`. One error handler formats the response. No stack traces to clients.
- REST for everything. GraphQL is read-only and only for dashboards.
- Money and posting operations take an idempotency key and run in one transaction.
- Long work (PDF, import, export, email, SMS) goes to BullMQ jobs, never inside a request.
- Audit log for create, update, delete, login, permission change, payment verification, config change.
- Config only through the validated config module, never `process.env` scattered in code.
- Small functions, no dead code, clear names. Comments explain why, not what.
