---
name: update-progress
description: Update goal status and the work log at the end of every session so the project owner can report progress and the other AI tool can continue. Use at the end of every task or session.
---
# Update progress

1. Open `docs/planning/phase-1-goals.md`. For each goal touched, set Status to `Not started`, `In progress`, `Completed` or `On hold`. Mark `Completed` only when built, tested and working, with tests passing. Add a short note in the Notes column (for example "API done, UI pending").
2. Recount and update the line `Phase 1 progress: X of 26 goals completed.`
3. Add a new entry at the top of `docs/planning/work-log.md` (below the format block):
   `## YYYY-MM-DD | <Claude Code or Antigravity> | goals <numbers>`
   `Done:` what is finished (plain words, one to five bullets).
   `Next:` the single best next step.
   `Blockers / questions:` anything needing a human.
4. Add unresolved questions to `docs/planning/open-decisions.md`.
5. If you changed commands, update the Commands section in `AGENTS.md`. If you added dependencies, update `docs/decisions/dependencies.md`.
6. Keep wording simple. The project owner may paste it into a report for non-technical management.
