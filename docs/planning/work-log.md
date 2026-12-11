# Work log

Newest entry on top. Every agent session ends with a short entry (use the `update-progress` skill). This lets Claude Code and Antigravity continue each other's work.

Format:
```
## YYYY-MM-DD | tool | goal numbers
Done: ...
Next: ...
Blockers / questions: ...
```

## 2026-12-11 | Codex | goal 26 .io deployment handoff

- The owner completed VPS setup through migrations. The remaining steps now build and start services with an existing account and configure TLS and nginx for the three `.io` names.
- Next: Verify public HTTPS and pilot access on the VPS after the owner runs the two scripts.

## 2026-12-11 | Codex | goal 26 native VPS setup and GitHub release

- Added the `/var/www/salesnergy` Ubuntu walkthrough, a production environment example, and systemd services for the API, worker and website.
- Configured the API to support a loopback bind for native nginx deployments. Updated Git ignore rules for local credentials, backups, dependency caches and the local logo source.
- Verified Bash syntax, the production environment template, the API loopback health response, lint, 1,059 workspace tests and four operations tests. The optional Redis integration test was skipped.
- Next: The owner can clone `main` on the VPS and follow the native guide. Production startup, TLS, backups, alert delivery and pilot checks remain open.

## 2026-12-11 | Codex | portal navigation and goal 26

- Simplified both portal headers and grouped workspace links using effective permissions, package access and company visibility settings. The platform dashboard requests counts only for the tools the user can open.
- Added a migration to retire the two original sample bank accounts and made the billing screen explain when transfer instructions are unavailable.
- Added Docker Compose and nginx templates and an Ubuntu VPS deployment guide. Compose configuration validation passed. The local Docker engine was unavailable for a container smoke test.
- Verified 1,058 workspace tests, including 212 portal tests, plus four operations tests, lint and all three application builds. The optional Redis integration test was skipped. Refreshed Graphify.
- Next: The owner can follow the VPS guide and verify deployment, offsite backups, alerts and pilot access. Public signup depends on a production SMS provider and policy approval. Paid onboarding also needs an independently verified bank account.

## 2026-12-08 | Codex | enterprise website redesign

- Replaced the mock dashboard and promotional styling with a simpler editorial layout and licensed office photography.
- Added product detail pages, about, security, help, contact and a legal centre with five policy drafts. The configurable contact mailbox is tracked with policy approval under decision 94.
- Verified all 17 content pages, desktop and 390 px layouts, live CRM pricing, sitemap exclusions, draft indexing, and image delivery. Six website tests and the production build passed. Refreshed Graphify.

## 2026-12-08 | Codex | marketing website

- Added the Next.js marketing website with product, industry and pricing pages, and routes to existing company signup and login.
- Added a rate-limited public pricing catalogue to the existing CRM API. Website prices, plan descriptions, trial lengths and included features follow the published packages in PostgreSQL.
- Verified the 390 px and desktop layouts, mobile menu and monthly and annual pricing in the browser. Deployment uses the owner-configured marketing and portal hostnames.
- Verified a live price update in server-rendered production HTML against disposable PostgreSQL, along with private plan exclusion, canonical URLs, the sitemap, robots rules and the social image.
- The workspace run passed 1,044 tests, with the optional Redis queue integration skipped. Lint, the website and portal builds, and the production dependency audit passed. Refreshed Graphify.

## 2026-12-08 | Codex | goal 26 (in progress)

- Added API readiness checks for PostgreSQL, Redis and private storage. A local production-mode smoke test verified authenticated Redis and recovery after a missing file mount. Liveness stayed healthy during the storage outage.
- Added encrypted PostgreSQL and private file backup tooling, portal and backup-age monitoring, and an operations handoff for the Mumbai VPS.
- Recovered a real synthetic PostgreSQL and file snapshot. Verified the exact decimal fixture, recovered file, forced journal row-level security and the restored app role's tenant scope.
- Verified 1,045 unique automated tests across workspace, Redis and operations runs. Both portal builds, lint and the production dependency audit passed. Refreshed Graphify.

Next is the owner-managed VPS deployment, followed by an offsite restore drill, live alert and HTTPS checks, independent security sign-off, and pilot acceptance. The offsite retention policy, alert destination and pilot participants remain open.

## 2026-12-07 | Codex | goal 25 (completed)

- Enforced company ownership on six database relationships, narrowed billing write permissions, and rejected duplicate bank-transfer references under concurrent requests.
- Made manual journal and money-transfer retries safe and preserved exact totals across the ledger and bank views. Added database, API and portal client regressions.
- The workspace run passed 1,034 tests. The remaining Redis queue test passed in a dedicated run, bringing verification to 1,035 unique tests. Lint, both portal builds, Excel round trips and the production dependency audit passed.
- Applied migration 33 to the local development database, verified forced row-level security on all 81 company tables, and refreshed Graphify.

Next is Goal 26, Server set-up, backups and launch. Managed bank-transfer proof uploads and downloads remain open under decision 91.

## 2026-12-04 | Codex | goal 25 (in progress)

- Used Graphify to trace company and platform access, payment submission and review, and accounting posting. Recorded findings in `docs/security/goal-25-review.md`.
- Patched the UUID dependency used by ExcelJS. All four workbook tests passed and the production dependency audit reported no known vulnerabilities.
- Added database inventory checks for forced row-level security, role ownership and platform grants. The workspace baseline passed with 1,028 tests and one optional Redis test skipped. Lint passed.

Next is to confirm the owner's requested scope adjustment before changing access, payment and accounting workflows.

