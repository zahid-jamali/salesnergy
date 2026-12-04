# Goal 19 plan: Accounting core and invoicing

Covers: chart of accounts, fiscal periods and period lock, general ledger, manual journals, customer invoices, credit notes, tax lines.
Sources: `docs/product/sales-and-quotations.md` (Finance), `docs/rules/money-accounting.md`. Decisions where the docs are silent: `open-decisions.md` (80+). Tax rates are company data; a tax consultant must confirm them before launch.

## Decisions
1. **Finance is a package feature** (`features.finance`): every route here signs in, checks the feature (403 `FEATURE_NOT_IN_PACKAGE`) and permission; writes also `requireWritable`. Reuse the operations pattern in `apps/api/src/app.js` (sign-in + `requireFeature`).
2. **Chart of accounts** (`gl_accounts`): code (unique), name, type (`asset`, `liability`, `equity`, `income`, `expense`), optional parent, `is_system` (system accounts cannot be deleted or change type), `is_active`. Seeded for every company (migration for existing ones, setup finish for new ones) with a small Pakistani SME chart, including system accounts: Accounts Receivable, Sales, Sales Returns, Sales Tax Payable, Withholding Tax Receivable, Cash, Bank, Inventory, Cost of Goods Sold, Accounts Payable, Retained Earnings, Rounding.
3. **Fiscal periods** (`fiscal_periods`): one per month, generated for a fiscal year from `fiscalYearStartMonth` on first use. Status `open` or `locked`. Postings into a locked period are refused (DB trigger + service), unlocking needs `finance.period.manage` and is audited.
4. **Journal entries** (`journal_entries` + `journal_lines`): number from `next_document_number('journal')`, date, period, memo, source (`manual`, `invoice`, `credit_note`, `reversal`), source id, status `posted`. Lines: account, debit or credit (numeric(18,2), exactly one > 0), memo, currency (base currency only in this goal). **Debits = credits** checked in code and by a deferred constraint trigger. Posted entries are never edited or deleted: a mistake is fixed with a **reversal** entry (same lines swapped, linked to the original, original marked `reversed`).
5. **Posting engine** (`apps/api/src/modules/accounting/posting.js`): one function `postEntry(trx, { date, memo, source, sourceId, lines })` used by everything; it checks balance, period open, accounts active, writes entry + lines, audit. Idempotent per (source, sourceId): posting the same document twice returns the existing entry.
6. **Invoices**: made from a sales order (confirmed or later, not cancelled; lines and prices copied from the order, partial invoicing of remaining quantities allowed) or from a delivery note's delivered quantities. Number from `next_document_number('invoice')`. Draft (editable: dates, due date, notes) → **post** (locks it, posts: Dr Accounts Receivable = total; Cr Sales = net; Cr Sales Tax Payable = tax) → `posted`, then `partially_paid` / `paid` in goal 20. Totals with the shared decimal engine; tax per line from the order line; invoice in the order currency converted to the base currency with a rate entered at posting when different (stored). When an order is fully invoiced its status becomes `invoiced` (version bump + audit), as goal 18 does for deliveries.
7. **Credit notes**: against one posted invoice, for some lines/quantities (never more than invoiced minus already credited). Number `next_document_number('credit_note')`. Post: Dr Sales Returns, Dr Sales Tax Payable, Cr Accounts Receivable. Reduces the invoice's open amount.
8. **Tax lines**: each posted invoice/credit note stores its tax per rate (`document_tax_lines`: rate, taxable amount, tax amount) for the goal 21 tax report. Rates come from the order lines (company default from settings). Withholding tax is recorded when payments arrive (goal 20).
9. **Ledger**: `GET /ledger?accountId&from&to` running balance from posted lines; `GET /trial-balance?asOf` (full reports in goal 21).
10. Money: numeric(18,2) in the DB, text in JSON, decimal.js in code; round half-up only at line amounts.

## Permissions (unscoped; finance is a company-wide team)
`finance.account.view`, `finance.account.manage`, `finance.period.manage`, `finance.journal.view`, `finance.journal.post` (manual journals and reversals), `finance.invoice.view`, `finance.invoice.manage` (make, edit drafts, post invoices and credit notes).
Templates: Company Manager and Finance Manager all; Accountant all except `finance.period.manage` and `finance.account.manage`; Auditor all `*.view`. Sales roles get no finance permission (decision 80).

## REST (under /api/v1, `{ data }`, money as text)
Accounts: GET/POST `/gl-accounts`, PATCH `/gl-accounts/:id`. Periods: GET `/fiscal-periods?year=`, POST `/fiscal-periods/:id/lock`, `/unlock`. Journals: GET `/journals`, GET `/journals/:id`, POST `/journals` (manual, posts immediately), POST `/journals/:id/reverse`. Ledger: GET `/ledger`, GET `/trial-balance`.
Invoices: GET `/invoices`, POST `/invoices` (`{ salesOrderId, lines?: [{ salesOrderLineId, quantity }] }` or `{ deliveryNoteId }`), GET/PATCH `/invoices/:id`, POST `/invoices/:id/post` (`{ version, baseRate? }`), POST `/invoices/:id/cancel` (draft only). Credit notes: GET `/credit-notes`, POST `/credit-notes` (`{ invoiceId, lines: [{ invoiceLineId, quantity }], reason }`), GET `/credit-notes/:id`, POST `/credit-notes/:id/post`.
Print: invoices use the goal-11 document layout (`invoice` template); posted only.

## Work list
1. Accounting core (one agent): migration 25 (accounts, periods, journals, triggers, seeds, `credit_note` and `journal` document types), permissions, shared schemas, posting engine, accounts/periods/journals/ledger API, mounts, tests.
2. Then in parallel: invoicing API (invoices, credit notes, tax lines, order status sync, print endpoint) and web (accounts, periods, journals, ledger, invoices, credit notes, print).
3. Security review, fixes, docs.
