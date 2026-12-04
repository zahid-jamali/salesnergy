# Sales flow, quotations, orders, targets

## Flow
Customer (company account) > Contact person (POC) > Deal > Quotation (versions) > Sales Order > Purchase Order > Goods Receipt > Delivery Note > Invoice > Payment.
There is no separate Leads module in Phase 1.

## Naming
`customers` = CRM account (the buying company). `gl_accounts` = accounting ledger accounts. Never mix these words.

## Deals
Fields: title, customer, POC, owner, estimated value, expected close date, stage, probability, source, notes, lost reason. Default stages (configurable): New, Qualified, Requirement/Proposal, Quotation Sent, Negotiation, Won, Lost. Each deal has a timeline (stage changes, quotations, notes, tasks, calls, files, order). Won requires a final quotation. Lost requires a reason. Views: board, list, saved filters.

## Quotations with multiple brands
- A quotation has versions (V1, V2). Only the latest is editable.
- It is made of **sections**, usually one per brand (for example "HP Solution", "Dell Solution"). Each section has a mode: `INCLUDED`, `OPTIONAL`, `SELECTED`.
- **Grand total = INCLUDED + SELECTED sections only.** OPTIONAL sections show their own total but are NOT added. Example: HP USD 300 (optional) and Dell USD 400 (optional) are alternatives, so they must never sum to 700. If the customer picks HP, HP becomes SELECTED and enters the total.
- Optional sections must be decided before the quotation is marked final.
- Lines: product, quantity, unit price, discount, tax. Each section has subtotal, tax, total.
- Currency: one quotation currency. Foreign-currency items convert at an exchange rate saved on the quotation. Never add amounts in different currencies without converting.
- Cost price and margin are field-restricted. Margin below the company minimum needs approval (or is blocked, tenant setting).
- Statuses: Draft, Pending Approval, Approved, Sent, Accepted (final), Rejected, Expired, Revised. Final quotations are locked.
- PDF follows the company's template. Multi-brand sections are behind the `multi_brand_quotations` feature flag.
- The totals engine is a pure function with heavy unit tests. Use the `numeric` type and a decimal library, never floats.

## Sales orders
Created only from a final quotation. Copies INCLUDED and SELECTED lines with brand info (so POs can be made per brand). Statuses: Draft, Confirmed, In Fulfilment, Partially Delivered, Delivered, Invoiced, Closed, Cancelled. Confirmed orders go to the operations queue. Save a snapshot of owner, team path and margin on the order (used for targets).

## Targets (3, 6, 12 months or custom)
- Owner and Sales Director give targets to managers. Managers split targets to executives.
- Allocation chain follows the company hierarchy, whatever its depth.
- Achievement = confirmed sales order value in the period (basis can be switched to invoice date). Credit goes to the deal owner and their team via the snapshot, so later team changes do not rewrite history.
- Show target vs achievement, percent, pace, shortfall, leaderboard. A warning (not a block) if executive targets do not add up to the team target.
- Edits to targets are audited. Users see only targets inside their visibility scope.

## Operations and finance
Operations: vendors, purchase orders (with approval limits), goods receipt (GRN) with serials, basic stock, drop-ship mode, delivery notes (partial delivery, proof upload), sales returns.
Finance: chart of accounts, fiscal periods and period lock, invoices (from delivery note or order), credit notes, receipts and allocation, cheques and PDC, vendor bills, expenses, petty cash, bank accounts and reconciliation, tax (sales tax, provincial, withholding: configurable and checked by a tax consultant), reports (trial balance, ledger, P&L, balance sheet, cash flow, AR/AP ageing, customer statement, cash/bank/day books).
Rules in `docs/rules/money-accounting.md`.

## Reports, import, export
Reports filter by date, team, user, brand, customer and export to PDF, Excel, CSV. Import wizard: template download, upload, column mapping, dry run with row errors, duplicate handling, background commit, rollback by batch id. Exports are background jobs with links that expire in 24 hours. Escape cells starting with `=`, `+`, `-`, `@` to prevent formula injection.

## Daily tools (My Desk)
To-do (priorities, due dates, reminders, link to records), calendar (events, agenda, task and deal overlays, holidays), notes, announcements, internal chat (direct messages and channels, real time, tenant-isolated), shared files, calculator (margin, tax, currency), notification centre. Each is a package feature flag.

Task reminders appear on the My Desk landing card on the selected reminder date or when the task is due. Linked deals and expected close dates follow the user's current deal visibility. Holidays are entered by the company and use the company calendar. The calculator uses entered rates and rounds results to two decimal places.