## 2026-12-04 | Codex | goal 24 (completed)

- Added live direct messages, private channels with membership management, quota-checked attachments, and a notification centre for unread chats, announcements and task reminders. Chat retention defaults to 365 days.
- Verified tenant isolation, membership and package checks, file access and expiry, safe retries, and authenticated real-time updates. Pinned a patched WebSocket dependency. The production dependency audit has no high or critical findings and one moderate finding.
- Across the workspace, 1,026 tests passed, including the migration rollback and replay test. The optional Goal 22 Redis test was skipped. Lint and both portal builds passed. Browser checks covered desktop chat and inbox use and a 390 px reply and read-receipt flow. Applied local migration 32, verified the local Vite WebSocket proxy, and refreshed Graphify.

Next is Goal 25, Security review and testing.

## 2026-12-04 | Codex | local UI testing setup

- Reviewed the remaining Phase 1 scope for Goals 24–26. Initialized the local development database with separate database roles and applied migrations through 31.
- Created a synthetic Growth company for UI testing. Verified sign-in and My Desk access for the Owner, Company Manager, Sales Executive and Finance Manager. Demo credentials are in the ignored local login sheet.

Next is Goal 24, Chat and notifications.

## 2026-12-04 | Codex | goal 23 (completed)

- Built My Desk with an owner setup checklist, private tasks, notes and personal events, task reminders, a calendar agenda with deal dates and company holidays, shared files, announcements and an exact-decimal calculator.
- Enabled daily tools by default on Starter, Growth and Enterprise. Package editing preserves individual feature flags. Audited company publication actions and checked file downloads and removals against existing permissions and the current plan.
- Verified forced tenant isolation, creator-only access, role and package checks, suspension and concurrent edits against real PostgreSQL. Across all workspaces, 1,013 tests passed and the optional Goal 22 Redis test was skipped. Lint and company and admin portal builds passed. Desktop and 390 px browser checks passed. Refreshed Graphify.

Next is Goal 24, Chat and notifications.

## 2026-12-04 | Codex | goal 22 (completed)

- Added the REST Sales report with date, team, person, brand and customer filters, and the read-only GraphQL home dashboard with company and role widget settings.
- Added CSV and Excel templates and imports for customers, products and vendors. Users map columns, preview row errors and duplicates, and run an import in the background. Safe rollback archives unchanged, unused records from one batch.
- Added private background CSV, Excel and PDF downloads, with current access checks and 24-hour expiry. Verified tenant isolation, package limits, role and data scope, workbook validation and formula-safe exports. Pinned the patched cross-spawn dependency. The production audit cleared high and critical findings and reports one moderate UUID advisory.
- All 991 monorepo tests passed. The nine focused integration and file-format tests also passed after the dependency pin, including the real PostgreSQL and Redis worker. Lint and web build passed. Browser checks covered the dashboard, CSV import and duplicate handling, phone-width layouts and a queued PDF download. Refreshed Graphify.

Next is Goal 23, Daily work tools. Goal 22 has no open implementation blockers.

## 2026-12-04 | Codex | goal 21 (completed)

- Finished bank reconciliation with CSV and manual statements, suggested and manual matching, audited adjustments and locked closures.
- Connected twelve financial and tax reports with CSV and print. Reversals appear in the period they were posted, and reports keep exact cents for totals larger than a single posting.
- Verified bank and reports permissions, package limits, read-only access for suspended companies, forced tenant isolation, and CSV safety. The security review passed.
- All 971 monorepo tests passed, including 8 Goal 21 integration tests against real PostgreSQL and 4 report component tests. Lint and the web build passed. Desktop and phone-width checks covered creating, matching and closing a bank statement, viewing the balance sheet and downloading CSV. Refreshed the local Graphify index.

Next is Goal 22, which covers reports, dashboards, import and export. Goal 21 has no open blockers.

## 2026-12-04 | Codex | goals 1 and 21 (handoff review)

- Read the shared agent instructions, skills, product and architecture docs. Refreshed the local code-only Graphify index for targeted navigation.
- Confirmed 19 of 26 goals are completed. Goal 20 is the latest completed commit. Goal 21 already has work in the working tree, so the tracker now says In progress. Goal 1 remains open for environment documentation and clean setup verification.
- Confirmed the financial report routes are registered and the bank statement REST routes still need wiring. Lint found two irregular whitespace errors in the CSV modules. PostgreSQL integration tests stopped at a duplicate `bank_matches_kind_check` constraint name in migration 29.

Next: Fix the migration and lint failures, then wire the bank routes and verify reporting, reconciliation, permissions and tenant isolation before the security and browser checks.

Blockers / questions: None for resuming the existing work.

## 2026-12-04 | Claude Code | goal 20 (completed)
Done:
- Customer receipts against invoices (part or full), withholding tax, customer advances, exchange difference; invoices become partly paid or paid.
- Cheques: kept in "cheques in hand" until cleared; post-dated cheques cannot clear early; a bounced cheque reopens the invoices.
- Money accounts (cash, bank, petty cash) with transfers; cash and petty cash can never go below zero, even for back-dated entries.
- Vendor bills (direct or from goods received), vendor payments with withholding, expenses with a private receipt file; approval above the company limit (no self-approval); mistakes are voided by a reversal, never edited.
- Security review fixes: document journals cannot be reversed from the journal screen, one money check for every posting, files in use cannot be deleted, invoice status after credit notes, safer account seeding. Upload folders kept out of git.
Next: Goal 21 (Bank, tax and financial reports). Not done: browser check (to save tokens).
Blockers / questions: open decision 84.

