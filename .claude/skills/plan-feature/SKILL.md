---
name: plan-feature
description: Plan a feature or goal before coding. Use at the start of any task bigger than a small fix, to read the right docs and produce a short step-by-step plan.
---
# Plan a feature

1. Find the goal in `docs/planning/phase-1-goals.md`. If the task is outside Phase 1, stop and ask.
2. Read only the docs listed for this area in `AGENTS.md` ("Where to look").
3. Look at one similar existing module in `apps/api/src/modules/` and one screen in `apps/web/src/features/` to copy the patterns.
4. Write the plan (keep it under one page):
   - What the user can do when this is finished (plain words).
   - Tables and migrations needed (tenant_id, RLS).
   - Permission keys and default scopes per role.
   - Package feature flag or limit involved, if any.
   - API routes (REST) and any dashboard query (GraphQL, read-only).
   - Screens and the simplest possible UI.
   - Tests: happy path, permission denied, wrong tenant, validation.
   - Open questions. Add unanswered ones to `docs/planning/open-decisions.md`.
5. Show the plan and wait for the user's approval when it touches security, permissions, money or tenant data.
6. Implement in small steps. Commit per logical change.
