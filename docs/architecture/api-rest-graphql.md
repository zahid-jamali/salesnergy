# API standards (REST and GraphQL)

## REST (default for everything)
- Base `/api/v1`, JSON, plural nouns: `/customers`, `/deals/:id/quotations`.
- Validate params, query and body with Zod. Unknown fields are stripped (prevents mass assignment).
- Pagination: `?page=1&limit=25` (max 100) and `?sort=-created_at`. Response: `{ data, meta: { page, limit, total } }`.
- Errors: `{ error: { code, message, details? } }` with correct HTTP status. Messages are plain language for users and never leak stack traces or SQL.
- Mutations that can be retried (payments, posting) accept an `Idempotency-Key` header.
- Concurrent edits: `version` field with optimistic locking, return 409 on conflict.
- Every route declares: authentication, permission key, data scope, entitlement/feature. Missing declaration fails lint or a test.
- OpenAPI spec generated or maintained for all routes.

## GraphQL (dashboards only)
- Read-only. No mutations. Only for dashboard and report summary queries that join many sources.
- Same auth, tenant context, permission and scope checks as REST. Resolvers call services, never raw SQL.
- Use DataLoader to avoid N+1 queries.
- Limits: query depth, complexity, and result size. Disable introspection and the playground in production. Persisted or allow-listed queries preferred.
- Do not expose internal ids that REST does not expose. Do not return fields the user lacks permission for (cost, margin).

## WebSocket (Socket.IO)
Authenticate on connect, join only tenant-prefixed rooms the user belongs to, validate every event payload with Zod, rate limit messages.

## Files
Upload and download only through API endpoints. See `docs/rules/security.md`.

## My Desk

The [My Desk OpenAPI spec](desk.openapi.yaml) covers personal entries, announcements, company holidays and the calendar agenda. Shared files use the existing `/files` API with module `desk_shared` and company visibility. The files service applies `deskFiles` on upload, list, metadata, download and deletion, in addition to the existing file permissions.
