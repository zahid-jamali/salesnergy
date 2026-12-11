# Deploy Salesnergy on an Ubuntu VPS

Use Docker Compose for PostgreSQL, Redis, API, worker and the marketing site. Host nginx terminates HTTPS and serves the two built portals. Only nginx listens publicly on ports 80 and 443. API and website bindings are on loopback, and PostgreSQL and Redis stay on the Compose network. Install the Docker Engine and Compose plugin for your Ubuntu release. Restrict SSH to trusted addresses and use encrypted storage for database, Redis and uploads. [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

## 1. Set up DNS and release configuration

Point your real marketing, company and admin names to the VPS. Configure working IPv6 if publishing AAAA records. Check out the release under `/opt/salesnergy` and create `/etc/salesnergy` with mode `0700`. Create `/srv/salesnergy/uploads` on the encrypted mount with owner UID/GID `1000:1000` and mode `0700`. Verify the PostgreSQL and Redis volumes live on encrypted storage. Keep the following files outside the repository.

| File in `/etc/salesnergy` | Contents |
|---|---|
| `release.env` | `SALESNERGY_RELEASE=<git-sha>`, `SALESNERGY_MARKETING_URL=https://<website-host>`, `SALESNERGY_COMPANY_URL=https://<company-host>`, and optionally `SALESNERGY_SUPPORT_EMAIL=<public-support-mailbox>`. The configured defaults expect files in `/etc/salesnergy` and uploads in `/srv/salesnergy/uploads`. |
| `postgres.env` | `POSTGRES_PASSWORD=<postgres-bootstrap-password>`. The default bootstrap role and database are both `postgres`. |
| `db-admin.env` | `NODE_ENV=production`, `DATABASE_ADMIN_URL=postgres://postgres:<password>@postgres:5432/postgres`, `DATABASE_MIGRATION_URL=postgres://salesnergy_owner:<password>@postgres:5432/salesnergy`, `DATABASE_URL=postgres://salesnergy_app:<password>@postgres:5432/salesnergy`, `DATABASE_PLATFORM_URL=postgres://salesnergy_platform:<password>@postgres:5432/salesnergy`, plus the same `JWT_ACCESS_SECRET` and `TWO_FACTOR_ENCRYPTION_KEY` used by the API for first-admin setup. |
| `api.env` | `NODE_ENV=production`, `API_PORT=4000`, `WEB_APP_URL=https://<company-host>`, `STORAGE_PATH=/data/uploads`, app-role `DATABASE_URL`, `DATABASE_PLATFORM_URL`, `REDIS_URL=redis://:<password>@redis:6379`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `TWO_FACTOR_ENCRYPTION_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`. |
| `worker.env` | `NODE_ENV=production`, the same app-role `DATABASE_URL`, `REDIS_URL`, and `STORAGE_PATH=/data/uploads`. |
| `redis.conf` | One directive per line. Use `bind 0.0.0.0`, `protected-mode yes`, `requirepass <redis-password>`, `dir /data`, `appendonly yes` and `maxmemory-policy noeviction`. |

Use distinct high-entropy credentials and URL-encode passwords in connection URLs. `openssl rand -hex 32` produces a URL-safe password or JWT secret. `openssl rand -base64 32` produces the 2FA encryption key. Protect the environment files with mode `0600`. Allow the Redis container user to read only `redis.conf` through its file mount, for example mode `0644` inside the protected `/etc/salesnergy` directory. Back up the 2FA key securely. Record the provider's production SMTP settings and verify delivery later. [Compose environment files](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/)

## 2. Build and start the application

Run the following in the checked-out release. On an existing production database, complete the backup described in the operations runbook before migrations. Use a fresh production database or a separately approved production restore. Leave local demo accounts and data in development.

```sh
cd /opt/salesnergy
compose() { docker compose --env-file /etc/salesnergy/release.env -f deploy/compose.yml "$@"; }
compose config --quiet
compose build --pull api
compose up -d --wait postgres redis

# First database setup only. Run migrations for each release.
compose run --rm db-admin pnpm db:setup
compose run --rm db-admin pnpm db:migrate

# First platform superuser only. The command enrols mandatory two-step sign-in.
compose run --rm db-admin pnpm platform:create-superuser

compose up -d --no-build api worker website
curl -fsS http://127.0.0.1:4000/ready
```

Keep production tier prices and package settings under the platform admin portal. Migration 34 retires the two exact sample bank instructions and keeps existing records for audit. To set up paid billing, have the authorised billing owner separately verify the real beneficiary, account number and IBAN. The database operator can then provision the verified information using the migration account and the `platform_bank_accounts` table. Leave paid onboarding closed until the company billing screen has been checked with the approved account.

## 3. Serve the portals and install nginx TLS

Copy only the static portal outputs from the image. Replace `RELEASE_SHA` with the value of `SALESNERGY_RELEASE`. Run this as the operator who owns the deployment paths.

```sh
release=RELEASE_SHA
assets="/srv/salesnergy/releases/$release"
install -d -m 0755 "$assets/web" "$assets/admin"
asset_container=$(docker create "salesnergy:$release")
docker cp "$asset_container:/app/apps/web/dist/." "$assets/web/"
docker cp "$asset_container:/app/apps/admin/dist/." "$assets/admin/"
docker rm "$asset_container"
ln -s "$assets" /srv/salesnergy/portal.next
mv -Tf /srv/salesnergy/portal.next /srv/salesnergy/portal
```

1. Install nginx and Certbot. Create `/var/www/acme` and add a temporary HTTP server in `/etc/nginx/conf.d/salesnergy-bootstrap.conf`. Copy the port 80 server from `deploy/nginx.conf.example`, substitute the real names and use `location / { return 404; }` for the bootstrap. Run `nginx -t` and reload nginx. Issue the certificate with `certbot certonly --webroot -w /var/www/acme --cert-name salesnergy -d <website-host> -d <company-host> -d <admin-host>`.
2. Copy `deploy/nginx.conf.example` into nginx's `conf.d` directory, replace every `.example` host, and remove the temporary HTTP virtual host. Run `nginx -t` and reload nginx. Configure Certbot's renewal timer and an nginx reload deploy hook. Verify with `certbot renew --dry-run`. The template forwards Socket.IO upgrades and overwrites client forwarding headers at the single trusted proxy. [nginx WebSocket proxying](https://nginx.org/en/docs/http/websocket.html) · [Certbot documentation](https://eff-certbot.readthedocs.io/en/stable/using.html)
3. Keep the nginx signup gate in place. The current SMS implementation is a development console provider, and company signup requires phone verification. Open signup only after the real provider is integrated, policy publication is approved, and you have tested both SMS and email verification on the production domain. This gate still permits company login and password recovery.

## 4. Verify and recover

- Verify HTTPS on all three origins, private API bindings, company deep links, platform 2FA, role-appropriate menus, live website prices, Socket.IO, and a worker export. A company token must still be refused by platform routes.
- Configure encrypted offsite backups and alerts using the operations runbook. Install Node.js 22, the PostgreSQL 16 client and restic on the operations host. On the Ubuntu Docker host, obtain the current private PostgreSQL bridge address with `docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q postgres)"`. In the protected libpq service file, set `host=postgres`, `hostaddr` to that address, `port=5432`, `dbname=salesnergy` and `user=salesnergy_owner`. Match `postgres` in the protected password file and set `STORAGE_PATH=/srv/salesnergy/uploads` in the host operations environment. Refresh `hostaddr` in the backup job before dumping because recreating the container can change it. Run a restore drill, check external uptime monitoring and send a test alert before inviting pilot companies. [Operations and launch checks](phase-1-launch.md)
- Keep the prior image and static portal release. For an application rollback, switch both the image tag and the portal symlink to the same prior compatible release. Verify database compatibility first. If needed, follow the separate restore procedure on an isolated host.
