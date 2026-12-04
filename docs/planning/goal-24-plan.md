# Goal 24 — Chat and notifications

## Approved scope

- Company users can send direct messages to active coworkers. Owner and Company Manager can create private channels and manage membership by default. Only current members can read or send channel messages. Adding someone gives them access to the channel's retained history. Removing someone revokes access to that history and future updates.
- Enable chat and in-app notifications independently for Starter, Growth and Enterprise. Default chat retention is 365 days with a per-package limit. Once the retention period ends, messages and chat-only attachments become inaccessible and a background job deletes them.
- Use the existing upload limits and StorageService for chat attachments. Authorize every download through current conversation membership. The notification centre shows unread messages, company announcements and task reminders, with links to the relevant screens.

## Implementation and verification

1. Add migrations and scoped role grants in `packages/db` and `packages/permissions`. Store conversations, members, messages, read positions and notifications with forced tenant RLS, tenant-scoped foreign keys and indexed pagination.
2. Add shared schemas and REST routes under `apps/api/src/modules/chat` and `apps/api/src/modules/notifications`. Reuse verified company sessions, subscription guards and existing file validation. Check active membership on every history, send and download request.
3. Use Socket.IO for authenticated live updates. Send a refetch signal and fetch content through the guarded REST routes. Revalidate session and access for subscriptions, bound request rates and verify that reconnect restores updates.
4. Add mobile-friendly Chat and Notifications pages with the company navigation settings, unread counts, loading and error states, and simple channel membership controls.
5. Run PostgreSQL isolation, permission, retention, file and live-update tests, frontend tests and the full workspace suite. Verify desktop and phone-width flows, lint and builds, then refresh Graphify and update the tracker.