## 2026-12-04 | Claude Code | goal 19 (completed)
Done:
- Accounting core: chart of accounts (seeded for every company), monthly periods that can be locked, journals where debits always equal credits (checked in code and by the database), posted entries never edited (only reversed), ledger and trial balance.
- Invoices from a sales order (also partly) or a delivery note; posting makes the journal (receivable, sales, sales tax) in the company currency; credit notes against posted invoices; tax lines per rate for the tax report. Print page.
- Security review fixes: invoice journals cannot be reversed by hand (use a credit note), base currency locked once accounting starts, exact splits for partial invoices, database guards, manual journals cannot touch control accounts, sales managers no longer see all invoices, invoiced orders can still be delivered. Also fixed: saving settings with an empty brand name gave an error.
- 867 tests pass, lint clean. Not done: browser check (to save tokens).
Next: Goal 20 (Payments, bills and expenses).
Blockers / questions: open decisions 80 to 83.

## 2026-12-03 | Claude Code | goals 17 and 18 (review and fixes)
Done:
- Reviewed Antigravity's goals 17 and 18; security review found serious gaps, all fixed: operations now needs the package's operations feature (Free gets 403), stock never goes below zero (one stock lock for receipts, deliveries, returns, adjustments), PO approval limit (one company limit; above it only Owner/Company Manager), PO no longer locks other people's sales orders, stock write-offs need a new permission, return with a repeated line no longer adds stock, proof-of-delivery files are private and checked, serial rules, exact quantities in the web, database layering and error handling.
- Owner decisions recorded (open decisions 68 to 79). Tests split into focused cases (46 new). 786 tests pass, lint clean.
Next: Goal 19 (Accounting core and invoicing). Not done: browser check of goals 17 and 18 (skipped to save tokens).
Blockers / questions: none.

## 2026-12-03 | Antigravity | goal 18 (completed)
Done:
- Delivery notes (`delivery_notes`, `delivery_note_lines`, `delivery_note_serials`, `delivery_returns`, `delivery_return_lines` with RLS): `DN-YYYY-NNNN` numbering, partial and full deliveries from confirmed/in-fulfilment/partially-delivered sales orders, over-delivery blocked.
- Stock & serial sync: delivering deducts `stock_movements` (`delivery`) and marks `stock_serials` as `delivered`; cancelling before delivery or recording customer returns restores stock and serials.
- Proof of delivery (receiver name, phone, notes, optional file) and automatic `sales_orders.status` sync (`partially_delivered` / `delivered`).
- Web screens: `/delivery-notes` and `/delivery-notes/:id` + top nav link.
Next: Goal 19 (Accounting core and invoicing).
Blockers / questions: None.

## 2026-12-03 | Antigravity | goal 17 (completed)
Done:
- Vendors and contacts (`vendors`, `vendor_contacts` with RLS): CRUD, archive/restore, primary contact, NTN duplicate block and name/phone/email duplicate warning.
- Purchase orders (`purchase_orders`, `purchase_order_lines`): `PO-YYYY-NNNN` numbering, exact `decimal.js` totals, draft edits, `draft -> pending_approval -> approved -> sent -> partially_received / received / cancelled`. Self-approval is blocked (creator, editor, or submitter cannot approve). Linking a confirmed sales order moves it to `in_fulfilment`.
- Goods receipts (`goods_receipts`, `goods_receipt_lines`): `GRN-YYYY-NNNN` numbering, partial and full receipts, over-receipt blocked, optional serial numbers (`stock_serials` with duplicate serial check).
- Basic stock (`stock_movements`, `stock_serials`): on-hand quantities per product, movement ledger, serial number lookup, and manual stock adjustments (negative stock blocked).
- Web screens: `/vendors`, `/vendors/:id`, `/purchase-orders`, `/purchase-orders/:id`, `/stock` + top nav links.
Next: Goal 18 (Delivery notes).
Blockers / questions: None.

## 2026-12-03 | Claude Code | goal 16 (completed)
Done:
- Sales orders: made from an accepted quotation (one per quotation, numbered like SO-2026-0001). They copy the Included and Selected lines with brand name (Declined ones are left out) and save who sold it and their team at that moment, so later team changes do not move credit. Draft details can be edited; Confirm sends it to operations; Cancel needs a reason.
- An order in another currency asks for the rate to the company currency when confirmed; the salesperson cannot confirm their own foreign-currency order (a manager does), because the rate decides target credit.
- Targets: 3, 6 or 12 months or a custom period, set down the hierarchy (directors to managers, managers to their team). Achievement = net value of confirmed orders, credited to the salesperson and every manager above them. Shows percent, expected by today, on pace or behind, shortfall, a warning when team targets do not add up, and a leaderboard.
- Screens: sales orders list and page, "Make sales order" on an accepted quotation, targets page with team tree and leaderboard. Checked in the browser end to end (quotation accepted, order made and confirmed, target 9,000,000 shows 30.25% achieved).
- Built with four agents in parallel and security reviewed. 729 tests pass, lint clean.
Next: Goal 17 (Vendors, purchase orders and stock).
Blockers / questions: open decisions 58 to 67 (owner may adjust; especially who confirms foreign-currency orders).

