# Product overview

## What Salesnergy is
A web-based business system that runs a company's whole selling process in one place: customer enquiry, quotation, order, purchase from vendor, delivery, invoice, payment, and company accounts. Built for Pakistani SMEs. First customers: IT resellers and system integrators.

## Principles
1. **Simple.** A new user should work without training. See `docs/design/ui-guidelines.md`.
2. **Secure and separate.** Each company's data is invisible to every other company.
3. **Flexible structure.** Every company has its own hierarchy, roles and look. The system adapts to the company, not the other way round.
4. **Complete for a small company.** One small company can digitalise sales, operations and finance with it.

## Two sides
- **Salesnergy platform side** (our team): `super_user` (full control) and `platform_manager` (limited by permissions). Use the admin portal.
- **Company side** (our customers): owner, then users in the company's own hierarchy. Use the company portal.

## End-to-end flow
1. Company owner signs up, verifies email and mobile number.
2. Owner creates the company in a multi-step wizard (company details, logo, UI, quotation template, CRM settings, hierarchy, users, package).
3. Owner adds users. Each user gets a role (what they can do) and a place in the hierarchy (whose data they can see).
4. Sales executive: customer, contact person (POC), deal, quotation, sales order.
5. Operations: purchase order to vendor, goods received, delivery note.
6. Finance: invoice, payment, ledger, reports.
7. Managers and owner see reports and sales targets (3, 6, 12 months).
8. Subscription: package chosen, bank transfer proof uploaded, our team verifies it.

## Phase 1 scope
Everything above, plus daily tools (to-do, calendar, notes, internal chat, announcements), reports, Excel/CSV import and export, company UI settings, and deployment. Goals are in `docs/planning/phase-1-goals.md`.

## Not in Phase 1
Email and WhatsApp inside CRM, AI agents, Android app, LMS, community forum, online payment gateways, general public API. The owner separately requested the Next.js marketing site and its read-only public package catalogue.

## Language
English UI in Phase 1. Use logical CSS properties so Urdu (right-to-left) can be added later.
