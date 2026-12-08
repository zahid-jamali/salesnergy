# Goal 26 — Server set-up, backups and launch

1. Use Graphify to trace API startup, readiness, the worker queue, private storage and the same-origin portal routes.
2. Add bounded API readiness checks and test healthy, degraded and recovering states, without exposing dependency details on health routes.
3. Document HTTPS, portal routing, private interfaces and WebSocket checks for the single-server Docker and nginx deployment. The owner will handle VPS deployment and cutover.
4. Prepare encrypted daily database and file backups, verify an isolated restore, and configure offsite storage and monitoring once destinations are approved. Record backup freshness, escalation and recovery procedures.
5. Run repository and staging checks. Arrange independent security sign-off and verify launch with the approved pilot companies before completing the goal.

The scope uses existing tenant roles, entitlements and screens. It requires no database schema changes. Production requires the approved VPS and region, hostnames, offsite backup access, alert destination and pilot participants.
