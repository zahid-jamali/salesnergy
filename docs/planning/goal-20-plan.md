# Goal 20 plan: Payments, bills and expenses

Covers: customer receipts with allocation, cheques and post-dated cheques (PDC), vendor bills, vendor payments, expenses, petty cash.
Builds on goal 19 (posting engine `apps/api/src/modules/accounting/posting.js`, invoices). Decisions where the docs are silent: `open-decisions.md` (84+). Tax handling must be confirmed by a tax consultant before launch.

## Decisions
1. **Money accounts**: GL accounts flagged `is_money_account` with a kind `cash`, `bank` or `petty_cash` (the seeded Cash and Bank accounts are flagged; companies add more bank or petty cash accounts). Every receipt, payment and expense goes in or out of one money account.
2. **New system accounts** (seeded for all companies): Cheques in Hand (asset), Customer Advances (liability), Input Sales Tax (asset), Withholding Tax Payable (liability), Exchange Gain/Loss (income/expense), Petty Cash (asset, money account).
3. **Receipts** (`RCT-YYYY-NNNN`): customer, date, money account, method (`cash`, `bank_transfer`, `cheque`, `card`), amount in the company base currency in this goal (foreign-currency invoices are settled at a rate entered on the allocation; the difference to the invoice's posted base rate goes to Exchange Gain/Loss). Allocations to that customer's posted invoices (never more than an invoice's open amount); withholding tax deducted by the customer per allocation (Dr Withholding Tax Receivable). Unallocated amount → Customer Advances. Post: Dr money account (or Cheques in Hand), Dr WHT receivable, Cr Accounts Receivable, Cr Customer Advances. Invoice status becomes `partially_paid` / `paid` from posted allocations (version bump + audit).
4. **Cheques**: method `cheque` stores cheque number, bank, cheque date. It is posted to Cheques in Hand, not the bank. Actions: **deposit/clear** (Dr bank, Cr Cheques in Hand), **bounce** (reversal of the receipt's journal; invoices reopen; audited with a reason). A cheque dated in the future is a PDC: it cannot be cleared before its date.
5. **Vendor bills** (`BILL-YYYY-NNNN`): vendor, bill number from the vendor (unique per vendor), dates, due date, lines (description, account: expense or inventory, quantity, price, input tax rate), optional link to a purchase order / goods receipt (billed quantity never above received). Post: Dr expense/inventory lines, Dr Input Sales Tax, Cr Accounts Payable.
6. **Vendor payments** (`PAY-YYYY-NNNN`): vendor, money account, method, allocations to posted bills (≤ open amount), withholding tax deducted per allocation (Cr Withholding Tax Payable). Post: Dr Accounts Payable, Cr money account, Cr WHT payable. Bill status `partially_paid` / `paid`.
7. **Expenses** (`EXP-YYYY-NNNN`): direct spending without a vendor bill: date, money account (incl. petty cash), payee text, lines (expense account, amount, input tax), optional receipt file (private, uploader only, like delivery proof). Post: Dr expense, Dr Input Sales Tax, Cr money account. Money accounts cannot go below zero for `cash` and `petty_cash` kinds (lock per account like stock).
8. **Petty cash top-up / transfers**: `POST /money-transfers` moves money between money accounts (Dr to, Cr from), audited.
9. **Approval**: expenses and bills above the company PO approval limit (goal 17 `purchase_settings`) need someone else with `finance.payable.approve` (no self-approval) before posting; others post directly.
10. Everything posts through `postEntry` (balanced, period lock, idempotent). Posted documents are never edited; mistakes are fixed by **void** = reversal journal + status `void` (audited, reason required).

## Permissions (unscoped)
`finance.receipt.view`, `finance.receipt.manage`, `finance.payable.view`, `finance.payable.manage`, `finance.payable.approve`, `finance.expense.view`, `finance.expense.manage`.
Templates: Company Manager and Finance Manager all; Accountant all except `finance.payable.approve`; Auditor all `*.view`.

## REST (under /api/v1, finance feature guard, `{ data }`, money as text)
Money accounts: GET `/money-accounts`, PATCH `/gl-accounts/:id` gains `isMoneyAccount` + `moneyKind`; POST `/money-transfers`.
Receipts: GET/POST `/receipts`, GET `/receipts/:id`, POST `/receipts/:id/post`, `/void`, `/clear`, `/bounce`; GET `/customers/:id/open-invoices`.
Bills: GET/POST `/bills`, GET/PATCH `/bills/:id`, POST `/bills/:id/submit`, `/approve`, `/post`, `/void`. Payments: GET/POST `/vendor-payments`, GET `/vendor-payments/:id`, POST `/vendor-payments/:id/post`, `/void`; GET `/vendors/:id/open-bills`.
Expenses: GET/POST `/expenses`, GET/PATCH `/expenses/:id`, POST `/expenses/:id/submit`, `/approve`, `/post`, `/void`.

## Work list
1. Agent A (first): migration 27 (money-account flag, new system accounts via the seed function, receipts/allocations/cheques tables), all goal-20 permission keys and templates, shared schemas `packages/shared/src/payments.js`, receipts + cheques + money accounts + transfers API, invoice paid status, tests.
2. Then in parallel: Agent B migration 28 (bills, vendor payments, expenses) and API; Agent C web pages.
3. Security review, fixes, docs.
