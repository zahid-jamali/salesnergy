# Phase 1 goals and progress

This file is the single progress tracker. Agents update it with the `update-progress` skill. The project owner copies the status into the management proposal.

Status values: `Not started`, `In progress`, `Completed`, `On hold`. Effort: Medium or Large (relative size, not time).

**Phase 1 progress: 14 of 26 goals completed.**

| No. | Goal | Covers | Effort | Status | Notes |
|---|---|---|---|---|---|
| | **A. Foundation** | | | | |
| 1 | Project setup and foundation | Monorepo, environments (Postgres, Redis, Mailpit), automatic checks, database setup, base application structure | Medium | In progress | Code, lint and 22 tests done. No Docker (owner's choice). Pending: create the local database and `.env`, run `pnpm db:migrate`, add new keys to `.env.example`, first commit |
| 2 | Company data separation | Tenant design with Row Level Security, tenant context, isolation test harness | Large | Completed | RLS on tenants and users, owner/app database roles, `withTenant`, login lookup, safe password change. 56 db tests pass on real Postgres (35 cross-company isolation tests). Security review done |
| 3 | Login and account security | Login (email or phone), password rules, reset, 2FA, sessions, lockout, audit log | Large | Completed | API and web screens done: sign in with company code, 2FA step, forgot and reset password, account security (change password, 2FA with QR code and recovery codes, signed-in devices). Tested on real Postgres and in the browser at desktop and phone width. Security review done and fixed |
| 4 | Roles, permissions and hierarchy | Permission engine, data scopes, field-level access, flexible company hierarchy and visibility | Large | Completed | Permission engine (union of roles, deny wins, 5 data scopes, field-level helper), template roles, company-defined levels and departments, reporting lines with loop protection, anti-escalation rules, API. 44 access and hierarchy tests on real Postgres. Security review done and fixed. Screens come in goals 6 and 12 (owner decision) |
| | **B. Signup, company setup and billing** | | | | |
| 5 | Signup and verification | Owner signup, email and mobile verification codes, abuse protection | Medium | Completed | Atomic signup with draft tenant, hashed 6-digit email & SMS verification codes, link token support, rate limits, ConsoleSmsProvider, and web screens (/signup, /verify). 122 API tests pass, cross-tenant isolation verified, security review passed |
| 6 | Company setup wizard | Multi-step wizard with saved progress (10 steps, see company-onboarding.md) | Large | Completed | 10-step wizard metadata & validation in @salesnergy/shared, tenant_onboarding & company_profiles tables with RLS and tenant_activate_onboarding function, REST API (/api/v1/onboarding), React web wizard (/onboarding) with step navigation & review, 249 tests passing |
| 7 | Packages and limits | Packages, limits, feature flags, entitlement enforcement | Large | Completed | Platform packages catalog with seeded tiers (free, starter, growth, enterprise), tenant_subscriptions with RLS and per-tenant overrides, EntitlementsService engine, requireFeature route guard middleware, /api/v1/packages & /api/v1/billing/entitlements, 263 tests passing |
| 8 | Subscriptions and bank transfer billing | Invoices, payment proof, verification queue, renewals, reminders, grace and suspension | Large | Completed | Platform bank accounts (Meezan, HBL) for manual transfer, tenant-scoped billing invoices (SN-XXXXXX) with exact numeric amounts, payment proof submission with duplicate tx check, platform verification queue (SECURITY DEFINER), approve/reject functions updating subscriptions, BillingPage UI screen, 276 tests passing |
| 9 | Salesnergy admin portal | Super user and platform managers, tenants, packages, payments, support tools | Large | Completed | All 7 slices completed: platform login with mandatory 2FA, platform managers with role presets, super user CLI, separate platform database user with SECURITY DEFINER functions, payment review queue, cross-tenant management & overrides, package catalog management, consented time-limited support diagnostic access, and React admin frontend (apps/admin on port 5174). 100% tests passing across monorepo |
| 10 | File storage | StorageService, local driver, validation, quotas, secure download | Medium | Completed | StorageService with LocalDiskDriver (atomic writes, path traversal prevention), magic byte validator (PNG, JPEG, WebP, PDF, DOCX, XLSX, TXT, CSV; SVG & executables strictly rejected), tenant_files table with RLS, tenant_storage_usage function, quota enforcement against package storageGb & maxFileMb, authorized streaming download routes with security headers, cross-tenant isolation verified with real Postgres tests (246 API tests passing, 394+ monorepo tests passing) |
| 11 | Company settings, UI settings and document formats | Company profile, numbering, tax, currencies, company UI config, quotation/invoice/delivery/PO templates and PDFs | Large | Completed | All 5 slices completed: company profile and tax settings API, gap-free document number series with yearly reset, company UI settings (text size, density, renamed words, menus/fields per role, logo), document templates with live printable A4 preview, and SettingsPage in the web app (/settings) covering profile, numbering, appearance, and templates. 455+ tests pass |
| 12 | Users and teams | Invite and manage users, assign roles, set reports-to, seat limits | Medium | Completed | Started by Antigravity, finished by Claude Code. Invite by email (7-day single-use link, person picks own password), resend/cancel, edit, deactivate/reactivate, role, manager and department, seat limit (people + open invitations), wizard step 8 invites sent on finish. Team page (/team) and Accept invitation page (/accept-invite). Security review done and fixed. 476 tests pass |
| | **C. Sales** | | | | |
| 13 | Customers, contacts and products | Customers, POCs, brands, products and prices, duplicate checks | Medium | Completed | Customers with owner-based visibility, contact people (one primary), archive/restore, duplicate check (same NTN refused; similar name, phone or email warns with "Save anyway"). Brands and products with exact prices; cost price only for permitted roles. Customers and Products screens. Security review done and fixed. 529 tests pass |
| 14 | Deals and pipeline | Stages, board view, activities, history, files | Large | Completed | Pipeline stages per company (editable, one Won and one Lost), deals with owner-based visibility, board (drag or "Move to") and list views with filters in the address, Lost needs a reason, timeline with notes, calls, meetings, tasks and files. "Won needs a final quotation" comes with goal 15. Security review done and fixed, including file privacy. 590 tests pass |
| 15 | Quotations with multiple brands | Sections, optional items, versions, approvals, PDF, correct totals | Large | Completed | Sections per brand (Included / Optional / Selected / Declined), optional items never added to the total, exact totals engine (decimal.js) with currency conversion, versions with revise, approval for big discounts or low margin (nobody approves their own work), Draft → Approved → Sent → Accepted (final, locked), print page for PDF, Won needs an accepted quotation. Security review done and fixed. 582 tests pass |
| 16 | Sales orders and targets | Order from final quotation, 3/6/12 month targets down the hierarchy, progress | Large | Not started | |
| | **D. Operations** | | | | |
| 17 | Vendors, purchase orders and stock | Vendors, POs with approval, goods receipt, serials, basic stock | Large | Not started | |
| 18 | Delivery notes | Partial delivery, proof, returns, order status sync | Medium | Not started | |
| | **E. Finance and accounts** | | | | |
| 19 | Accounting core and invoicing | Chart of accounts, periods, ledger, journals, invoices, credit notes, tax lines | Large | Not started | |
| 20 | Payments, bills and expenses | Receipts, cheques, vendor bills and payments, expenses, petty cash | Large | Not started | |
| 21 | Bank, tax and financial reports | Bank reconciliation, tax tracking, trial balance, P&L, balance sheet, ageing | Large | Not started | |
| | **F. Reports, staff tools and launch** | | | | |
| 22 | Reports, dashboards, import and export | Reports (REST), dashboards (GraphQL, read-only), Excel/CSV export and import | Large | Not started | |
| 23 | Daily work tools | My Desk, to-do, calendar, notes, shared files, announcements | Large | Not started | |
| 24 | Chat and notifications | Real-time internal chat, channels, notification centre | Large | Not started | |
| 25 | Security review and testing | Isolation, permission, payment and accounting tests, fixes | Large | Not started | |
| 26 | Server set-up, backups and launch | Production server, backups, monitoring, pilot with real companies | Medium | Not started | |

## Scope notes
- Goal 4 and 12 include the flexible hierarchy (`docs/product/roles-and-hierarchy.md`).
- Goal 11 includes owner-controlled company UI settings (`docs/product/company-ui-settings.md`).
- Goal 22 includes GraphQL read-only dashboards.
- Phases 2 to 6 are not started and have no goals yet. They are defined after Phase 1 is approved.
