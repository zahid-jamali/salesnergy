# Goal 16 plan: Sales orders and targets

Covers: sales orders from a final quotation, targets for 3, 6, 12 months or a custom period down the hierarchy, and progress.
Source: `docs/product/sales-and-quotations.md` (Sales orders, Targets), `docs/product/roles-and-hierarchy.md`. Decisions where the docs are silent are in `open-decisions.md` (58 to 65).

## Decisions
1. **One sales order per accepted quotation.** It copies the INCLUDED and SELECTED sections' lines with brand id and brand name, product, description, quantity, unit, unit price, line currency, discount, tax and the stored amounts. Totals equal the accepted quotation's totals. Number from `next_document_number('sales_order')` (for example `SO-2026-0001`).
2. **Snapshot** saved on the order at creation: owner id and name, **team path** (the owner and every manager above them through `reports_to`, nearest first), department, cost total and margin %. Later team changes never rewrite it.
3. **Statuses:** `draft`, `confirmed`, `in_fulfilment`, `partially_delivered`, `delivered`, `invoiced`, `closed`, `cancelled`. In this goal: create (draft), edit the draft's customer PO number, expected delivery date, delivery address and notes, **confirm** (draft -> confirmed) and **cancel** (draft or confirmed, with a reason). The other statuses are set by goals 17 to 19. Confirmed orders are the operations queue (`status=confirmed` filter).
4. **Base-currency value:** targets are in the company base currency. Confirming an order in another currency needs the exchange rate to the base currency, saved on the order (`base_net_total`).
5. **Achievement** = the net value (before tax) in the base currency of confirmed orders (any status after confirmed except cancelled), by confirmation date (Asia/Karachi), credited to everyone on the order's team path. The "invoice date" basis comes with goal 19.
6. **Targets** belong to one person and one period (start and end date). Period kinds: 3, 6 or 12 months from a month start, or custom. One target per person per identical period. Amount in the base currency.
7. **Who sets targets:** people with `sales.target.manage` set targets for people inside that scope, but not for themselves, unless their access is company-wide (owner, Company Manager). A manager "splits" a target by giving targets to their direct reports for the same period.
8. **Warnings, not blocks:** when the direct reports' targets for a period do not add up to their manager's target, show the difference.
9. **Progress:** target, achieved, percent, expected by today (target x elapsed days / total days), on pace or behind, shortfall. Leaderboard of visible people for a period, by percent.
10. Target edits are audited. People see only targets inside their `sales.target.view` scope. Suspended companies are read-only.

## Permissions
| Key | Scoped | Meaning |
|---|---|---|
| `sales.order.view` | yes | See sales orders |
| `sales.order.manage` | yes | Make orders from final quotations, edit drafts, confirm and cancel |
| `sales.target.view` | yes | See targets and progress |
| `sales.target.manage` | yes | Set targets for people in the scope |
Cost and margin on orders use the existing `sales.quotation.cost`.

Starting roles: Company Manager all; Sales Director and Sales Manager team (orders view and manage, targets view and manage); Sales Executive own (orders view and manage, targets view); Operations Manager and Operations Executive orders view all; Finance Manager orders view all, targets view all; Auditor orders and targets view all.

## Tables (migration 21)
- `sales_orders` (`number`, `quotation_id` unique, `quotation_version_id`, `deal_id`, `customer_id`, `owner_id`, `owner_name`, `team_path` uuid[], `department_id`, `status`, `currency`, `subtotal`, `discount_total`, `net_total`, `tax_total`, `grand_total`, `cost_total`, `margin_percent`, `base_currency`, `base_rate`, `base_net_total`, `customer_reference`, `expected_delivery_date`, `delivery_address`, `notes`, `confirmed_at`, `cancelled_at`, `cancel_reason`, `version`, ...).
- `sales_order_lines` (`order_id`, `position`, `section_title`, `brand_id`, `brand_name`, `product_id`, `description`, `quantity`, `unit`, `unit_price`, `currency`, `discount_percent`, `tax_rate`, `gross_amount`, `discount_amount`, `net_amount`, `tax_amount`, `total_amount`, `cost_amount`).
- `sales_targets` (`user_id`, `period_kind`, `period_start`, `period_end`, `amount`, `currency`, `notes`, `set_by`, `version`, ...), unique (user, start, end).

## REST contract (under `/api/v1`, `{ data }`; money as text)
Order: `{ id, number, status, quotationId, quotationNumber, dealId, dealTitle, customerId, customerName, ownerId, ownerName, teamPath, currency, totals: { subtotal, discount, net, tax, grandTotal, cost?, margin? }, baseCurrency, baseRate, baseNetTotal, customerReference, expectedDeliveryDate, deliveryAddress, notes, confirmedAt, cancelledAt, cancelReason, lines: [...], version, createdAt, updatedAt }` (`lines` only on the detail).

| Method and path | Permission | Notes |
|---|---|---|
| GET `/sales-orders?search=&status=&customerId=&dealId=&ownerId=&page=&pageSize=` | sales.order.view | Scope by owner |
| POST `/sales-orders` | sales.order.manage | `{ quotationId }`; quotation must be visible with an accepted version; 409 `ORDER_EXISTS` |
| GET `/sales-orders/:id` | sales.order.view | |
| PATCH `/sales-orders/:id` | sales.order.manage | Draft only, with `version` |
| POST `/sales-orders/:id/confirm` | sales.order.manage | `{ version, baseRate? }` (rate needed when currency differs from base) |
| POST `/sales-orders/:id/cancel` | sales.order.manage | `{ version, reason }` |
| GET `/targets?periodStart=&periodEnd=` | sales.target.view | Visible people with their target (or none), achieved, percent, expected, onPace, shortfall, and `splitWarning` (difference between a manager's target and their direct reports' targets) |
| PUT `/targets` | sales.target.manage | `{ userId, periodKind, periodStart, periodEnd, amount, notes?, version? }` create or update |
| DELETE `/targets/:id` | sales.target.manage | |
| GET `/targets/leaderboard?periodStart=&periodEnd=` | sales.target.view | Visible people with targets, by percent |

Audit: `sales_order.created`, `sales_order.updated`, `sales_order.confirmed`, `sales_order.cancelled`, `target.set`, `target.deleted`.

## Work list
1. Foundation (Claude Code): migration, permissions, shared schemas and period/progress helpers with tests, route mounts, web client, routes and nav.
2. API sales orders module.
3. API targets module.
4. Web sales orders (list, order page, "Make sales order" on an accepted quotation).
5. Web targets page (period picker, team tree with targets and progress, split warnings, leaderboard).
6. Review, tests, browser check, docs.
