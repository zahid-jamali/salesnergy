# 0001: Stack decisions (supersede earlier plan v1.1)

Date: 2026-11-17. Decided by the project owner.

| Topic | Earlier plan | Now | Reason / consequence |
|---|---|---|---|
| Language | TypeScript | JavaScript (ESM) with JSDoc and Zod | Team preference. Keep validation strict because there is no compiler safety net |
| API framework | NestJS | Express | Simpler. We must keep our own module structure (see stack doc) |
| Queue | pg-boss, no Redis | Redis with BullMQ | Redis is now part of Phase 1 (cache, rate limits, queue, socket adapter) |
| Styling | CSS tokens | Tailwind CSS over design tokens | Tokens stay the source of truth |
| Dashboards | REST | GraphQL (read-only) for dashboards, REST for the rest | Limits and auth rules in api-rest-graphql.md |
| Hierarchy | Fixed roles | Flexible company-defined hierarchy | See roles-and-hierarchy.md |
| Company UI | Phase 2 | Basic owner-controlled UI settings in Phase 1 | See company-ui-settings.md. Deep customisation stays Phase 2 |
| Platform roles | Super user + staff types | Super user + platform managers (permission presets) | Simpler |
| Storage | Local disk | Local disk (unchanged) | S3 later |

Unchanged: RLS multi-tenancy, bank-transfer billing, packages and entitlements, white/black UI, Phase 1 scope, monorepo.
