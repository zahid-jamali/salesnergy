# Salesnergy agent kit: start here

For production installation, follow the [Ubuntu VPS guide](docs/operations/ubuntu-vps.md) or the [Docker Compose guide](docs/operations/docker-nginx-vps.md).

Copy everything in this folder into the ROOT of your new repository (same level as where `package.json` will be). Then open that root folder in Claude Code or Antigravity.

## Where each file goes and who reads it

| File or folder | Location in repo | Claude Code | Antigravity (Gemini) |
|---|---|---|---|
| `AGENTS.md` | root | via `CLAUDE.md` import | reads it (always on) |
| `CLAUDE.md` | root | reads it | ignores |
| `GEMINI.md` | root | ignores | reads it (always on) |
| `.agents/rules/*.md` | `.agents/rules/` | not read directly (same text is in `docs/rules/`) | reads them (security always on, others by file type or when relevant) |
| `.agents/skills/*` | `.agents/skills/` | uses the copy in `.claude/skills/` | reads these |
| `.claude/skills/*` | `.claude/skills/` | reads these | ignores |
| `.claude/agents/*` | `.claude/agents/` | security-reviewer, code-reviewer | ignores |
| `.claude/settings.json` | `.claude/` | blocks reading `.env`, `rm -rf`, force push | ignores |
| `docs/**` | `docs/` | read on demand | read on demand |
| `.mcp.json.example` | root | rename to `.mcp.json` after review | add the same servers in Antigravity MCP settings |
| `.github/pull_request_template.md` | `.github/` | | |
| `.gitignore`, `.env.example` | root | | |
| `scripts/sync-agent-files.mjs` | `scripts/` | copies skills to `.claude/skills` | |

Antigravity folder names: it now uses `.agents/` (plural). The older `.agent/` still works but this kit uses the new name.

## Two tools, one source of truth
- Rules and knowledge live once, in `docs/`. Both tools point to it.
- Skills are edited only in `.agents/skills/`, then run `node scripts/sync-agent-files.mjs` (becomes `pnpm agents:sync` after Sprint 0). Copies are used because Windows does not handle symlinks well.
- Progress is shared through `docs/planning/phase-1-goals.md` and `docs/planning/work-log.md`. Every session ends with the `update-progress` skill, so when Claude Code hits its limit, Antigravity reads the work log and continues.

## Steps
1. Create the Git repo, copy the kit in, commit it ("chore: add agent kit and docs").
2. Open `docs/planning/first-prompts.md` and run Prompt 1 in Claude Code or Antigravity. Check the result. Then Prompt 2.
3. After that, go goal by goal from `docs/planning/phase-1-goals.md`.
4. Optional: set up the free MCP servers in `docs/tooling/mcp-and-tools.md`. Context7 helps Gemini avoid guessing library APIs.

## Tips for tight Claude limits
- Use Claude Code for hard parts: tenancy and RLS, auth, permissions and hierarchy, accounting, billing, security review.
- Use Antigravity for repeatable work: screens, CRUD modules, tests, import/export, docs. The skills give it a recipe each time.
- Give one goal per session. Short sessions burn fewer tokens than long ones.
- Always run the `security-review` skill (Claude's `security-reviewer` agent, if you have limit left) before merging risky work.

## What you must decide soon
See `docs/planning/open-decisions.md`: SMS provider, package limits and prices, Free forever or trial, query library, hosting.

## Things that changed from the earlier plan
See `docs/decisions/0001-stack-changes.md`: JavaScript instead of TypeScript, Express instead of NestJS, Redis in Phase 1 (BullMQ instead of pg-boss), Tailwind, GraphQL for dashboards only, flexible hierarchy, basic company UI settings in Phase 1, platform roles reduced to super user plus managers.