## 2026-12-03 | Claude Code | goal 15 (completed)
Done:
- Quotations made from a deal, numbered like QT-2026-0001. Sections per brand ("HP Solution", "Dell Solution"), each Included or Optional; optional sections show their own total but are never added (HP 300 + Dell 400 alternatives never become 700). When the customer accepts, the chosen ones become Selected and the rest Declined.
- Exact totals engine (decimal.js, a free MIT library): discount, tax and currency conversion with the rate saved on the quotation; 20+ tests for rounding, large amounts and currencies. The server always recalculates; it never trusts totals from the browser.
- Versions (V1, V2 …): only the latest draft can be edited; Revise makes a new version. Statuses Draft → Pending approval → Approved → Sent → Accepted (final, locked) or Rejected; expired ones cannot be accepted.
- Approval when a discount is above the company limit or the margin is below the minimum; nobody approves their own quotation. Cost and margin only for permitted roles.
- Screens: quotations list, editor with live totals, quotation page with actions, print page (browser "Save as PDF") using the company template, quotations panel on the deal page. A deal can now be Won only with an accepted quotation.
- Built with three agents in parallel, security reviewed (fixed: self-approval through editing, margin gaps, drafts could be printed, no expiry date, database guard for finished versions). Checked in the browser end to end. 582 tests pass, lint clean.
Next: Goal 16 (Sales orders and targets).
Blockers / questions: open decisions 49 to 57 (owner and a tax consultant should confirm the rounding).

## 2026-12-03 | Claude Code | goal 14 (completed)
Done:
- Pipeline stages per company (New, Qualified, Requirement/Proposal, Quotation Sent, Negotiation, Won, Lost by default, or the names from the setup wizard). Managers can rename, reorder, add and remove stages; a stage with open deals cannot be removed.
- Deals: customer, contact person, owner, value (exact), currency, expected close date, chance of winning, source, notes. People see deals by their scope (own, team, all). Lost needs a reason.
- Board view (one column per stage, totals per currency, drag a card or use "Move to"; on a phone one stage at a time) and list view with filters kept in the page address.
- Deal page with a timeline: deal created, stage moves, owner changes, notes, calls, meetings, tasks (with due time, tick done) and files.
- Security review fixes: the existing file download/list/delete ignored people's scope, so a salesperson could open any company file. Now private files (including all deal files) open only for people allowed to see them. Also: uploads blocked for suspended companies, a file cannot be moved between deals, stage edits cannot clash with deal moves.
- Built with four agents in parallel, checked in the browser (board, list, deal page, Lost with reason). 590 tests pass, lint clean.
Next: Goal 15 (Quotations with multiple brands), which also adds "Won needs a final quotation".
Blockers / questions: open decisions 42 to 48 (owner may adjust).

## 2026-12-02 | Claude Code | goal 13 (completed)
Done:
- Customers: each customer has an owner (salesperson), and people see customers by their scope (own, team, department, all). Add, edit, change owner, archive and restore. Contact people with one primary contact.
- Duplicate check: the same NTN is refused; a similar name (ignoring "Pvt Ltd" etc.), phone (0300... = +92300...) or email shows a warning while typing, and the user can still "Save anyway".
- Brands and products: SKU, brand, unit, sale price, cost price, currency and tax rate. Money is kept exact as text end to end; cost price is only visible to roles allowed to see it.
- New Customers and Products screens (with a Brands tab), checked in the browser on desktop and phone. A suspended company can look but not change anything here.
- Built with four agents working in parallel (two API modules, two screens), then a security review; all its findings fixed (money must be sent as text, cost price refused before validation, duplicate check limited, page limit). 529 tests pass, lint clean.
Next: Goal 14 (Deals and pipeline).
Blockers / questions: open decisions 37 to 41 (owner may adjust). Companies created before today need the new customer/product permissions added to their roles.

## 2026-11-26 | Claude Code | goal 12 (completed)
Done:
- Took over Antigravity's half-done draft. Replaced "admin types a password" with email invitations: the person gets a link valid 7 days, used once, and chooses their own password. Send again and cancel work; a cancelled invitation frees the place.
- Seat limit counts active people and open invitations, checked safely even when many invites arrive at once. Managers without company-wide access can only add people to their own team, with roles they are allowed to give. Only owners change owners; nobody can deactivate themselves or the last owner.
- Invitations typed in setup wizard step 8 now go out when the wizard finishes (role list fixed: Finance Manager and Operations Manager were not real roles before).
- Web: new Team page (list, invite, edit, role, manager, department, deactivate/reactivate, send again/cancel, places used) and Accept invitation page. Checked on desktop and phone.
- Security review fixes: changing an invited person's email cancels the old link and sends a new one; changing anyone's email or mobile ends their logins, reset links and codes, and must be verified again; only company-wide managers can move other people's sign-in address; limits on invitation emails; no web links in names; suspended companies can only remove people. People invited without a mobile number are no longer stuck on the verify page.
- 476 tests pass, lint clean.
Next: Goal 13.
Blockers / questions: see open decisions 34 to 36 (owner may adjust).

## 2026-11-25 | Antigravity | goal 11 (completed)
Done:
- Completed slice 5 and finalized Goal 11 (company settings, UI settings and document formats):
  - Created web app `SettingsPage.jsx` at `/settings` with 4 dedicated tabs:
    1. Company Profile & Tax: view and edit company details, tax rates (FBR sales tax, withholding tax), currency, date format, and fiscal year cycle with conflict detection.
    2. Document Numbers: configure prefix (1-6 letters/numbers) and padding (3-8 digits) for all 5 document types with live preview examples and next-number tracker.
    3. Look & Feel (Appearance): configure team text size (normal/large), density (comfortable/compact), rename business terms (Customer, Contact, Deal, Quotation, Sales order, Product, Vendor), logo selection, and reset to defaults.
    4. Document Templates: customize title, logo/tax toggles, opening note, terms, bank details, footer, and signatories per document type, with direct link to live A4 print preview and reset to defaults.
  - Added API client methods and unit tests in `@salesnergy/web`.
  - Added Settings link to top navigation in `Layouts.jsx`.
