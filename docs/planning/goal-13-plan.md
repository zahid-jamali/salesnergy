# Goal 13 plan: Customers, contacts and products

Covers: customers (CRM accounts), contact people (POCs), brands, products and prices, duplicate checks.
Docs are short on this goal, so the decisions below are the simplest safe choices (also in `open-decisions.md`, 37 to 41).

## Decisions
1. **Customer owner.** Every customer has an owner (a salesperson). Data scope (own/team/department/all) uses the owner. A new customer belongs to its creator unless the creator may assign customers.
2. **Duplicates.**
   - The same NTN twice is always refused (`409 NTN_TAKEN`).
   - The same name (after normalising: lower case, punctuation and "Pvt Ltd / Private Limited / Ltd / Limited / Co / Company / LLC / SMC" removed), the same phone (digits only) or the same email gives `409 POSSIBLE_DUPLICATE` with the matches. The user can still save with `allowDuplicate: true`.
   - Matches are searched in the whole company, even outside the user's scope, so two salespeople do not chase one account. Only the match's name, owner name and reason are shown, never the details.
3. **Archive, never delete** customers and products (quotations and orders will point at them). Contacts can be deleted. A brand can be deleted only when it has no products.
4. **Prices.** Each product has one sale price and an optional cost price, in one currency (default PKR), plus an optional tax rate (empty = company default). Price lists per customer wait for a later goal. Money is `numeric(18,2)`, sent as strings.
5. **Cost price is field-restricted.** It is returned and accepted only with `catalog.product.cost`. Sending it without that permission gives 403.
6. **Suspended company** = read-only: every write here answers `403 SUBSCRIPTION_SUSPENDED`.

## Permissions (new keys)
| Key | Scoped | Meaning |
|---|---|---|
| `crm.customer.view` | yes | See customers and their contact people |
| `crm.customer.manage` | yes | Add and change customers and contact people |
| `crm.customer.assign` | yes | Give a customer to another salesperson |
| `catalog.product.view` | no | See products, brands and sale prices |
| `catalog.product.manage` | no | Add and change products, brands and prices |
| `catalog.product.cost` | no (field) | See and change cost prices |

Starting roles: Company Manager all; Sales Director and Sales Manager customers (team), products view and cost; Sales Executive customers (own), products view; Operations Manager customers view (all), products manage and cost; Operations Executive, Accountant customers view (all), products view; Finance Manager customers view and manage (all), products view and cost; Auditor customers view (all), products view and cost.

## Tables (migration 18)
- `brands` (name unique per company, case-insensitive, `is_active`).
- `products` (`brand_id`, `sku` unique per company when set, `name`, `description`, `unit`, `sale_price`, `cost_price`, `currency`, `tax_rate`, `is_active`, `version`).
- `customers` (`owner_id`, `name`, `name_key`, `ntn` unique per company when set, `strn`, `phone`, `phone_key`, `email`, `website`, `industry`, `city`, `address`, `notes`, `status` active/archived, `version`).
- `customer_contacts` (`customer_id`, `full_name`, `designation`, `email`, `phone`, `is_primary` with one primary per customer, `notes`).
All with `tenant_id`, forced RLS, composite tenant foreign keys and column grants to the app role only.

## REST contract (all under `/api/v1`, JSON, `{ data }` responses)
Customer object: `{ id, name, ntn, strn, phone, email, website, industry, city, address, notes, status, ownerId, ownerName, primaryContact: { id, fullName, phone, email } | null, createdAt, updatedAt, version }`.
Contact object: `{ id, customerId, fullName, designation, email, phone, isPrimary, notes }`.

| Method and path | Permission | Notes |
|---|---|---|
| GET `/customers?search=&status=active\|archived&ownerId=&page=1&pageSize=25` | crm.customer.view | Scope by owner. `{ data, page: { page, pageSize, total } }`, pageSize max 100. Search: name, NTN, phone, email, city |
| GET `/customers/check-duplicates?name=&phone=&email=&ntn=&excludeId=` | crm.customer.manage | `{ data: [{ id, name, ownerName, reasons: ['name'\|'phone'\|'email'\|'ntn'] }] }` |
| POST `/customers` | crm.customer.manage | Body: fields above + `ownerId?` (needs assign, owner must be in the assign scope) + `allowDuplicate?`. 201 |
| GET `/customers/:id` | crm.customer.view | Includes `contacts: Contact[]`. 404 outside scope |
| PATCH `/customers/:id` | crm.customer.manage | Body has `version`; 409 `VERSION_CONFLICT` if changed. Same duplicate rules |
| PATCH `/customers/:id/owner` | crm.customer.assign | `{ ownerId }`; customer and new owner both in the assign scope |
| POST `/customers/:id/archive`, `/customers/:id/restore` | crm.customer.manage | |
| GET `/customers/:id/contacts` | crm.customer.view | |
| POST `/customers/:id/contacts` | crm.customer.manage | First contact becomes primary |
| PATCH `/customers/:id/contacts/:contactId` | crm.customer.manage | `isPrimary: true` moves the primary mark |
| DELETE `/customers/:id/contacts/:contactId` | crm.customer.manage | 204 |

Product object: `{ id, sku, name, description, brandId, brandName, unit, salePrice, costPrice?, currency, taxRate, isActive, createdAt, updatedAt, version }` (`costPrice` only with `catalog.product.cost`; money and rates are strings).
Brand object: `{ id, name, isActive, productCount }`.

| Method and path | Permission | Notes |
|---|---|---|
| GET `/brands` | catalog.product.view | All brands, name order |
| POST `/brands` | catalog.product.manage | `{ name }`; 409 `BRAND_EXISTS` |
| PATCH `/brands/:id` | catalog.product.manage | `{ name?, isActive? }` |
| DELETE `/brands/:id` | catalog.product.manage | 409 `BRAND_IN_USE` if it has products |
| GET `/products?search=&brandId=&status=active\|inactive\|all&page=&pageSize=` | catalog.product.view | `{ data, page }`. Search: name, SKU, brand |
| GET `/products/:id` | catalog.product.view | |
| POST `/products` | catalog.product.manage | 409 `SKU_TAKEN` |
| PATCH `/products/:id` | catalog.product.manage | Body has `version`; `isActive` archives and restores |

Every write records an audit entry (`customer.created`, `customer.updated`, `customer.owner_changed`, `customer.archived`, `customer.restored`, `contact.created/updated/deleted`, `brand.*`, `product.*`).

## Work list (parallel)
1. Foundation (Claude Code, done first): migration, permission keys and role grants, shared Zod schemas (`packages/shared/src/crm.js`), `requireWritable` middleware, route mounts, web API client, routes and nav.
2. API customers and contacts module `apps/api/src/modules/customers/` with integration tests (scope, duplicates, NTN, version conflict, assign, tenant isolation, suspended).
3. API catalog module `apps/api/src/modules/catalog/` with integration tests (cost field permission, SKU, brand in use, money exactness, tenant isolation).
4. Web Customers pages: list with search, add/edit with duplicate warning, detail with contact people.
5. Web Products pages: list with search and brand filter, add/edit, brands management.
6. Review: security review, full lint and tests, browser check, docs and progress.
