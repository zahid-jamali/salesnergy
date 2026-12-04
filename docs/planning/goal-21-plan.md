# Goal 21 plan: Bank, tax and financial reports

Covers: bank reconciliation, sales tax and withholding tax tracking, trial balance, profit and loss, balance sheet, cash flow (simple), AR and AP ageing, customer and vendor statements, cash book, bank book and day book.
Builds on goals 19–20 (journals, invoices, receipts, bills, payments). The sales tax and withholding summaries are for the company's tax consultant.

## Decisions
1. **Reports use posted journal activity.** Amounts are exact text in the base currency and computed in SQL `numeric`. The original posting and its reversal appear in their respective journal periods. Date filters use the journal date and ageing uses the open balance on the selected date. Reports remain available to suspended companies with the finance feature.
2. **Bank reconciliation**: per bank money account. Import a bank statement as CSV (date, description, reference, amount in or out; max 2 MB / 5,000 rows, values validated, formula characters stripped) or add lines by hand. Each statement line is matched to one or more unreconciled journal lines on that bank account with the same total (manual match; a suggested match by amount ± 3 days). Unmatched bank lines can become a journal (bank charges, profit) through `postEntry` with source `bank_adjustment`. A reconciliation closes a statement with: opening balance, statement closing balance, book balance, difference; it can be closed only when the difference is zero. Closed reconciliations are locked (matches cannot change).
3. **Tax**: sales tax report (output tax from invoices minus credit notes, input tax from bills and expenses, by rate and month, from `document_tax_lines` and journal lines on the tax accounts); withholding report (deducted by customers = receivable, deducted from vendors = payable) by month and party.
4. **Statements of account**: per customer or vendor between dates: opening balance, each invoice/credit note/receipt (or bill/payment), running balance, closing balance.
5. **Ageing**: open invoices (AR) and bills (AP) as of a date in buckets: current, 1–30, 31–60, 61–90, over 90 days past due, per party and total.
6. **Books**: cash book and bank book (money account lines with running balance), day book (all journals of a day range).
7. **Financial statements**: trial balance (exists, goal 19), P&L (income − expense by account and type for a period, with optional comparison period), balance sheet as of a date (assets = liabilities + equity, current-year profit shown as a line; must balance — test it), simple cash flow (money accounts in/out grouped by journal source).
8. **Exports**: every report as CSV (UTF-8 with BOM, cells starting with `= + - @` escaped) through `?format=csv`. PDF uses the browser print of the report page.

## Permissions (unscoped)
`finance.report.view` (all reports, statements, ageing, books, tax), `finance.bank.reconcile` (statements, matching, closing).
Templates: Company Manager, Finance Manager, Accountant both; Auditor `finance.report.view`.
Migration 29 adds these grants to existing default roles at version 1. Tenant-edited roles retain their configured grants.

## REST (under /api/v1, finance feature guard, `{ data }`)
Bank: GET/POST `/bank-statements` (POST multipart CSV or JSON lines), GET `/bank-statements/:id` (lines with match status, book lines suggestions), POST `/bank-statements/:id/matches` `{ statementLineId, journalLineIds }`, DELETE `/bank-statements/:id/matches/:matchId`, POST `/bank-statements/:id/lines/:lineId/adjust` `{ accountId, memo }`, POST `/bank-statements/:id/close`, GET `/bank-accounts/:id/unreconciled?from&to`.
Reports: GET `/reports/profit-and-loss?from&to&compareFrom&compareTo`, `/reports/balance-sheet?asOf`, `/reports/cash-flow?from&to`, `/reports/ar-ageing?asOf`, `/reports/ap-ageing?asOf`, `/reports/customer-statement?customerId&from&to`, `/reports/vendor-statement?vendorId&from&to`, `/reports/cash-book?accountId&from&to` (cash and bank), `/reports/day-book?from&to`, `/reports/sales-tax?from&to`, `/reports/withholding?from&to`; all accept `format=csv`.

- GET `/bank-reconciliation/options` supplies bank accounts, eligible adjustment accounts and the read-only state. POST `/bank-statements/:id/lines` adds a manual line to an open statement.
- GET `/reports/trial-balance?asOf` includes the existing trial balance under the report permission and accepts CSV. GET `/reports/options?kind&search` supplies tenant-scoped report filters for `customer`, `vendor` or `money`.
- `/finance/reports` is the report hub. `/finance/bank-reconciliation` opens bank statements. Closed statements preserve their reconciliation result and matched entries.

## Work list (parallel)
1. Claude Code: this plan, permission keys and templates.
2. Agent A: migration 29 (bank_statements, bank_statement_lines, bank_matches, reconciliation fields; RLS, grants), bank module, tests.
3. Agent B: reports module (no migration), CSV helper, tests including "balance sheet balances" and report totals matching the trial balance.
4. Agent C: web pages for reconciliation and all reports (print-friendly, CSV download).
5. Security review, fixes, docs.
