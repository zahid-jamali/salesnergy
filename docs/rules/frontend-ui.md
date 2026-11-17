# Frontend and UI rules (short)
Full guide: `docs/design/ui-guidelines.md`.
- White background, black text, bordered fields, square corners, no shadows, gradients or animation. Tailwind classes come from design tokens in `packages/ui`. No raw hex colours in components.
- Fonts self-hosted. Logical CSS properties.
- Build with the shared components in `packages/ui`. If a component is missing, add it there first.
- Server data via TanStack Query. Forms via React Hook Form + the same Zod schema used by the API.
- Navigation, dashboard widgets, optional fields and labels come from the company UI config. Never hardcode them.
- Every screen: loading state, empty state with next action, error state with fix, confirm on destructive action.
- Plain words for non-technical users. One main action per screen. Long tasks become wizards.
- Never trust the UI for security. Hidden buttons still need server checks.
- Accessible: labels, keyboard use, visible focus, status text not colour only.
- Charts monochrome with labels.
