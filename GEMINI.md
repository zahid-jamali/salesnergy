# Antigravity / Gemini working notes

`AGENTS.md` is the main rule file and is always loaded. Follow it. The notes below only add Gemini-specific habits.

- Work in small, verifiable steps. For anything bigger than a small fix, produce a plan (task list) first, checked against `docs/planning/phase-1-goals.md`.
- Do not guess library APIs. If unsure, check the library docs (use the Context7 MCP if it is enabled) or the existing code in this repo.
- Prefer existing patterns in the repo. Look at a similar module before writing a new one.
- Use the project skills (`/new-module`, `/new-migration`, `/add-permission`, `/new-ui-screen`, `/security-review`, `/update-progress` and others in `.agents/skills/`) instead of improvising these tasks.
- Do not install a new dependency without checking that it is free/open source and recording it in `docs/decisions/dependencies.md`.
- Run `pnpm lint` and `pnpm test` before finishing. Report real results only.
- Stop and ask the user when a task touches security, permissions, money, accounting or tenant data and the docs do not answer it.
- Finish every session with the `update-progress` skill so the next tool (Claude Code or Antigravity) knows where things stand.