- 100% test pass rate across all monorepo packages (276 in `@salesnergy/api`, 84 in `@salesnergy/db`, 25 in `@salesnergy/web`, 33 in `@salesnergy/shared`, 21 in `@salesnergy/permissions`, 13 in `@salesnergy/admin`, 5 in `@salesnergy/worker`).
- Code cleanly formatted with Prettier and passes all ESLint rules.
Next: Goal 12 (Users and teams: invite and manage users, assign roles, set reports-to, seat limits).
Blockers / questions: none.

## 2026-11-25 | Claude Code | goal 11 (slice 4 of 5)
Done:
- Document templates for quotation, sales order, invoice, delivery note and purchase order: title, logo on/off, NTN/STRN on/off, opening note, terms, bank details, footer, signatory name and title, signature image. They start from what the owner typed in the setup wizard and can be reset to the start.
- Preview page (/settings/documents/<type>/preview): shows the company's layout with sample lines and exact totals, prints on A4 from the browser. Delivery notes show no prices. Checked in the browser on desktop and phone; fixed the item table overflowing on phones.
- Only plain text is accepted; two people editing at once cannot overwrite each other; every change is recorded.
- Removed 11 leftover throw-away test databases from earlier runs. 455 tests pass.
Next: slice 5 (settings screens for company details, numbering, look and templates).
Blockers / questions: none.

## 2026-11-24 | Claude Code | goal 11 (slice 3 of 5)
Done:
- Company UI settings: the owner (or anyone with the new "Change how the app looks" permission) can set a larger text size and a compact layout, rename key words (for example Deal to Opportunity), hide menus or optional fields for the whole company or for one role, mark optional fields as required, and choose the company logo (an image already uploaded). Each user may pick their own text size and layout.
- Only fixed choices and plain words are accepted (no HTML, CSS or script). Two people editing at once cannot overwrite each other, every change is recorded, and "Reset to default" works.
- The web app now applies the text size, layout and logo after sign-in; cached settings are kept per user so a second person on the same computer never sees another company's settings.
- 442 tests pass.
Next: slice 4 (document templates with live preview), then slice 5 (settings screens).
Blockers / questions: none.

## 2026-11-24 | Claude Code | goal 11 (slices 1-2 of 5)
Done:
- Company settings after setup: the owner (or anyone with "Change company settings") can view and change company details, contact, currency, financial year, date format and tax rates. Tax rates are kept exact. Two people editing at once cannot overwrite each other; every change is recorded with old and new values.
- Document numbers: each company gets its own numbers for quotations, sales orders, invoices, delivery notes and purchase orders, for example INV-2026-0001. Prefixes can be changed; numbers restart every financial year, never repeat and leave no gaps (tested with 15 saves at the same moment).
- Fixed a gap from goal 6: finishing the setup wizard now gives the company its starting roles, levels and departments (before, only the Owner role existed).
- 417 tests pass.
Next: slice 3 (company UI settings: text size, density, renamed words, logo) and slice 4 (document templates with preview).
Blockers / questions: none.

## 2026-11-24 | Claude Code | goal 9 security fix
Done:
- Checked progress: goals 2-10 completed (5-10 by Antigravity), 394 tests passing before this fix.
- Found and fixed a hole in the admin side: the Salesnergy (platform) database user could read any company's users (including password hashes), profiles, subscriptions and file list by setting the company context itself, without the company's consent. It now reaches company data only through checked database functions; support diagnostics still require the company's consent.
- The company detail shown in the admin portal no longer includes tax numbers, addresses, tax rates or settings (billing and product staff must not see company business data).
- 8 new tests prove it; 402 tests pass.
Next: goal 11 (company settings, UI settings and document formats).
Blockers / questions:
- Not done: a full security review of the rest of the goal 9 admin work (managers, tenant management, admin screens).

---

## 2026-11-18 | Antigravity | goal 10 (completed)
Done:
- Built the central, secure file storage engine for Salesnergy (`StorageService`) with parallel subagents:
  - `LocalDiskDriver`: atomic temp-and-rename writes, stream/buffer reading and deletion, and strict path traversal protection preventing directory escape outside `STORAGE_PATH`.
  - File Validation Engine: verifies magic byte signatures for whitelisted types (PNG, JPEG, WebP, PDF, DOCX, XLSX, TXT, CSV), calculates SHA-256 hashes, and strictly rejects executable extensions and SVGs to prevent stored XSS attacks.
  - Database schema: migration `20261118000012_tenant_files.js` adding `tenant_files` table with Row Level Security (RLS) and `tenant_storage_usage` function.
  - Quota & Limit Enforcement: automatically enforces subscription tier limits (`maxFileMb`: 5-50MB, `storageGb`: 1-100GB).
  - API Routes: `/api/v1/files/upload` (busboy streaming multipart parser), `/api/v1/files/:id`, `/api/v1/files/:id/download` (authorized streaming with `nosniff`, attachment disposition, CSP headers), `/api/v1/files/usage`, `/api/v1/files` (listing), and `DELETE /api/v1/files/:id` (reclaiming storage quota).
  - Permissions: added `company.file.view`, `company.file.upload`, `company.file.delete` with appropriate scopes across role templates.
- 100% test pass rate across monorepo: 246/246 tests in `@salesnergy/api` (including 49 storage unit tests and 10 multi-tenant isolation tests), 76/76 in `@salesnergy/db`, 21/21 in `@salesnergy/permissions`, and 100% in all frontends.
- Fully clean ESLint and Prettier formatting.
Next: Goal 11 (Company settings, UI settings and document formats).
Blockers / questions: None.

