---
name: new-ui-screen
description: Build a React screen or form in the Salesnergy simple white and black legacy style, with all states and company UI config support.
---
# New UI screen

Read `docs/design/ui-guidelines.md` first.

1. Use components from `packages/ui` only. If one is missing, add it there with tokens (no raw hex).
2. Layout: breadcrumb, page title, actions on the right. Forms use fieldsets, bold labels above fields, required marks, helper and error text under fields.
3. Ask only for essential fields. Put optional ones under "More options". Use sensible defaults.
4. Use plain words. No jargon, no ids shown.
5. Data with TanStack Query. Forms with React Hook Form using the same Zod schema as the API (`packages/shared`).
6. States: loading, empty (with next action), error (what happened and how to fix), success message bar. Confirm destructive actions.
7. Read navigation, labels, optional fields and required rules from the company UI config. Do not hardcode.
8. Check permission and feature flags to show or hide controls. The API enforces them too.
9. Keyboard friendly, visible focus, status shown with text not colour only.
10. Check with Playwright (or the browser tool) at desktop and phone width. Print CSS for documents.
11. Tests for the main flow. Run `pnpm lint` and `pnpm test`.
