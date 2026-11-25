# Goal 11 plan: company settings, UI settings and document formats

Branch `feat/company-settings`. Built in slices, each with tests.

## Decisions (owner, 2026-11-24)
- Document templates and a live HTML preview with browser printing now. The real PDF file (Playwright in the worker) comes with the first real document in goal 15, so Redis and Playwright are not needed yet.
- Document numbers reset every financial year (company fiscal year, default July), e.g. `INV-2026-0001`. Prefix per document type is editable. Numbers are gap-free (taken inside the transaction that saves the document).

## Slices
1. **Company profile and regional/tax settings** (API done 2026-11-24): read and edit `company_profiles` after the wizard (basics, contact, regional, tax). Tax rates kept as exact decimal text. Guarded by `company.settings.view` / `company.settings.update`, audited with old and new values.
2. **Number series** (done 2026-11-24): table `document_number_series` (per company and document type: prefix, padding, fiscal year, next number) and `next_document_number(doc_type)` used inside the saving transaction (row lock, gap-free, resets with the fiscal year). Settings screen for prefixes with a live example.
3. **Company UI config** (API and app-wide use done 2026-11-24): `ui_configs` (company, per role, per user), Zod schema in `packages/shared`, effective config = platform default, company, role, user. Phase 1 keys: text size, density, labels (rename key words), navigation and optional fields per role (keys for modules that come later). New permission `company.ui.manage`. Logo through the file storage (goal 10). "Reset to default". Never raw CSS/HTML.
4. **Document templates** (done 2026-11-25; API, preview page and print layout): `document_templates` per document type (quotation, invoice, delivery note, PO): header title, show logo, footer, terms, bank details, signatory, signature image. Shared HTML layout with print CSS and a live preview with sample data.
5. **Settings screens** (done 2026-11-25): `SettingsPage` in the web app (/settings) with 4 tabs (company profile & tax, document numbers with live preview, appearance & look with terminology renaming, document templates with live A4 preview link and reset to defaults). Review, docs and progress completed.

## Tests
Permission denied, wrong-company access, validation, audit entries, number series (gap-free under parallel requests, fiscal-year reset), effective UI config order, no HTML/CSS accepted, template preview.
