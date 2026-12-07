# Goal 25 security review

| Severity | Location | Finding and remediation |
|---|---|---|
| High | `packages/db/migrations/20261207000033_security_review.js` | Payment submissions now require an invoice from the same company. The company database role's insert grants exclude review and settlement fields. |
| Medium | `apps/api/src/modules/billing/service.js` | Invoice state is checked under a lock. PostgreSQL serializes and rejects duplicate normalized transfer references across invoices. |
| Medium | `apps/api/src/modules/billing/schema.js` | Billing rejects caller-supplied proof paths and omits unverified legacy path text from payment responses. |
| Medium | `apps/api/src/modules/accounting/routes.js` | A manual journal retry returns the original posting for the same actor, key and input. Reusing a money transfer request key with changed input returns a conflict. |
| Medium | `apps/api/src/modules/accounting/repository.js` | Ledger, money-account and bank aggregate queries use wider exact decimal totals. |
| Medium | `packages/db/migrations/20261207000033_security_review.js` | Deal contact and file links, file uploaders, support grantors and legacy reviewers now require tenant-scoped foreign keys. |
| High | `pnpm-workspace.yaml` (Argon2 dependency chain) | Pinned `cross-spawn` 7.1.1. [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) |
| Moderate | `pnpm-workspace.yaml` (ExcelJS dependency chain) | Pinned patched `glob` and `uuid` versions and updated `unzipper` to remove the legacy `glob` chain. [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) |
| Low | `pnpm-workspace.yaml` (archive and linting dependency chains) | Pinned `minimatch` 11.0.10. [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) |

The local development PostgreSQL catalog showed forced row-level security on all 81 company tables after migration 33, including the new journal request table. The separate platform audit log uses its tenant column to record activity context. Catalog inspection also found three user references where the tenant was missing from the foreign key, covering the legacy payment reviewer, file uploader and support grantor.

The production dependency audit reported no known vulnerabilities. Buffered and streaming ExcelJS workbook round trips passed with the patched ZIP dependencies. The database suite passed all 87 tests, including migration rollback and replay. The company and platform portals passed 201 tests and both builds. The portal client also verified that the journal request key survives an authentication refresh. Lint passed and Graphify was refreshed.

The workspace run passed 1,034 tests. A dedicated run with temporary loopback Redis verified the remaining BullMQ queue test, bringing the total to 1,035 unique passing tests. The review is complete for the existing workflows.

The resumed review covers the existing access, payment and accounting workflows. Managed bank-transfer proof uploads and reviewer downloads are tracked separately in open decision 91.
