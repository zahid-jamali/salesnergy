---
name: add-permission
description: Add a new permission key with default role scopes, server guard, UI visibility and tests. Use whenever a feature needs access control.
---
# Add a permission

1. Name it `module.resource.action` (example `sales.quotation.approve`). Add it to `packages/permissions`.
2. Set the default scope per default role (`own`, `direct`, `team`, `department`, `all`, or none). See the role table in `docs/product/roles-and-hierarchy.md`. Never write logic against role names, only permissions.
3. If a field is sensitive (cost, margin, bank details), add a field-level permission too.
4. Guard every route or resolver with `requirePermission(key)` and apply the scope helper in list queries.
5. Package-gated features also need `requireFeature(flag)`.
6. UI: show or hide the control from the user's permission list. The server remains the real check.
7. Tests: allowed role, denied role, each scope, field hidden when not permitted.
8. If the permission has an approval limit, store the limit per role in settings.
9. Update the permission matrix test and `docs/product/roles-and-hierarchy.md` if a default changed.
