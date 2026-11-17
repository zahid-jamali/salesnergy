# UI guidelines: simple, white, legacy enterprise

Goal: anyone who has used Excel or an old accounting package can use it without training.

## Look
- Background `#FFFFFF`, text `#000000`, secondary text `#444444`.
- Borders: 1px solid black on inputs and tables, `#767676` for separators. Table header `#F2F2F2`, bold.
- Square corners (0 to 2px). No shadows, gradients or animations. Underlined links.
- Buttons: primary black with white text; secondary white with black border; destructive asks for confirmation.
- Focus: 2px solid black outline, always visible.
- Status colours (error `#B00020`, success `#1B5E20`, warning `#7A4B00`) always come with a text label, never colour alone.
- Charts: monochrome with patterns and labels.
- Fonts: headings serif (Georgia-style, self-host Gelasio if needed), body and forms sans-serif (Arial-style, self-host Arimo). Body 14 to 15px, inputs 15 to 16px. Self-host fonts, no CDN.
- All colours and sizes are CSS variables (design tokens) in `packages/ui`, mapped into Tailwind. Components never use raw hex values. Use logical CSS properties (`margin-inline-start`) for future right-to-left support.

## Layout
Top bar (logo, company name, search, notifications, user menu). Left navigation with text links built from the user's permissions, package and company UI config. Content: breadcrumb, page title, actions on the right. Tables: grid lines, sortable headers, filters on top, pagination (no infinite scroll), export button. Forms: label above field (bold), required mark, helper text below, error text below the field, grouped in fieldsets with legends; two columns on desktop, one on mobile. Messages appear in a bordered bar at the top, not as toasts.
Print CSS for quotations, invoices and reports.

## Simplicity rules (apply to every screen)
1. One clear main action per screen.
2. Ask only for what is needed. Sensible defaults. Hide advanced fields behind "More options".
3. Plain words. No technical terms, no internal ids in the UI. Say "Customer", not "Account entity".
4. Long tasks become wizards with a progress indicator ("Step 2 of 5").
5. Every empty list says what it is and offers the next action ("No deals yet. Add your first deal").
6. Errors say what happened and how to fix it. Never show codes or stack traces.
7. Confirm destructive actions. Offer undo or soft delete where possible.
8. Common tasks in three clicks or fewer. Keyboard friendly (tab order, Enter to submit).
9. Fast: show loading states, avoid reloading whole pages, debounce search.
10. Accessible: WCAG AA, labels for screen readers, 44px touch targets on mobile.
11. Everything that can differ by company (labels, fields shown, menu items, dashboard widgets) reads from the company UI config. See `docs/product/company-ui-settings.md`.

## Wizard component
Numbered steps at the top (current step bold in a black box, finished steps marked "Done", remaining steps grey outline). Bottom: `[ Back ] [ Save and Exit ] ........ [ Save and Continue ]`. A short explanation sits above each step and an example under tricky fields.

## Component set (`packages/ui`)
Button, Input, Select, DatePicker, Checkbox, Radio, Fieldset, FormField, Table with pagination, Tabs, Modal, Stepper, MessageBar, Badge, FileUpload, basic RichText, Calendar grid, chat list.