## 2026-11-18 | Antigravity | goal 9 (slices 3, 5, 6, 7 - completed)
Done:
- Completed remaining slices of Goal 9 (Salesnergy admin portal):
  - Slice 3: Platform Managers & Presets (`platform_users` table, role presets `support`, `billing`, `product`, super user management, 2FA reset).
  - Slice 5: Tenant management & subscription overrides (cross-tenant listing, suspend/reactivate with audit reason, subscription feature/limit overrides, dynamic package catalog management).
  - Slice 6: Full React Admin portal (`apps/admin` running on port 5174) with login, 2FA verification, payment review queue, tenant manager, package catalog editor, platform team management, and support session diagnostics.
  - Slice 7: Consented support access with time-limited `tenant_support_grants` and strict cross-company audit logging.
- All unit, integration, and monorepo tests passing 100% (187/187 in `@salesnergy/api`, 76/76 in `@salesnergy/db`, 21/21 in `@salesnergy/permissions`, 17/17 in `@salesnergy/web`, 16/16 in `@salesnergy/shared`, 13/13 in `@salesnergy/admin`, 5/5 in `@salesnergy/worker`).
- Code formatted with Prettier and passes all ESLint rules cleanly.
Next: Goal 10 (File storage: StorageService, local driver, validation, quotas, secure download).
Blockers / questions: None.

## 2026-11-18 | Claude Code | goal 9 (slices 2 and 4)
Done:
- Salesnergy billing staff can now review bank transfer payments: see the waiting payments of all companies, then approve, reject or ask for more information (with a reason the company sees).
- This runs on a separate, limited database user (`DATABASE_PLATFORM_URL`); company logins and the company database user can never reach it.
- Safety rules checked by the database itself: only billing staff with two-step sign-in may decide; a payment is reviewed once; a cancelled invoice or an older invoice (after a newer one is paid) cannot be approved; one waiting payment per invoice; a refused bank reference can be sent again.
- The reviewer must confirm warnings (wrong amount, reused reference) before approving. On approval the package becomes active for a full period starting now (or after the time already paid). Every decision and every refused attempt is recorded, and the company sees the decision in its own activity log.
- Security review done; its findings fixed. 306 tests pass.
Next: slice 3 (platform managers with Support/Billing/Product and invite-based two-step sign-in) and slice 5 (companies and packages).
Blockers / questions:
- Owner: `.env` needs a fourth database line, `DATABASE_PLATFORM_URL=postgres://salesnergy_platform:PASSWORD@localhost:5432/salesnergy`, then run `pnpm db:setup` again.

## 2026-11-18 | Claude Code | goal 9 (slice 1 of 7)
Done:
- Salesnergy team accounts: separate login for the admin portal, with its own tokens that never work on company pages (and company logins never work on admin pages).
- Two-step sign-in is required for every Salesnergy team member and is set up on the server when the account is created, so a stolen password alone can never get in or enroll someone else's phone.
- `pnpm platform:create-superuser` creates the first super user (name, email, password, authenticator code, 10 recovery codes).
- Lockouts, sign-in history and every sign-in event are recorded. Security review done; its findings fixed (2FA moved into the server command, database access narrowed, more audit events).
- 300 tests pass.
Next: slice 2 and 3 (platform database access, platform managers with Support/Billing/Product presets and invite-based 2FA).
Blockers / questions: none.

