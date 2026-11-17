---
name: commit-and-pr
description: Prepare clean Conventional Commits and a pull request description for the current changes.
---
# Commit and PR

1. Run `pnpm lint` and `pnpm test`. Do not commit if they fail (unless asked, and say so).
2. Check `git status` and `git diff`. Make sure no `.env`, secrets, keys or large files are staged.
3. Split work into logical commits. Format: `type(scope): message`. Types: feat, fix, perf, refactor, test, docs, chore, ci, build, revert. Scopes: api, web, admin, worker, db, ui, auth, verify, onboarding, billing, entitlements, files, tenancy, rbac, hierarchy, sales, ops, fin, reports, desk, chat, infra, ci.
4. Migration and the code that uses it go in the same PR.
5. Branch name: `feat/<area>-<name>`, `fix/<name>` or `chore/<name>`. Never commit to `main` directly.
6. PR description: What changed, Why, How it was tested, Screenshots for UI, Checklist (tests, permission, entitlement, tenant isolation, audit log, docs, progress updated).
7. Do not push or open a PR unless the user asked.
