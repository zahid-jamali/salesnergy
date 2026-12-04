# Packages, subscriptions and billing

## Packages (set by the super user in the admin portal)
Nothing about packages is hardcoded. A package has: code, name, description, status (draft/active/archived), visibility (public/private), price per cycle in PKR (monthly/yearly), trial days, optional extra seat price.

**Limits (numbers):** max users, storage (GB), max file size, audit retention days, import row limit, chat history days, optional max customers/products.
**Features (on/off):** sales, operations, finance modules; multi-brand quotations; targets; approvals; custom roles; import/export; advanced reports; audit log; company UI settings; to-do, calendar, notes, chat, announcements, shared files, calculator.

The super user decides what the Free package includes (how many free users and which features).

Starter, Growth and Enterprise include task reminders, calendar, notes, announcements, shared files and the calculator by default. Each tool has its own feature flag. The calendar flag also controls company holidays. Shared files count toward the company's existing storage and file-size limits.

Starter, Growth and Enterprise also include chat and notifications as independent features. The `chatHistoryDays` package limit sets retention for new messages and defaults to 365 days. Chat attachments count toward the existing storage and file-size limits.

Per-tenant overrides: custom limits, features or price with a reason. Audited.

## Entitlements (enforced on the server)
One `EntitlementsService` answers "can this tenant do X?". It is checked on: inviting or activating users (seat limit), every module and feature route (guard), file upload (storage and file size), imports (row limit), retention jobs. Check permission AND entitlement on every request. Show a clear message: "Your package allows 5 users. Upgrade or deactivate a user."
Downgrade below current usage: that feature becomes read-only. Never delete data automatically.

## Subscription states
`FREE/TRIAL` > `ACTIVE` > `PAST_DUE` (grace period) > `SUSPENDED` (read-only, data safe) > `CANCELLED`. Grace days are a platform setting.
Reminders at 7, 3, 1 days before expiry, on expiry, and before suspension (email and in-app).

## Bank transfer billing (Phase 1 only payment method)
1. Super user stores Salesnergy bank accounts in platform settings.
2. System creates a platform invoice per period with a unique payment reference.
3. Owner pays by bank transfer, then submits: amount, date, bank, transaction reference, payer name, proof file (image/PDF), notes.
4. Statuses: SUBMITTED, UNDER_REVIEW, APPROVED, REJECTED (with reason), NEED_MORE_INFO.
5. Super user or a billing platform manager verifies against the bank statement. Warn on duplicate reference or amount mismatch.
6. Approve: invoice paid, subscription activated or extended, receipt emailed. Reject: owner is told why.
7. Until approved, the company stays on Free limits.
8. Upgrade creates a new invoice for the difference. Downgrade applies at period end. Renewal invoice is created before expiry.

Only `platform.payment.verify` can approve payments. Every action is audited. Payment proofs are private files visible only to the tenant owner/admin and billing staff.
Online gateways, auto-renewal and coupons are Phase 2.
