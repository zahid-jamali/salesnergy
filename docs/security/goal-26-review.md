# Goal 26 release security review

| Severity | Location | Finding and action |
|---|---|---|
| High | `apps/api/src/lib/config.js` | Production could start with the background queue omitted or with a passwordless Redis URL. Startup now requires an authenticated Redis URL. The operator verifies Redis binds to private interfaces. |
| Medium | `apps/api/src/modules/health/readiness.js` | A liveness response did not establish that runtime dependencies were reachable. The readiness check uses a shared, bounded probe and returns only a generic result. |
| High | `scripts/ops.mjs` | A missing or incomplete database and file snapshot can prevent recovery. Capture uses one encrypted snapshot with a completion tag, and monitoring checks completed snapshot age. |
| High | `docs/operations/phase-1-launch.md` | Production TLS and permissions, offsite recovery, alert delivery and pilot acceptance require verification on the final deployment. Public launch also requires the baseline's independent security review. |

The local encrypted recovery drill restored synthetic PostgreSQL data and a private file. It confirmed forced row-level security on journals and exercised the restored app role's tenant scope. A local production-mode API run with PostgreSQL and authenticated Redis also verified degraded readiness and recovery during a simulated storage outage.

The workspace suites passed 1,039 tests. The remaining BullMQ test passed in the Redis run, and the operations suites passed five more tests. Lint and both portal builds passed. The production dependency audit reported no known vulnerabilities.

**Verdict.** Local changes can be reviewed for merge. Production launch needs the owner's deployment and evidence from the release checks.
