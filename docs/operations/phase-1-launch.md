# Phase 1 operations and launch

The owner selected a KVM 4 VPS in Mumbai and will handle deployment and cutover. Record the final company and admin URLs, database and file mount locations, alert destination and pilot participants in the production handoff. Keep passwords, keys and customer details in the approved secure systems.

## Server acceptance

Follow the [Ubuntu and nginx VPS guide](ubuntu-vps.md) for the native `/var/www` setup or the [Docker and nginx VPS guide](docker-nginx-vps.md) for the container build and bootstrap.

- Use a documented single-server nginx setup. Give the company and admin portals distinct HTTPS origins. Serve their SPA builds with a fallback for client routes. Proxy the company `/api/v1/`, `/graphql`, `/socket.io/`, `/health` and `/ready` paths and the admin `/api/v1/platform/` path to the API. Forward WebSocket upgrades and overwrite client-supplied forwarding headers at the edge. The API expects one trusted proxy hop. Verify HTTP-to-HTTPS redirects and HSTS.
- Keep API, PostgreSQL and authenticated Redis ports private. Use PostgreSQL 16 or later and separate database-setup, migration, company and platform roles. Run migrations before serving traffic. Run the API as the company role and give the platform connection only to the API. Run the worker with the same company role, Redis and private file mount used for background jobs. Use persistent Redis storage for queued work. Keep the file mount outside both nginx document roots.
- Mount the database, Redis and private file data on encrypted storage. Use protected runtime environment files. Keep backups and recovery credentials in a separate failure domain. Preserve the production 2FA encryption key in the secure recovery store so restored users can still sign in.
- Configure SMTP and verify password-reset delivery. Check mandatory platform 2FA and verify the approved company signup and verification path before inviting pilot users. [Docker service health](https://docs.docker.com/compose/how-tos/startup-order/) · [nginx WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)

## Daily encrypted backup

Install `pg_dump` from the same PostgreSQL major as the server and install restic on the operations host. Initialize the approved offsite restic repository once. Set these variables in an owner-only operations environment file. [restic repository setup](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html)

| Variable | Purpose |
|---|---|
| `PGSERVICE`, `PGSERVICEFILE` | Dedicated libpq service and protected service file. Use the existing database owner for the full dump, with credentials in a protected `PGPASSFILE`. |
| `STORAGE_PATH` | Absolute private mount containing all tenant files accessible to the API and worker. |
| `SALESNERGY_BACKUP_SCRATCH` | Separate absolute directory on an encrypted mount or in RAM, accessible only to the backup operator. Size it for a full database dump. |
| `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE` | Approved offsite repository and a protected password file. Configure repository transport credentials in the secure operations environment. |
| `SALESNERGY_BACKUP_HOST` | Stable environment label such as `salesnergy-prod`, unique to this deployment. |

Schedule a daily maintenance job with the host scheduler. Serialise the job against deploys and other backups. Have the job return a maintenance response, drain requests and jobs, and stop all API and worker writers, including retention tasks. Restore service in the job's cleanup path even if backup fails. Keep PostgreSQL online and pause external database writers for the same window. The flag records that this precondition was met by the caller. It does not stop services by itself.

```sh
node --env-file=/etc/salesnergy/ops.env scripts/ops.mjs backup --writers-paused
```

The command creates one encrypted snapshot containing the PostgreSQL custom dump and private files, then removes the temporary dump. It promotes the snapshot to the completed tag only after restic reports success. The backup credential must be able to update snapshot tags. If the process was forcibly interrupted, check the protected scratch directory and review pending snapshots before retention. Obtain retention approval before deleting snapshots. [restic backup](https://restic.readthedocs.io/en/stable/040_backup.html)

## Monthly restore drill

1. Use an isolated recovery host and private encrypted storage. Restrict network access and use separate credentials. Recover the owner, app and platform role definitions from the secure recovery records. Run `pnpm db:setup` with the isolated URLs and the matching role names to create the empty database and restore required database settings. Restore the archive before running migrations or seeds. Use the approved synthetic or anonymised staging data for drills on non-production infrastructure.
2. Run `restic check` and list completed snapshots using `restic snapshots --tag salesnergy-db-and-files --host <backup-host>`. Run `restic ls <id>` to find the dump's parent directory and the private file directory in the snapshot. Restore each subtree with `restic restore <id>:<snapshot-directory> --target <isolated-directory>`, using a separate target for each. Record the snapshot ID and timestamp. [restic restore](https://restic.readthedocs.io/en/stable/050_restore.html)
3. Restore the custom dump with `pg_restore --exit-on-error --single-transaction --dbname=service=salesnergy-recovery <path-to-salesnergy.dump>` into an empty, isolated database with matching role names and required database settings in place. Restore the accompanying file tree to its isolated `STORAGE_PATH` before starting the test API. Keep outbound email and notification delivery disabled on the recovery host.
4. Check forced RLS, role privileges and cross-company denial. Open a recovered document through the authorised API and compare its checksum with the fixture. Confirm journals still balance, a report totals correctly and a background export completes. Record recovery duration, recovered timestamp and discrepancies. [PostgreSQL restore](https://www.postgresql.org/docs/current/app-pgrestore.html)

For a synthetic drill on local development PostgreSQL, point `OPS_TEST_RESTIC` to the restic executable and run `node --test scripts/ops-restore.test.mjs`. Set `OPS_TEST_PG_DUMP` and `OPS_TEST_PG_RESTORE` if the PostgreSQL tools are outside `PATH`. The test requires a loopback test administrator connection and uses disposable databases and files.

## Monitoring and pilot

Run the host check every five minutes. Set `SALESNERGY_COMPANY_URL` and `SALESNERGY_ADMIN_URL` to their HTTPS origins. Use a separate monitoring environment with read access to restic metadata and the file mount. The check requires `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `SALESNERGY_BACKUP_HOST` and `STORAGE_PATH`.

```sh
node --env-file=/etc/salesnergy/monitor.env scripts/ops.mjs monitor
```

This check covers both portal responses, readiness, free space for the private file mount and the age of the last completed backup. It exits nonzero if a check fails, including free space below 10% or a backup older than 26 hours. It prints only check names. Connect the exit status to the approved alert channel and send a test alert. Use a separate external HTTPS probe so an offline VPS also triggers an alert. On the host, monitor worker exits and failed jobs, database and Redis disk space, and TLS expiry. `/health` checks API liveness. `/ready` also checks configured database connections, Redis and private storage.

Before public launch, capture the independent security review required by the baseline and verify the recovery drill. For each approved pilot, verify onboarding and role permissions, the quotation-to-ledger flow, import/export, reports and chat on desktop and mobile. Record acceptance and open issues. For a failed release, stop invitations and return to the previous compatible application version after checking schema compatibility. Restore data only under the recovery procedure above with explicit approval.
