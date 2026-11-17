# Testing and Git rules (short)
## Tests
- Unit tests for pure logic (totals, posting, targets, permissions, OTP rules). Integration tests with real Postgres and Redis (Testcontainers). Playwright for end-to-end flows.
- Required for each feature: happy path, permission denied, wrong-tenant access, validation errors.
- Never delete or weaken a failing test to get green. Fix the cause or ask.
- Run `pnpm lint` and `pnpm test` before declaring done.
## Git
- Branches: `feat/<area>-<name>`, `fix/<name>`, `chore/<name>`. Never push to `main` directly.
- Conventional Commits: `type(scope): message`. Types: feat, fix, perf, refactor, test, docs, chore, ci, build, revert. One logical change per commit.
- Migration and its code in the same PR. PR description: what, why, how tested, screenshots for UI.
- PR checklist: tests, permission check, entitlement check, tenant check, audit log, docs updated, progress updated.
