# Goal 23 — Daily work tools

Goal 23 adds My Desk, to-do, calendar, notes, shared files and announcements to the company portal. The product guide also specifies a calculator. Chat and the notification centre are in Goal 24.

## Approved access and behaviour

- Active company users use private tasks, notes and calendar events when their package enables the relevant tool. My Desk shows due and overdue tasks. Calendar combines personal events, task deadlines, company holidays and deal dates visible under existing sales permissions.
- Shared files and published announcements are visible to users in the same company when enabled. Owner and Company Manager publish announcements and manage company holidays. Shared files use the existing file permissions and storage service. Daily tools are proposed for Starter, Growth and Enterprise.
- The calculator handles margin, tax and user-entered exchange rates locally. It has no accounting side effects.

## Implementation and checks

1. Add package flags, permission defaults and migrations with tenant isolation, ownership and lookup indexes in `packages/`.
2. Add schemas in `packages/shared` and REST routes in `apps/api/src/modules/desk`. Reuse existing deal scope and file access rules.
3. Add the My Desk screens in `apps/web` using the existing navigation and company UI settings. Show the onboarding checklist and retain dashboard widgets on the landing page.
4. Test tenant and user isolation, access and package gates, file handling, calendar boundaries, task and note workflows, and calculator rounding. Run lint, the workspace test suite, and desktop and mobile UI checks.
5. Refresh Graphify and update the goal tracker and work log after verification.