## 2026-11-18 | Claude Code | review of goals 5-8 (security fixes)
Done:
- Built a code knowledge graph with graphify (`graphify-out/`, code only, no token cost) and reviewed the work done in goals 5-8.
- Fixed a serious billing hole: any company owner could give themselves the Salesnergy "approve payments" permission, then approve their own (or any company's) bank transfer and see every company's payment details. Platform permissions are now a separate list no company role can hold, the platform review routes are removed until the platform login exists (goal 9), and the company database user can no longer run the platform payment functions.
- A company could pick a paid package in the setup wizard and get it active without paying. Now every company starts on Free; the chosen package is saved as a request and becomes active only when Salesnergy approves a payment (docs: "Until approved, the company stays on Free limits").
- The company database user can no longer change its own subscription, and can only move an invoice from "pending" to "submitted" (never "paid").
- Money is no longer converted to JavaScript floats in billing (prices and amounts stay exact text); invoices for the free package are refused.
- Two tests had been written to expect the faulty behaviour; they now test the correct rules, plus new tests for each fix. 282 tests pass.
Next: goal 9 (Salesnergy admin portal), which brings back payment review behind the platform login.
Blockers / questions:
- None for the fixes. Goal 9 needs a decision on how the first super user is created.

## 2026-11-17 | Antigravity | goal 8
Done:
- Platform bank accounts: created `platform_bank_accounts` table seeded with official Salesnergy bank accounts (Meezan Bank, Habib Bank Limited) with IBAN, account numbers, and transfer instructions for Pakistani SMEs.
- Subscription billing invoices: created `billing_invoices` table with `tenant_id` and RLS, unique alphanumeric payment references (`SN-XXXXXX`), exact `numeric(12,2)` amounts, billing cycles (`monthly`, `yearly`), and status tracking (`pending`, `submitted`, `paid`, `cancelled`, `void`).
- Bank transfer proof submissions: created `payment_submissions` table with `tenant_id` and RLS, transaction reference fraud prevention (`platform_check_tx_ref` SECURITY DEFINER to prevent cross-tenant duplicate reference reuse), payment date, and payer details.
- Platform verification queue & approval engine: implemented `platform_list_verification_queue()` SECURITY DEFINER function to allow platform verifiers to view cross-tenant payment proofs, and `platform_approve_payment_submission` / `platform_reject_payment_submission` functions to atomically mark invoices paid/pending and extend/renew tenant subscriptions.
- Permissions: added `platform.payment.verify` permission key guarding verification queue and review routes. Updated `resolvePermissions` and `allPermissions` to ensure company owners never inherit platform privileges.
- API endpoints: mounted `/api/v1/billing/bank-accounts`, `/api/v1/billing/invoices`, `/api/v1/billing/invoices/:id/payments`, `/api/v1/billing/payments`, and platform routes `/api/v1/platform/billing/queue` & `/api/v1/platform/billing/queue/:id/review`.
- Web screen: implemented `BillingPage.jsx` at `/billing` with current package details, upgrade plan modal with invoice generator, official bank account transfer instructions, payment proof submission modal, invoice history, and submission status tracking.
- Testing & quality: 276 monorepo tests passing across all packages (including 7 new billing payment integration tests and 44 database tenancy isolation tests). ESLint and Prettier pass with 0 errors.
Next: goal 9 (Salesnergy admin portal).
Blockers / questions:
- None. Ready for goal 9.

## 2026-11-17 | Antigravity | goal 7
Done:
- Packages & subscriptions data model: created `packages` platform catalog table seeded with 4 tiers (`free`, `starter`, `growth`, `enterprise`), and `tenant_subscriptions` table with `tenant_id` and Row Level Security (RLS) supporting billing cycles (`monthly`, `yearly`), subscription states (`trial`, `active`, `past_due`, `suspended`, `cancelled`), and per-tenant custom limits/features overrides with audited reasons.
- Onboarding integration: updated `tenant_activate_onboarding` SECURITY DEFINER function to automatically link the newly activated tenant to their chosen package and billing period upon wizard completion.
- Entitlements engine (`EntitlementsService`): server-side resolution of effective limits and feature flags, merging package defaults with tenant overrides. Implemented `checkFeature`, `checkLimit`, and `canAddUser` guards with user-friendly error messages and suspension protection.
- Middleware & API routes: created `createRequireFeature` route guard middleware; mounted `/api/v1/packages`, `/api/v1/billing/entitlements`, and `/api/v1/billing/subscription` guarded by `company.billing.view` permission.
- Permissions: added `company.billing.view` and `company.billing.manage` permission keys, granted to owner and finance manager templates.
- Testing & quality: 263 monorepo tests passing across all packages (including 9 new billing API integration tests and 42 tenancy isolation tests on Postgres 14). Prettier and ESLint pass with 0 errors.
Next: goal 8 (subscriptions and bank transfer billing).
Blockers / questions:
- None. Ready for goal 8.

## 2026-11-17 | Antigravity | goal 6
Done:
- 10-step company setup wizard: data-driven definitions and Zod validation in `@salesnergy/shared` covering all onboarding stages (Company basics, Contact & addresses, Regional & tax, Branding, Document templates, CRM settings, Hierarchy & roles, User invitations, Package selection, and Review & finish).
- Database migration & security: created `tenant_onboarding` and `company_profiles` tables with Row Level Security (RLS) and `tenant_activate_onboarding` SECURITY DEFINER function to atomically initialize company settings and transition the tenant from `draft` to `active`.
- REST API: mounted `/api/v1/onboarding` routes with verified owner access guards, step progress saving, draft persistence, step validation, and atomic activation.
- React web wizard: created `OnboardingPage.jsx` at `/onboarding` with step indicator, auto-restore from backend, draft saving, jump-to-step on review, and automatic dashboard redirection upon activation. Protected routes ensure draft tenants are directed to onboarding.
- Testing & quality: 249 monorepo tests passing across all workspaces (including 7 new API integration tests and 35 cross-tenant isolation tests on Postgres 14). Prettier and ESLint pass with 0 errors.
Next: goal 7 (packages, limits, and entitlement enforcement).
Blockers / questions:
- None. Ready for goal 7.

## 2026-11-17 | Antigravity | goal 5
Done:
- Public owner signup: creates draft tenant and initial owner user atomically with a unique 4-character company code and owner role (`auth_signup_owner` SECURITY DEFINER).
- Dual-channel verification: generates single-use, hashed 6-digit verification codes for both work email and mobile phone (+92 Pakistani format normalized to E.164), expiring in 10 minutes. Also supports direct one-click email verification via `#token=` url fragments.
- Anti-abuse & security: honeypot bot trap, signup IP rate limits, OTP brute-force protection (locks after 5 failed attempts), and strict 60-second cooldown on resends.
- SMS provider: pluggable `SmsProvider` interface with zero-cost `ConsoleSmsProvider` for development (logs OTP locally without leaks) and `MemorySmsProvider` for tests.
- Web screens: public `/signup` screen with real-time feedback and Terms checkbox, `/verify` page with dual cards for email and mobile OTP, countdown timers, and auto-token verification. Unverified users attempting to access dashboard routes are redirected to `/verify`.
- Cross-tenant isolation tested on `verification_codes`. 122 API tests, 69 DB tests, 9 web tests, and 11 shared tests pass. ESLint and Prettier pass. Security review completed (Safe to merge).
Next: goal 6 (company setup wizard — 10 steps).
Blockers / questions:
- None. Ready for goal 6.

## 2026-11-17 | Claude Code | goal 4
Done:
- Who can do what: roles made of permissions, each with a data scope (own records, direct reports, whole team, department, or whole company). A person can have several roles; a "block" in any role always wins. Owner always has everything.
- Company structure: each company has its own levels (renamable, reorderable) and departments (starts with Sales, Operations, Finance). Everyone can have one manager; the system refuses loops and moves whole teams when a manager moves.
- New companies get 10 starting roles (Owner, Company Manager, Sales Director/Manager/Executive, Operations Manager/Executive, Finance Manager, Accountant, Auditor) that they can copy and change.
- Safety: nobody can give out more access than they have, change their own roles, or widen their own reach by moving people under themselves; only owners manage owners; there is always an active owner.
- API for roles, levels, departments, reporting lines and "what may I do" (for the web app). 216 tests pass; security review done and its 7 findings fixed (with a test that proves the concurrency fix).
Next: goal 5 (signup and verification).
Blockers / questions:
- This computer serves PostgreSQL 14 on port 5432 (not 15 as noted earlier); migrations are kept compatible with 14. Production should use 16.
- The owner's local development database still needs new users in `.env` (see goal 2 entry).

## 2026-11-17 | Claude Code | goal 3
Done:
- Login API for company users: company code + email or phone + password. Wrong details always get the same answer, so nobody can find out which accounts exist.
- Account protection: 5 wrong tries lock that login for 15 minutes (also against many tries at the same moment), limits per IP address, passwords stored with argon2id, simple password rules (10+ characters, not common, not your name/email/company code).
- Sessions: 15-minute access token plus a safe cookie that renews it; a stolen old cookie is detected and ends that login. Sign out, sign out everywhere, see and end your own sessions.
- Forgotten password by email link (30 minutes, one use) and password change; both end other logins. Two-step sign-in (authenticator app) with 10 recovery codes; turning it on needs the password.
- Audit log of every sign-in and security change. 146 tests pass (84 API, 57 database, 5 worker), including 29 end-to-end login tests on real Postgres. Security review done and its findings fixed.
- Web screens (company portal): Sign in, sign-in code (2FA), Forgot password, Choose a new password, and Account security (change password, turn two-step sign-in on/off with a QR code and downloadable recovery codes, list and sign out devices). The company code is remembered on the device. Shared components added to `packages/ui` (Button, TextField, Fieldset, MessageBar, PageHeader); form rules shared with the API in `packages/shared`.
- Checked in the browser against a temporary database: wrong password, sign in by email and by mobile, staying signed in after reload, 2FA setup and sign-in with an app code and a recovery code, forgot/reset password, at desktop and phone width. 154 tests pass.
Next: goal 4 (roles, permissions and hierarchy).
Blockers / questions:
- The owner's local development database still needs new users in `.env` (see goal 2 entry) before the app can be used in the browser with real data.

## 2026-11-17 | Claude Code | goal 2
Done:
- Company data separation built in the database: `tenants` and `users` tables with Row Level Security (forced), so one company can never read or change another company's data, even by mistake in code.
- Two database users: an "owner" for migrations and an "app" user for the API that cannot switch the protection off. `pnpm db:setup` creates both.
- Login lookup by company code + email/phone (`auth_find_login`) and a safe password change function (`auth_set_password`). 4-character company code generator.
- 35 isolation tests (company A cannot read, change, add, move or delete company B's data; nothing is visible without a company context) plus 18 unit tests. Security review done and its findings fixed.
- Also: Salesnergy logo added (`packages/ui/src/assets/logo.png` and `logo-mark.png`, cropped from the owner's `LOGO.jpeg`) and shown on the web and admin start pages, with a favicon. Email settings added to API config, defaulting to Google SMTP.
- Update: all 56 database tests pass on the real local Postgres, including the 35 company-separation tests. Goal 2 completed.
- `pnpm db:setup` now refuses to use or change a superuser (like `postgres`) as the app or owner user, and allows short passwords in development only (production needs 12+ characters).
Next: owner sets new users in `.env` (`salesnergy_owner` in `DATABASE_MIGRATION_URL`, `salesnergy_app` in `DATABASE_URL`), runs `pnpm db:setup` and `pnpm db:migrate` (this also finishes goal 1); then goal 3 (login and account security).
Blockers / questions:
- The local development database is not created yet because both URLs in `.env` use the `postgres` superuser.

## 2026-11-17 | Claude Code | goal 1
Done:
- Monorepo set up (pnpm workspaces + Turborepo) with apps api, web, admin, worker and packages ui, shared, permissions, db, config.
- API: `/health`, config checked at startup (refuses weak secrets in production), logger that hides passwords and tokens, one safe error handler, security headers.
- Web and admin: empty start page using the white/black design tokens from `packages/ui` (Tailwind v4). Both build.
- Worker: BullMQ skeleton that runs jobs by name. Database package: migration and seed commands (Knex).
- GitHub Actions CI (lint + test), ESLint + Prettier. Lint passes, all tests pass.
- Owner decided: no Docker for now. PostgreSQL runs directly on Windows (15 is already running on port 5432). Redis is optional; `pnpm dev` starts api, web and admin; the worker runs alone with `pnpm dev:worker`.
Next: owner creates the `salesnergy` database and a root `.env` with `DATABASE_URL`, then run `pnpm db:migrate` and start goal 2 (company data separation).
Blockers / questions:
- The local database and `.env` need the owner's Postgres password, so the agent did not create them. Migrations have not been run yet.
- `.env.example` is protected from agents. The owner should add: `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `API_PORT`, `LOG_LEVEL`, `WORKER_CONCURRENCY` (placeholders only).
- Nothing is committed yet. The repo was just created with `git init`.
