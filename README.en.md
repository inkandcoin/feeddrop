# FeedDrop

[中文](README.md) · [Deployment (ZH)](docs/DEPLOYMENT.md) · [Deployment Guide](docs/DEPLOYMENT.en.md)

Turn pushed content into standard Atom & JSON Feeds. TypeScript rewrite: **one codebase runs on both Cloudflare Workers (D1) and a regular VPS / Docker (Node ≥ 22 + SQLite)**. Bilingual UI (zh-CN / en), sharing the **Ink & Coin** design language with FeedGraph.

```
Collectors / Extensions ──POST /api/ingest──> FeedDrop ──/u/<id>.atom | .json──> Readers / FeedGraph
```

## Features

- **One codebase, two runtimes**: shared Hono routes and business logic, with storage adapters for Cloudflare D1 and Node's built-in `node:sqlite` (no native compilation dependency).
- **Clients & Feeds**: register collector clients with dedicated tokens; each client can idempotently create and manage its own feeds with ownership isolation.
- **Standard Feeds & Web Preview**: Atom 1.0 (`/u/<id>.atom`), JSON Feed 1.1 (`/u/<id>.json`), a clean HTML reading page (`/feed/<id>/`), and a combined `/u/all.atom` (also `/u/all.json`).
- **Strict Validation & Idempotent Updates**: whitelisted fields only; unknown or `derived` fields are rejected. Deduplicates by `(source, guid)`; content updates keep the same entry id. `published` is preserved (future timestamps clamped to now), while `fetched` and daily bucket `fetched_day` use UTC fetch time.
- **Security model**: PBKDF2-HMAC-SHA256 password hashing, SHA-256-only token storage, HMAC-signed session cookies (HttpOnly / SameSite=Lax / Secure behind HTTPS proxies). Node keeps the loopback-exempt machine endpoints; Workers has no loopback concept (all requests need credentials, documented). `/api/ingest` supports CORS.
- **SQLite data model**: append-only `entries` history plus materialized `latest_entries`, with indexes for source filtering, daily windows, and latest `fetched` per id. Deleting a feed keeps history.
- **Feed performance**: pre-render / lazy cache in `feed_cache`, `ETag` + `304`, `Cache-Control: private, max-age=60`. Up to 2000 entries per single feed and 300 entries for `/u/all.atom` to fit Workers free-tier CPU budgets.
- **Public Showcase / Demo Mode**: setting `FD_DEMO_MODE=1` makes `/` (and `/demo`) a public read-only showcase; the admin console stays at `/admin` / `/settings`. Mark feeds with `showcase` via CLI/API to expose `/u/<id>.atom|json` and `/feed/<id>/` publicly; cleanup only removes non-showcase visitor data.
- **Inbox Spool (Node only)**: drop `.jsonl` files into `data/inbox/<source_id>/`, drain via `feeddrop ingest <feed> --drain`, the Settings page, or `POST /api/drain`; files are renamed `.jsonl.done`. On Workers use HTTP `/api/ingest`.

## Architecture

```
src/
  app.ts         Shared Hono app: routes, auth gates, APIs, pages, feed output
  auth.ts        User/tokens/sessions/Throttle (Web Crypto PBKDF2 / SHA-256 / HMAC)
  contract.ts    Entry contract, canonical URL, stable ids, time/text helpers
  ingest.ts      normalize / accept / status / window queries
  pushfeed.ts    Clients, feeds, Atom/JSON rendering, feed_cache caching
  emit.ts        HTML preview, JSON Feed, escaping
  templates.ts   Server-rendered /client/<id> and uninitialized page
  worker.ts      Cloudflare Workers entry (D1 + Static Assets)
  node.ts        Node HTTP server entry (@hono/node-server)
  cli.ts         Node CLI (user/token/client/feed/ingest/db/bootstrap-sql)
  adapter/       d1.ts / node.ts (node:sqlite) storage adapters
  spool.ts       Node local inbox spool
  site.ts        FD_BASE_URL / FD_ICON site config
  node-config.ts Node config loader (env + optional config.toml)
web/             Reused bilingual static frontend (login/home/settings/CSS/JS/icon)
migrations/      SQLite / D1 migrations (0001_init.sql)
test/            node:test tests (auth / ingest / pushfeed / HTTP / CLI / contract)
scripts/         HTTP end-to-end smoke script (works for Node and Workers)
```

