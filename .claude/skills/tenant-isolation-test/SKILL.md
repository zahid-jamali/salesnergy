---
name: tenant-isolation-test
description: Write cross-tenant isolation tests for a new table, endpoint, job, file route or socket event.
---
# Tenant isolation test

For every new table, endpoint, job, file route or socket event write tests that use two tenants (A and B), each with its own users:

1. Create a record in A. As a user in B: GET by id returns 404 (not 403 with data), list does not include it, PATCH and DELETE fail, search and export exclude it.
2. With no tenant context set, queries return zero rows (RLS).
3. Insert with a wrong `tenant_id` is rejected by `WITH CHECK`.
4. Files: B cannot download A's file by id or path guessing.
5. Redis and jobs: keys and payloads are tenant-prefixed, and a job for A never reads B.
6. Sockets: B cannot join or read A's rooms.
7. Platform routes reject company tokens and the reverse.

Use Testcontainers with a real Postgres that has the app role without BYPASSRLS. A failing isolation test blocks the work. Never skip it.
