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

## Rules for agents
- Never hardcode role names in business logic. Check permissions and scopes.
- Never assume a fixed depth of the hierarchy.
- Every new feature must define its permission keys and default scope per role. Use the `add-permission` skill.
