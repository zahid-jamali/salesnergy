# Roles, hierarchy and visibility

Two separate ideas. Keep them separate in code.

- **Role** = what a user can DO (permissions).
- **Position in the hierarchy** = whose data a user can SEE (who reports to whom).

## Platform side (Salesnergy team)
- `super_user`: 100% control of everything.
- `platform_manager`: only what the super user grants through permission presets: Support, Billing, Product (more can be made). Billing and Product managers do not see client business data. Support access to tenant data needs the company's consent and is audited.
- Platform users must use 2FA.

## Company side: flexible hierarchy
Default template (the company can change all of it):
Owner > Company Manager > Sales Director > Sales Manager > Sales Executive.
Operations and Finance are functional teams (Operations Manager/Executive, Finance Manager, Accountant), plus Auditor (read-only).

Every company is different, so:
- A company defines its own **levels** (names and order). Levels can be renamed, added, removed, reordered through a simple screen. Defaults are only a starting template.
- Each user has one `reports_to` user (one tree). Skipping levels is allowed (an executive can report straight to a director). A user may lead a team without a special role.
- Exactly one top level per company (owner). A company must always have at least one active owner.
- Moving a user to another manager re-parents their whole subtree. Old sales credit (targets) stays with the old team via snapshots on the sales order.

## Visibility (data scope)
Each role gets a default scope per resource. Scopes:
- `own` records the user owns or is assigned
- `direct` records of direct reports
- `team` records of everyone below the user in the tree
- `department` records of a functional team (operations, finance)
- `all` the whole company
A user sees a record if the scope covers the record owner. Records can also be shared explicitly with a person. Cost price, margin and similar fields have field-level permission on top.

Implementation guidance: maintain a closure table (or `ltree` path) of the user tree, updated when `reports_to` changes. Expose one helper that returns the user ids visible to the current user for a scope. All list queries use it. Never filter by scope in the frontend.

## Permissions
Key format: `module.resource.action` (example `sales.quotation.approve`). Roles are sets of permissions plus default scopes. Union of roles, explicit deny wins. Approval limits are per role (for example discount up to 5% for executive, 10% manager). Company can copy a default role and customise it. Permission keys live in `packages/permissions` and are shared by API and UI.

## Default role summary
| Role | Main power |
|---|---|
| Owner | Everything in the company, billing, security, templates |
| Company Manager | Company settings, users, roles (not billing) |
| Sales Director | All sales, assigns targets to managers, approvals |
| Sales Manager | Own team's deals, quotations, targets, approvals |
| Sales Executive | Own customers, deals, quotations, orders. Cost and margin hidden by default |
| Operations Manager / Executive | Fulfilment, vendors, POs, goods receipt, delivery notes |
| Finance Manager / Accountant | Invoices, payments, bills, ledger, reports (period lock for manager only) |
| Auditor | Read-only reports and audit log |

The Company Manager, Finance Manager and Accountant templates include financial reports and bank reconciliation when the finance feature is available. The Auditor template includes financial reports. Owners have both permissions.

The Owner and Company Manager have bulk import and export permissions by default. File jobs also require the relevant record permission, data scope and package entitlement. The sales dashboard uses each widget's existing sales permission and scope.

## How it is built (goal 4)
- **Keys and templates:** `packages/permissions` (`keys.js`, `templates.js`). The owner role has every permission implicitly and cannot be changed or deleted.
- **Tables:** `roles`, `role_permissions` (effect allow/deny + scope), `user_roles`, `hierarchy_levels` (rank 1 = top), `departments`, and on `users`: `level_id`, `department_id`, `reports_to`. `user_hierarchy` is the closure table, kept correct by a database trigger; it refuses loops and moves whole teams.
- **New company:** `accessService.seedCompanyAccess(trx, tenantId)` creates the template roles, default levels and departments (goal 6 calls it).
- **Route guard:** `authenticate`, then `requirePermission('module.resource.action')`. The guard puts the user's scopes in `res.locals.scope`. List queries use `accessService.visibleUserIds(trx, auth, scopes)` (null = whole company); `:id` routes return 404 when the record is outside the scope.
- **Field-level:** `visibleFields(record, permissions, { cost: 'sales.quotation.cost.view' })` from `@salesnergy/permissions`.
- **Safety rules (non-owners):**
  - Nobody can give out more than they hold themselves, whether in a role or by assigning a role.
  - Nobody can take away a role that covers more than they hold.
  - A block (deny) can only be lifted by someone who has that permission company-wide.
  - Nobody can change their own roles or a role they hold.
  - Roles can only be changed for people inside your `company.user.manage` scope, and never for an owner.
  - Reporting lines and departments can only be changed by someone whose every scoped permission is company-wide (so nobody can widen their own team), and never for an owner.
  - Only an owner gives or removes the owner role. The company always keeps one active owner. People on the top level do not report to anyone.
- **Concurrency:** access changes are serialised per company (advisory lock), and the closure trigger takes its own lock. Role edits need the `version` the user started from (409 if someone else changed it).
- **API:** `GET /api/v1/access/me`, `GET /users`, `GET /users/:id`, `PUT /users/:id/roles`, `PATCH /users/:id/position`, `GET/POST /roles`, `PATCH/DELETE /roles/:id`, `GET /hierarchy`, `PUT /hierarchy/levels`, `POST /departments`, `PATCH/DELETE /departments/:id`.

## People in the company (goal 12)
- People are added by email invitation. The link works once, for 7 days; the person chooses their own password. An admin never sets or sees a password.
- A seat is taken by every active person and every open invitation. Deactivating someone or cancelling an invitation frees the seat.
- Someone without company-wide access can only invite people into their own team (they report to the inviter) and only give roles they are allowed to give.
- Nobody can change, deactivate or re-invite someone with more access than themselves. Only owners change owners. Nobody deactivates themselves, and the company always keeps one active owner.
- Changing someone else's email or mobile needs company-wide access; it signs them out and the new address must be verified.
- Deactivating someone signs them out everywhere at once. Their records stay.

## Rules for agents
- Never hardcode role names in business logic. Check permissions and scopes.
- Never assume a fixed depth of the hierarchy.
- Every new feature must define its permission keys and default scope per role. Use the `add-permission` skill.

## My Desk access

The default company roles include `desk.workspace.use`. A company can deny it through role settings. Tasks, notes and personal calendar events belong to their creator, including when an Owner or Company Manager uses My Desk. Owner and Company Manager get `desk.company.publish` by default to manage company announcements and holidays. Shared files continue to use the existing company file permissions, including uploader scope for deletion.

## Chat and notifications access

The default company roles have `chat.workspace.use` and `notifications.inbox.use`. Owner and Company Manager have `chat.channel.manage` by default. Members can read retained channel history and send messages. A channel manager can edit membership for channels they belong to. Chat attachments require the existing file permissions and current conversation membership.
