# Goal 15 plan: Quotations with multiple brands

Covers: quotations made of sections (one per brand), optional items, versions, approvals, printable PDF, correct totals.
Source: `docs/product/sales-and-quotations.md` (Quotations) and `docs/rules/money-accounting.md`. Decisions where the docs are silent are in `open-decisions.md` (49 to 56).

## Decisions
1. **A quotation belongs to a deal** (and so to the deal's customer). Its number comes from `next_document_number('quotation')` inside the saving transaction (for example `QT-2026-0001`). Data scope follows the quotation owner (the deal owner when it was made).
2. **Versions.** V1 is created with the quotation. "Revise" copies the latest version into a new Draft version and marks the old one `revised`. Only the latest version, and only while it is a Draft, can be edited.
3. **Sections** have a mode: `included`, `optional`, `selected`, and `declined` (set only when the customer decides). **Grand total = included + selected.** Optional sections show their own total but never add. Without the `multiBrandQuotations` package feature a quotation has exactly one section, always included.
4. **Lines:** product (optional), description, quantity (up to 3 decimals), unit, unit price, line currency, discount %, tax rate %, cost price. A line in another currency needs an exchange rate saved on the version (`1 USD = 280.50 PKR`).
5. **Totals engine** (`packages/shared/src/quotation-totals.js`) is a pure function using `decimal.js`. Per line: gross = qty x price; discount = gross x discount% (rounded); net = gross - discount; converted to the quotation currency with the saved rate and rounded to 2 decimals; tax = net x tax% rounded. Rounding is half-up to 2 decimals at these points only. Section and grand totals are sums of rounded line amounts. The server always recomputes and stores the totals; it never trusts totals sent by the browser.
6. **Margin** = (net - cost) / net over included and selected lines that have a cost. Cost and margin are shown only with `sales.quotation.cost`. When the user cannot see cost, the server fills the line cost from the product.
7. **Approval** is needed when any line's discount is above the company's discount limit, or the margin is below the company's minimum margin (when set). The company chooses whether low margin needs approval or is blocked. Approvers need `sales.quotation.approve` with a scope covering the quotation owner, and cannot approve their own quotation.
8. **Statuses:** `draft` -> submit -> `pending_approval` (if needed) or `approved` -> `sent` -> `accepted` (final, locked) or `rejected`. An approver can send a pending quotation back to `draft` with a reason. Approved or sent quotations past their valid-until date are shown as `expired` and cannot be accepted. Revise is allowed from pending, approved, sent, rejected and expired.
9. **Accepting** needs every optional section decided: the selected ones become `selected`, the others `declined`. Totals are recomputed.
10. **Won needs a final quotation:** moving a deal to the Won stage now needs an accepted quotation on that deal (from open decision 43).
11. **PDF:** a print page using the company's quotation template (goal 11 layout); the browser saves it as PDF. A server-made PDF file can come later.
12. **Quotation settings** (validity days, discount limit, minimum margin and what happens below it) live in `quotation_settings`, filled from setup wizard step 6, editable with `company.settings.update`.
13. A suspended company is read-only.

## Permissions
| Key | Scoped | Meaning |
|---|---|---|
| `sales.quotation.view` | yes | See quotations |
| `sales.quotation.manage` | yes | Make, edit, submit, send, record the customer's answer, revise |
| `sales.quotation.approve` | yes | Approve quotations that need approval |
| `sales.quotation.cost` | no (field) | See cost prices and margin |

Starting roles: Company Manager all; Sales Director and Sales Manager team (view, manage, approve) + cost; Sales Executive own (view, manage); Operations Manager, Finance Manager, Auditor view all (Finance and Auditor with cost).

## Tables (migration 20)
- `quotation_settings` (one row per company).
- `quotations` (`number`, `deal_id`, `customer_id`, `owner_id`, `latest_version`, `created_by`, ...).
- `quotation_versions` (`version_no`, `status`, `currency`, `exchange_rates` jsonb, `valid_until`, `notes`, `terms`, stored totals, `margin_percent`, approval fields, `submitted_at`, `sent_at`, `decided_at`, `lock_version`).
- `quotation_sections` (`position`, `title`, `brand_id`, `mode`, stored totals).
- `quotation_lines` (`position`, `product_id`, `description`, `quantity`, `unit`, `unit_price`, `currency`, `discount_percent`, `tax_rate`, `cost_price`, stored line amounts).

## REST contract (under `/api/v1`, `{ data }` responses; money and rates as text)
Version object: `{ versionNo, status, currency, exchangeRates, validUntil, notes, terms, totals: { subtotal, discount, tax, grandTotal, cost?, margin? }, approval: { needed, reasons, decidedBy, decidedByName, decidedAt, note }, sections: [{ id, title, brandId, brandName, mode, totals: { subtotal, discount, tax, total }, lines: [{ id, productId, description, quantity, unit, unitPrice, currency, discountPercent, taxRate, costPrice?, amounts: { gross, discount, net, tax, total } }] }], lockVersion, createdAt, updatedAt }`.
Quotation object: `{ id, number, dealId, dealTitle, customerId, customerName, ownerId, ownerName, latestVersion, status, currency, grandTotal, validUntil, createdAt, updatedAt, versions: [{ versionNo, status, grandTotal, createdAt }], current: Version }` (list rows leave out `versions` and `current`).

| Method and path | Permission | Notes |
|---|---|---|
| GET `/quotations?search=&status=&dealId=&customerId=&ownerId=&page=&pageSize=` | sales.quotation.view | Scope by owner. Search: number, deal title, customer name |
| POST `/quotations` | sales.quotation.manage | `{ dealId }` (+ optional `currency`). Deal must be visible and open. Creates V1 draft with one empty included section and valid-until from settings |
| GET `/quotations/:id` | sales.quotation.view | With `current` = latest version |
| GET `/quotations/:id/versions/:versionNo` | sales.quotation.view | Any version, read only |
| PUT `/quotations/:id/versions/:versionNo` | sales.quotation.manage | Full draft save: `{ lockVersion, currency, exchangeRates, validUntil, notes, terms, sections: [{ title, brandId, mode, lines: [...] }] }`. Latest draft only (409 `NOT_EDITABLE`), lock check (409 `VERSION_CONFLICT`) |
| POST `/quotations/:id/submit` | sales.quotation.manage | Draft -> pending_approval or approved; 409 `MARGIN_TOO_LOW` when blocked |
| POST `/quotations/:id/approve` | sales.quotation.approve | `{ note? }`; pending -> approved |
| POST `/quotations/:id/return` | sales.quotation.approve | `{ reason }`; pending -> draft |
| POST `/quotations/:id/send` | sales.quotation.manage | approved -> sent |
| POST `/quotations/:id/accept` | sales.quotation.manage | `{ selectedSectionIds }`; sent (not expired) -> accepted |
| POST `/quotations/:id/reject` | sales.quotation.manage | `{ reason }`; sent -> rejected |
| POST `/quotations/:id/revise` | sales.quotation.manage | New draft version copied from the latest |
| GET `/quotation-settings`, PUT `/quotation-settings` | company.settings.view / update | `{ validityDays, discountApprovalPercent, minMarginPercent, lowMarginAction: 'approval' \| 'block', version }` |

Audit: `quotation.created`, `quotation.saved`, `quotation.submitted`, `quotation.approved`, `quotation.returned`, `quotation.sent`, `quotation.accepted`, `quotation.rejected`, `quotation.revised`, `quotation_settings.updated`.

## Work list
1. Foundation (Claude Code): decimal.js, totals engine with heavy tests, migration, permissions, shared schemas, settings seed at setup finish, route mount, web client and routes.
2. API quotations module (all routes above, plus the Won rule in the deals module).
3. Web quotations list and editor (sections, lines, live totals with the shared engine).
4. Web quotation page (versions, status actions, approval, accept with section choices), print page, and a Quotations panel on the deal page.
5. Review, tests, browser check, docs.
