# Goal 14 plan: Deals and pipeline

Covers: pipeline stages, deals, board and list views, activities (notes, calls, meetings, tasks), history (timeline) and files on a deal.
Source: `docs/product/sales-and-quotations.md` (Deals). Decisions where the docs are silent are in `open-decisions.md` (42 to 47).

## Decisions
1. **Stages** are per company, ordered, each with a kind: `open`, `won` or `lost`, and a probability (0 to 100). Exactly one active Won and one active Lost stage, at least one open stage. Defaults: New 10, Qualified 25, Requirement/Proposal 40, Quotation Sent 60, Negotiation 80, Won 100, Lost 0. The setup wizard's stage names (step 6) are used when given. Existing companies get the defaults from the migration.
2. **Owner and scope** as for customers: data scope follows the deal owner. A deal can only be made for a customer the user can see; the contact must belong to that customer.
3. **Won** will require a final quotation once quotations exist (goal 15). Until then Won is allowed without one. **Lost** requires a reason (3 to 500 characters).
4. **Status** follows the stage kind: `open`, `won`, `lost`. Moving a won or lost deal back to an open stage reopens it. Probability defaults to the stage's probability when the stage changes, and can be changed by hand.
5. **Timeline** = `deal_activities`, newest first. System entries (`created`, `stage_changed`, `owner_changed`, `file`) cannot be edited or deleted. Notes, calls, meetings and tasks can be deleted only by their author; tasks can be marked done.
6. **Files**: uploaded with the existing files API, then linked to the deal (`POST /deals/:id/files { fileId }`). Only a file the user uploaded, not deleted and not yet linked, can be linked. Downloads use the existing file routes and their permissions.
7. **Saved filters** wait; list filters live in the page address so a view can be bookmarked.
8. A suspended company is read-only (`requireWritable` on every write).

## Permissions
| Key | Scoped | Meaning |
|---|---|---|
| `crm.deal.view` | yes | See deals and their timeline |
| `crm.deal.manage` | yes | Add and change deals, move stages, add notes, tasks and files |
| `crm.deal.assign` | yes | Give a deal to another salesperson |
| `crm.pipeline.manage` | no | Change the pipeline stages |

Starting roles: Company Manager all + pipeline; Sales Director and Sales Manager team (view, manage, assign); Sales Executive own (view, manage); Finance Manager and Auditor view all.

## Tables (migration 19)
- `pipeline_stages` (`name`, `position`, `kind`, `probability`, `is_active`).
- `deals` (`title`, `customer_id`, `contact_id`, `owner_id`, `stage_id`, `status`, `value` numeric(18,2), `currency`, `expected_close_date` date, `probability`, `source`, `notes`, `lost_reason`, `closed_at`, `stage_changed_at`, `version`).
- `deal_activities` (`deal_id`, `type`, `body`, `due_at`, `done_at`, `file_id`, `meta` jsonb, `created_by`, `created_at`).

## REST contract (under `/api/v1`, `{ data }` responses)
Stage: `{ id, name, position, kind, probability, isActive, dealCount }`.
Deal: `{ id, title, customerId, customerName, contactId, contactName, ownerId, ownerName, stageId, stageName, status, value, currency, expectedCloseDate, probability, source, notes, lostReason, closedAt, stageChangedAt, createdAt, updatedAt, version }` (`value` is text or null, dates `YYYY-MM-DD`).
Activity: `{ id, type, body, dueAt, doneAt, file: { id, originalName, sizeBytes, mimeType } | null, meta, createdBy, createdByName, createdAt }`.

| Method and path | Permission | Notes |
|---|---|---|
| GET `/pipeline/stages` | crm.deal.view | Active stages in order (add `?all=1` for inactive too, needs pipeline.manage) |
| PUT `/pipeline/stages` | crm.pipeline.manage | `{ stages: [{ id?, name, kind, probability }] }` in order. Stages left out are made inactive; a stage with open deals cannot be removed (409 `STAGE_IN_USE`) |
| GET `/deals?search=&stageId=&ownerId=&customerId=&status=open\|won\|lost\|all&page=&pageSize=` | crm.deal.view | `{ data, page }`, newest first. Search: title, customer name |
| GET `/deals/board?search=&ownerId=` | crm.deal.view | `{ data: [{ stage, deals (max 50), count, totals: [{ currency, amount }] }] }`. Won/Lost columns show deals closed in the last 30 days |
| POST `/deals` | crm.deal.manage | `ownerId?` needs assign. Stage defaults to the first open stage. Writes a `created` activity |
| GET `/deals/:id` | crm.deal.view | 404 outside scope |
| PATCH `/deals/:id` | crm.deal.manage | With `version`; title, contact, value, currency, expected close date, probability, source, notes |
| PATCH `/deals/:id/owner` | crm.deal.assign | `{ ownerId }`; `owner_changed` activity |
| POST `/deals/:id/stage` | crm.deal.manage | `{ stageId, version, lostReason? }`; `stage_changed` activity with from/to |
| GET `/deals/:id/activities` | crm.deal.view | Timeline |
| POST `/deals/:id/activities` | crm.deal.manage | `{ type: note\|call\|meeting\|task, body, dueAt? }` |
| PATCH `/deals/:id/activities/:activityId` | crm.deal.manage | `{ done: boolean }` for tasks only |
| DELETE `/deals/:id/activities/:activityId` | crm.deal.manage | Author only, not system entries |
| POST `/deals/:id/files` | crm.deal.manage | `{ fileId }`; adds a `file` activity |

Audit: `deal.created`, `deal.updated`, `deal.owner_changed`, `deal.stage_changed`, `pipeline.stages_updated`, `deal.activity_deleted`.

## Work list
1. Foundation (Claude Code): migration with default stages, permissions, shared schemas (`packages/shared/src/deals.js`), deal access helper, stage seeding on setup finish, route mounts, web client and routes.
2. API deals module (deals, owner, stage moves, board, list).
3. API pipeline and timeline module (stages editor, activities, files).
4. Web Deals page (board and list, filters, add deal, stages editor).
5. Web Deal page (details, edit, move stage, timeline, tasks, files).
6. Review, tests, browser check, docs.
