# Dependencies

Free and open source only. Add a row before adding a package. Review: licence (MIT, Apache-2.0, BSD, ISC are fine), maintenance, security history.

| Package | Used for | Licence | Added by / date |
|---|---|---|---|
| turbo | Monorepo task runner (root) | MIT | Claude Code, 2026-11-17 |
| eslint, @eslint/js, globals, eslint-config-prettier | Linting (root, packages/config) | MIT | Claude Code, 2026-11-17 |
| eslint-plugin-react-hooks | React hooks lint rules | MIT | Claude Code, 2026-11-17 |
| prettier | Formatting | MIT | Claude Code, 2026-11-17 |
| vitest | Unit and integration tests | MIT | Claude Code, 2026-11-17 |
| express | REST API server (apps/api) | MIT | Claude Code, 2026-11-17 |
| helmet | Security headers (apps/api) | MIT | Claude Code, 2026-11-17 |
| pino, pino-http | Structured logging with redaction (api, worker) | MIT | Claude Code, 2026-11-17 |
| zod | Config and input validation | MIT | Claude Code, 2026-11-17 |
| supertest | HTTP tests (apps/api, dev) | MIT | Claude Code, 2026-11-17 |
| knex, pg | Migrations, queries, Postgres driver (packages/db) | MIT | Claude Code, 2026-11-17 |
| bullmq, ioredis | Background jobs on Redis (apps/worker) | MIT | Claude Code, 2026-11-17 |
| react, react-dom | Web and admin UI | MIT | Claude Code, 2026-11-17 |
| vite, @vitejs/plugin-react | Web and admin build/dev server | MIT | Claude Code, 2026-11-17 |
| argon2 | Password hashing, argon2id (apps/api) | MIT | Claude Code, 2026-11-17 |
| jose | Signing and verifying JWT access tokens (apps/api) | MIT | Claude Code, 2026-11-17 |
| nodemailer | Sending email over SMTP (apps/api) | MIT-0 | Claude Code, 2026-11-17 |
| cookie-parser | Reading the refresh-token cookie (apps/api) | MIT | Claude Code, 2026-11-17 |
| react-router | Page routing in the web app | MIT | Claude Code, 2026-11-17 |
| @tanstack/react-query | Server data loading in the web app | MIT | Claude Code, 2026-11-17 |
| react-hook-form, @hookform/resolvers | Forms with the shared Zod schemas | MIT | Claude Code, 2026-11-17 |
| qrcode | QR code for setting up two-step sign-in | MIT | Claude Code, 2026-11-17 |
| tailwindcss, @tailwindcss/vite | Styling over design tokens (v4, CSS-first) | MIT | Claude Code, 2026-11-17 |
| busboy | Streaming multipart/form-data parser for file uploads (apps/api) | MIT | Antigravity, 2026-11-18 |
| decimal.js | Exact decimal maths for quotation totals, tax, exchange rates and stock quantities (packages/shared, apps/api), as docs/rules/money-accounting.md asks | MIT | Claude Code, 2026-12-03 |
| graphql, graphql-yoga, dataloader | Fixed, read-only dashboard operations and request-local batching | MIT | Codex, 2026-12-04 |
| exceljs | Import and export XLSX workbooks | MIT | Codex, 2026-12-04 |
| yauzl | Check workbook ZIP entries and expansion limits before reading XLSX | MIT | Codex, 2026-12-04 |
| pdfkit | Generate paginated PDF reports in background jobs | MIT | Codex, 2026-12-04 |
| cross-spawn 7.1.1 | Patched transitive version for the Argon2 and linting dependency chains | MIT | Codex, 2026-12-07 |
| socket.io, socket.io-client 4.8.4 | Authenticated chat change signals and real-time browser and integration clients | MIT | Codex, 2026-12-04 |
| ws 8.23.1 | Patched transitive WebSocket version pinned for Engine.IO client | MIT | Codex, 2026-12-04 |
| uuid 11.1.1 | Patched transitive UUID version for ExcelJS workbook generation | MIT | Codex, 2026-12-04 |
| glob 14.0.6 | Patched transitive version for the ExcelJS ZIP writer | BlueOak-1.0.0 | Codex, 2026-12-07 |
| minimatch 11.0.10 | Patched transitive version for the archive and linting dependency chains | BlueOak-1.0.0 | Codex, 2026-12-07 |
| unzipper 0.12.5 | Updates the ExcelJS ZIP reader and removes its legacy glob dependency chain | MIT | Codex, 2026-12-07 |
| restic | Host operations tool for encrypted database and file backups and recovery drills | BSD-2-Clause | Codex, 2026-12-07 |
| Next.js 16.5.1 | Server rendering, routing, and SEO metadata for the public Salesnergy marketing website | MIT | Codex, 2026-12-08 |
| Docker Compose plugin | Runs the production services on the VPS | [Apache-2.0](https://github.com/docker/compose/blob/main/LICENSE) | Codex, 2026-12-11 |
| Redis 8 | Production Compose service for persistent job queues | [AGPL-3.0 license option](https://redis.io/legal/licenses/) | Codex, 2026-12-11 |
| Certbot | Obtains and renews nginx TLS certificates on the VPS | [Apache-2.0](https://github.com/certbot/certbot/blob/main/LICENSE.txt) | Codex, 2026-12-11 |
