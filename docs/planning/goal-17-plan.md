# Goal 17 plan: Vendors, purchase orders and stock

Covers: vendors and contacts, purchase orders with approval, goods receipts (GRN), serial number tracking, and basic stock on hand / movements.
Source: `docs/product/overview.md`, `docs/planning/phase-1-goals.md`, `docs/rules/money-accounting.md`.

## What the user can do when finished
- **Vendors:** Add, edit, search and archive vendors (suppliers/distributors) with NTN/STRN, contact details, payment terms, notes and contact people (one primary). Duplicate check refuses same NTN and warns on similar name, phone or email.
- **Purchase orders (POs):** Create a PO to a vendor (standalone or from a confirmed sales order's lines), edit draft lines/notes/expected date, and calculate exact totals (`decimal.js`). Numbered via `next_document_number('purchase_order')` (e.g. `PO-2026-0001`). Printable PO page using the company's `purchase_order` template.
- **PO approval and lifecycle:** `draft` -> `pending_approval` -> `approved` -> `sent` -> `partially_received` -> `received` (or `cancelled` before any receipt). Nobody can approve their own PO (creator, last editor, or submitter cannot approve). Creating or sending a PO linked to a `confirmed` sales order moves that sales order to `in_fulfilment`.
- **Goods receipt & serials:** Receive full or partial quantities against a `sent` or `partially_received` PO (`GRN-2026-0001` via `next_document_number('goods_receipt')`). Over-receipt is blocked. Optional serial numbers can be recorded per received line; duplicate serials in stock are blocked.
- **Basic stock:** View stock on hand per product, search serial numbers (`in_stock`), view stock movement ledger (`receipt`, `adjustment`), and record manual stock adjustments with a reason.

## Tables and migration (`20261203000022_vendors_po_stock.js`)
All tenant tables include `tenant_id`, `EnableTenantRls`, `grantToApp`, and composite `(tenant_id, id)` FKs:
- `vendors` (`name`, `name_key`, `ntn`, `strn`, `phone`, `phone_key`, `email`, `website`, `city`, `address`, `payment_terms_days`, `notes`, `status` active/archived, `version`)
- `vendor_contacts` (`vendor_id`, `full_name`, `designation`, `email`, `phone`, `is_primary`, `notes`)
- `purchase_orders` (`number`, `vendor_id`, `sales_order_id` nullable, `status`, `currency`, `subtotal`, `tax_total`, `grand_total`, `expected_date`, `delivery_address`, `notes`, `submitted_by`, `submitted_at`, `approved_by`, `approved_at`, `rejected_reason`, `sent_at`, `cancelled_at`, `cancel_reason`, `version`, `created_by`, `updated_by`)
- `purchase_order_lines` (`purchase_order_id`, `position`, `sales_order_line_id` nullable, `product_id` nullable, `description`, `quantity`, `received_quantity`, `unit`, `unit_cost`, `currency`, `tax_rate`, `net_amount`, `tax_amount`, `total_amount`)
- `goods_receipts` (`number`, `purchase_order_id`, `received_date`, `notes`, `received_by`)
- `goods_receipt_lines` (`goods_receipt_id`, `purchase_order_line_id`, `product_id` nullable, `description`, `quantity`)
- `stock_movements` (`product_id`, `movement_type` receipt/adjustment/delivery/return, `quantity_delta`, `reference_type`, `reference_id`, `notes`, `created_by`)
- `stock_serials` (`product_id`, `serial_number`, `status` in_stock/delivered/returned/written_off, `goods_receipt_line_id`, `purchase_order_id`, `notes`)
- Extend `document_number_series` and `next_document_number` to also accept `goods_receipt` (prefix `GRN`).

## Permissions (`packages/permissions`)
Operations works on a shared company queue (unscoped, matching `catalog.product.*` and `operations_manager` / `operations_executive` having `sales.order.view` = `all`):
- `ops.vendor.view`, `ops.vendor.manage`
- `ops.purchase_order.view`, `ops.purchase_order.manage`, `ops.purchase_order.approve`
- `ops.stock.view`, `ops.stock.manage` (receive goods), `ops.stock.adjust` (adjust and write off stock)

Starting roles:
- **Company Manager, Operations Manager:** all 8 permissions (only they get `ops.stock.adjust`).
- **Operations Executive:** `ops.vendor.view`, `ops.purchase_order.view`, `ops.purchase_order.manage`, `ops.stock.view`, `ops.stock.manage`.
- **Finance Manager:** `ops.vendor.view`, `ops.purchase_order.view`, `ops.purchase_order.approve`, `ops.stock.view`.
- **Accountant, Auditor:** `ops.vendor.view`, `ops.purchase_order.view`, `ops.stock.view`.

## REST routes (`/api/v1`)
- `GET/POST /vendors`, `GET/PATCH /vendors/:id`, `POST /vendors/:id/archive`, `POST /vendors/:id/restore`, `POST/PATCH/DELETE /vendors/:id/contacts...`
- `GET/POST /purchase-orders`, `GET/PATCH /purchase-orders/:id`, `POST /purchase-orders/:id/submit`, `POST /purchase-orders/:id/approve`, `POST /purchase-orders/:id/reject`, `POST /purchase-orders/:id/send`, `POST /purchase-orders/:id/cancel`
- `POST /purchase-orders/:id/receipts`, `GET /goods-receipts`, `GET /goods-receipts/:id`
- `GET /stock`, `GET /stock/movements`, `GET /stock/serials`, `POST /stock/adjust`
- `GET/PUT /purchase-settings` (approval limit; `company.settings.view` / `company.settings.update`). Review decisions: open-decisions rows 73 to 79

## Web screens (`apps/web`)
- Vendors list & detail (`/vendors`, `/vendors/:id`)
- Purchase orders list, create/edit, detail & print (`/purchase-orders`, `/purchase-orders/:id`, `/purchase-orders/:id/print`), plus "Create PO" action on confirmed Sales Orders
- Goods receipt form on PO detail (quantities + serial numbers)
- Stock & serials page (`/stock`)

## Tests
- Shared unit tests for PO line/order totals (`decimal.js`) and Zod schemas.
- API integration tests on real Postgres: vendor CRUD + duplicate check, PO lifecycle + self-approval block + sales order status sync, partial & full GRN + over-receipt block + serial uniqueness, stock on hand & adjustment, permission denied, cross-tenant isolation, suspended company read-only.
