# Company UI settings (owner controls how users see the app)

Default look for everyone: white background, black text, legacy enterprise feel (`docs/design/ui-guidelines.md`). The company owner (and anyone with `settings.ui.manage`) can adjust how the app looks and behaves for the company's users.

## Phase 1: what the owner can change
- Logo and company name shown in the top bar and documents.
- Text size (normal, large) and density (comfortable, compact) as a company default. A user may override for themselves.
- Navigation: show or hide modules and menu items per role.
- Dashboard: choose which widgets appear and their order, per role.
- Lists: default columns and order per role.
- Fields: show or hide optional standard fields and mark them required or optional.
- Labels: rename key words (for example Deal to Opportunity, Customer to Account).
- Document templates: quotation, invoice, delivery note, PO.

## Phase 2 (do not build now)
Colour themes, custom fields, form designer, drag-and-drop dashboards, workflow builder, custom domain, Urdu UI.

## How to build it
- One JSON config per tenant and per role: `ui_config` (versioned, validated by a Zod schema in `packages/shared`).
- The API returns the effective config for the current user: platform defaults, then company, then role, then user override.
- The frontend never hardcodes navigation, dashboard layout or optional fields. It renders from the config. Design every screen so a field can be hidden without breaking the screen.
- Hiding a field in the UI never removes the permission check on the server. Required-field rules are enforced on the server too.
- Settings screens must be as simple as the rest of the product: toggles and dropdowns, a live preview where possible, and a "Reset to default" button.
- Changing config is audited (who, what, old value, new value).
- Never allow raw CSS, HTML or script from tenants.