Tables: `meta`, `users`, `tokens`, `clients`, `feeds`, `entries` (append-only history, multiple rows per id), `latest_entries` (`PRIMARY KEY (source, id)` materialized latest), `feed_cache` (Atom/JSON pre-rendered cache).

## Quick Start (Node / Docker)

Requires **Node.js ≥ 22** (uses built-in `node:sqlite`).

```bash
npm ci
npm run build

# 1. Create admin user (Node CLI)
node dist/src/cli.js user set admin --password 'change-me-long-password'

# 2. Start server (default 127.0.0.1:8790)
node dist/src/cli.js serve --host 127.0.0.1 --port 8790
# or: npm start
```

Open `http://127.0.0.1:8790/`:

1. Sign in, click **+ Register Client**, save the one-time token.
2. Push items with `Authorization: Bearer <token>` (`url` and one of `body_html` / `body` / `text` are required; `channel` idempotently creates a feed by name):

```bash
curl -X POST http://127.0.0.1:8790/api/ingest \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"My Feed","url":"https://example.com/1","title":"Hello","text":"Body text"}'
```

3. Subscribe to `/u/<feed_id>.atom` or `/u/<feed_id>.json`, or preview at `/feed/<feed_id>/`.

Docker:

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'change-me-long-password'
```

Default port mapping is `127.0.0.1:8790:8790`; use a temporary host port with `FD_HOST_PORT=18790 docker compose up -d`. Data lives in the named volume `feeddrop-data` under `/app/data`. See the [Deployment Guide](docs/DEPLOYMENT.en.md).

## Cloudflare Workers Quick Start

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # put the printed database_id into wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote

# Initialize admin (choose one)
# A) One-time SQL (recommended; no password secret left behind)
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password 'change-me-long-password' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql
# B) Bootstrap via secrets on first request
# printf 'admin' | npx wrangler secret put FD_ADMIN_USER
# printf 'change-me-long-password' | npx wrangler secret put FD_ADMIN_PASSWORD

# Set FD_BASE_URL in wrangler.jsonc to your workers.dev URL, then:
npx wrangler deploy
```

`wrangler.jsonc` currently points at this repository's deployment (D1 `feeddrop`, custom domain `https://feeddrop-demo.inkandcoin.com` with `FD_BASE_URL`, plus workers.dev kept enabled); replace `database_id`, `database_name`, `routes`, and `FD_BASE_URL` for your own deployment. See the [Deployment Guide](docs/DEPLOYMENT.en.md) for local dev and full steps.

## Configuration

| Variable | Runtime | Meaning |
| --- | --- | --- |
| `FD_BASE_URL` | both | Public base URL (may include a subpath) used for Atom/JSON Feed and API links; falls back to request origin |
| `FD_ICON` | both | Absolute http(s) icon URL for feeds |
| `FD_SESSION_SECRET` | optional | Session HMAC signing secret; otherwise generated into SQLite/D1 `meta` on first user creation |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | both | Bootstrap admin: created on first request only when no user exists (Workers via secrets; Node via env; Node CLI `user set` recommended) |
| `FD_DEMO_MODE` | both | When `1`/`true`, `/` becomes the public read-only showcase and admin console lives at `/admin`; `/demo` is always available. Unset keeps the default behavior |
| `FD_ROOT` | Node | App/data root; auto-detected project root or compiled entry parent by default |
| `FD_DB_PATH` | Node | SQLite file path; default `<root>/data/feeddrop.db` |
| `FD_HOST` / `FD_PORT` | Node | Listen host/port (CLI `--host` / `--port` override; default 127.0.0.1:8790) |
| `FD_QUIET` | Node | Disable request/startup logs |

Node also supports `[site] base_url / icon` in `<root>/config.toml` or `~/.config/feeddrop/config.toml` (env wins). Workers bindings: D1 `DB`, static assets `ASSETS` (see `wrangler.jsonc`).

## CLI (Node)

