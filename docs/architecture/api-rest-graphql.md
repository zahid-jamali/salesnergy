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

`GET /api/v1/public/pricing` is the anonymous, read-only catalogue for the marketing site. It returns active, public packages in PKR with decimal prices as strings and an explicit set of marketing fields. It uses the same package catalogue as company billing and does not return personal prices, private packages or tenant records. Responses are fresh per request and the existing IP limiter applies.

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

## Chat and notifications

The [Messaging OpenAPI spec](messaging.openapi.yaml) covers chats, channel membership, message history and the inbox. Chat attachments are private files uploaded with module `chat_attachment` and a conversation ID. A download requires the file to belong to a retained message in a conversation the signed-in user can read.

Socket.IO uses the company access token in the handshake and sends a content-free `messaging:changed` signal to the session's tenant-prefixed user room. REST remains the source of truth. The production reverse proxy must forward WebSocket upgrades on `/socket.io`. The single Phase 1 API server runs the chat retention loop. The loop checks storage and PostgreSQL every minute and retries failed batches.

## Financial retries

Send the same `Idempotency-Key` header when retrying a manual journal. The server scopes the key to the company and posting user. It returns the original journal for matching input and returns 409 if the input changed. Money transfers apply the same replay check to their existing `requestKey` field. Subscription payment submissions accept bank transfer details and validate the invoice and transfer reference together.
