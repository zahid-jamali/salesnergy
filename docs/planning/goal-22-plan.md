# Goal 22 plan

## Reports and dashboard

- Add a Sales report with date, team, person, brand and customer filters. Keep its rows and totals in REST. Use the existing sales-order visibility rules and base-currency amounts. Support printable PDF, Excel and CSV and keep Goal 21's financial reports available under their existing permissions.
- Add a read-only GraphQL dashboard for pipeline, confirmed sales and target progress. Reuse each source's permission and hierarchy scope. Bound the query shape, request size and result size, disable production introspection, and use the company UI configuration for widget order and visibility. Use the sales feature for the dashboard and `advancedReports` for the new Sales report.

## Import and export

- Proposed Phase 1 import datasets are customers, products and vendors. Provide Excel and CSV templates, file upload, column mapping, dry run, row errors and duplicate detection. Create new records and skip duplicates. Roll back by batch only when the imported records still qualify for safe removal or archival under the corresponding module rules. Preserve record history and audit the operations.
- Proposed defaults give new bulk import and export permissions to the Owner and Company Manager. Each dataset also requires its existing record permission and package feature. Add an `importExport` entitlement for new background spreadsheet jobs, enabled by default on Growth and Enterprise. Enforce `importRowLimit` and upload limits. Keep current Goal 21 export permissions and behavior.
- Use tenant-scoped import batches and export jobs with forced RLS, explicit privileges and composite tenant foreign keys. Use BullMQ for background work and store files privately through the storage layer. The worker checks the active subscription and the requester's current permissions. Recheck access at download, expire downloads after 24 hours, and sanitize formula-like spreadsheet cells.

## Verification

- Exercise report filters, dashboard counts, column mapping, bad rows, duplicates, background processing, rollback, exports and expiry. Verify date and money calculations against source data.
- Test denial without authentication, permissions or entitlement, cross-tenant access, hierarchy scope, suspended writes and GraphQL query limits. Run the full lint and test suite, then check desktop and mobile flows in the browser.

The owner approved the import datasets and default bulk access on 2026-12-04.

## Application entry points

- The home page shows Confirmed sales, Deal pipeline and Target progress in the configured order. Company and role settings control which widgets appear. The dashboard uses one allow-listed `POST /graphql` query.
- `/reports/sales` shows confirmed sales. The underlying `GET /api/v1/reports/sales` accepts `from`, `to`, `teamId`, `ownerId`, `brandId`, `customerId` and `page`. Date ranges are limited to 366 days. A brand filter totals the matching lines in the order's base currency.
- `/data-exchange` handles CSV and Excel uploads, column mapping, previews and asynchronous commit. The REST routes are under `/api/v1/data-exchange`. Rollback archives records only when all of them are unchanged and unused. File jobs are visible to the requesting user. An export rechecks the tenant, user, dataset permission and data scope at download, and the link expires after 24 hours.
- Background file jobs use the API and worker with the same Redis and app-role database. Configure the same absolute `STORAGE_PATH` in both processes when overriding its default. Data files stay in private tenant storage.
