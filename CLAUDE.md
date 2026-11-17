@AGENTS.md

# Claude Code notes

- Project skills live in `.claude/skills/` (copied from `.agents/skills/`). Edit the `.agents/` copy, then run `pnpm agents:sync`.
- Subagents in `.claude/agents/`: `security-reviewer` and `code-reviewer`. Use them before merging anything touching auth, permissions, tenants, billing, files or accounting.
- Usage limits are tight. Keep context small: read only the docs listed for the task in `AGENTS.md`, do not read whole directories, and prefer targeted searches.
- Finish every session with the `update-progress` skill so Antigravity can continue from the same state.
