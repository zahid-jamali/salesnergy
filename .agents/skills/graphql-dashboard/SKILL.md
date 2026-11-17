---
name: graphql-dashboard
description: Add a read-only GraphQL dashboard query (widgets, summaries) with tenant, permission and scope checks and performance limits.
---
# GraphQL dashboard query

GraphQL is only for read-only dashboards. Everything else is REST.

1. Add the type and query in `apps/api/src/graphql/`. No mutations.
2. The resolver calls a service function, never raw SQL. The service runs inside `withTenant`, applies `requirePermission` and the visibility scope.
3. Use DataLoader for related lookups to avoid N+1.
4. Do not return fields the user may not see (cost, margin).
5. Respect depth and complexity limits. Keep result sizes bounded (top N, date ranges).
6. Introspection stays off in production.
7. Frontend: a dashboard widget that reads the query, shows loading and empty states, and is toggleable from the company UI config.
8. Tests: correct numbers, another tenant's data excluded, user scope respected, denied without permission.