```bash
node dist/src/cli.js [--root DIR] serve [--host HOST] [--port PORT]
node dist/src/cli.js [--root DIR] user status|set <name> [--password PW]
node dist/src/cli.js [--root DIR] token list|add [label]|delete <id>
node dist/src/cli.js [--root DIR] client list|add <name>|rename <key> <name>|delete <key>
node dist/src/cli.js [--root DIR] feed list|add <name> [--client <key>] [--showcase]|showcase <key> [on|off]|disable|enable|delete|status <key>
node dist/src/cli.js [--root DIR] ingest <feed_id|name> [--file FILE] [--drain] [--now ISO]
node dist/src/cli.js [--root DIR] demo cleanup --yes
node dist/src/cli.js [--root DIR] db backup <dest.sqlite>
node dist/src/cli.js bootstrap-sql --user <name> --password <pw>
```

The Docker image exposes a `feeddrop` command equivalent to `node dist/src/cli.js`.

## Development & Tests

```bash
npm run build
npm run typecheck
npm test                 # node:test: auth / ingest / pushfeed / HTTP / CLI / contract
npm run check:js         # syntax check web/i18n.js and web/ui.js
./tools/typecheck.sh     # JSDoc type check for web (jsconfig.json)
npm run smoke:node       # throwaway Node server + full HTTP smoke (44 checks)
```

Local Workers test:

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # edit FD_ADMIN_PASSWORD
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

## Compatibility & Intentional Differences vs. Python

- **API and feed contract kept**: `POST /api/ingest` (including `/api/ingest/<feed>`, Bearer/`?token=`, CORS, `channel` idempotent feed creation), `/u/<id>.atom`, `/u/<id>.json`, `/u/all.atom`, `/feed/<id>/`, `/client/<id>`, login/logout, `/settings` and `/api/feeds`, `/api/clients`, `/api/settings`, `/api/drain` (Node only), `/api/auth/user|password|tokens`, and `GET /api/ingest/<id>` status. Static assets, layout, and bilingual dictionaries are reused.
- **PBKDF2 uses 100,000 iterations** (Python used 210,000): Cloudflare Workers Web Crypto caps PBKDF2 at 100,000, so both runtimes use PBKDF2-HMAC-SHA256 with 100,000 iterations. Existing Python `auth.json` passwords would need rehashing; old JSON files are not read automatically.
- **No loopback exemption on Workers**: both `wrangler dev` and production Workers treat requests as external; `/u/*` and `/api/ingest` still require a session or token. Node keeps the loopback exemption, and reverse proxies must forward `X-Forwarded-For` (otherwise requests arriving from loopback proxy look local) and `X-Forwarded-Proto`.
- **Tighter admin APIs**: client-linked tokens can still manage their own feeds, but cannot call `/api/clients`, `/api/settings`, `/api/auth/*`, `/api/drain`, etc.
- **Caps**: 2000 entries per single feed (`FEED_LIMIT`); `/u/all.atom` / `/u/all.json` cap at 300 (`ALL_LIMIT`). Feed-level `<updated>` is the latest entry update time (falling back to feed `last_push`/`created`) instead of changing every request, so ETag/caching works.
- **Inbox spool is Node-only**: Workers returns 501 for `/api/drain`; the Settings spool section is hidden when empty.
- **JSONL logs → SQLite**: `entries` remains append-only with multiple rows per id; `latest_entries` is the materialized latest view; daily window semantics are kept via `fetched_day`; one `data/feeddrop.db` (plus WAL) replaces daily JSONL/client/feed/auth files.
- **Content safety**: preview keeps strict CSP (`script-src 'none'`) and `nosniff`; plain-text input is always escaped.

## Security Model

- Session cookie `fd_session`: HMAC-SHA256 signature (first 32 hex), 30-day expiry, `HttpOnly; SameSite=Lax`, `Secure` behind HTTPS.
- Tokens: 32-char base64url (24 random bytes), only SHA-256 stored; `last_used` updates throttled to once per minute. Deleting a client revokes its token but keeps feeds (unassigned).
- Login throttle: 5 failures from one IP → 30-second wait (per process/isolate memory).
- Ingest limits: 16 MB request, 200 rows per batch, 400,000 chars body; strict whitelist, explicit `derived` rejection; unknown fields reject the row and are reported; partial rejection returns 207.
- Isolation: client tokens can only manage their own feeds (by id or channel); ownership conflicts return errors.
- Deleting a feed keeps history; recreating the same name gets a new id and does not resurrect entries; `/u/all.atom` still includes historical entries (matching the old log semantics).

See the [Deployment Guide](docs/DEPLOYMENT.en.md) for deployment, backups, reverse proxy, and troubleshooting.

## License

MIT
