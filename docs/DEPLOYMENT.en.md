# FeedDrop Deployment Guide

[中文](DEPLOYMENT.md) · [README](../README.en.md)

FeedDrop is a single TypeScript codebase that runs on:

1. **Cloudflare Workers + D1 + Static Assets** (designed for the free plan, `*.workers.dev` by default);
2. **A VPS / Docker / bare Node ≥ 22 + SQLite** (`node:sqlite`, no native build dependencies).

Both runtimes share the same routes, auth, ingest validation, feed rendering, and `web/` frontend.

> This repository's `wrangler.jsonc` is configured for a live deployment: Worker `feeddrop`, D1 `feeddrop` (`database_id: 4631948b-705a-4496-84e0-d63505623853`), custom domain `feeddrop-demo.inkandcoin.com` (`routes[].custom_domain`, with `workers_dev: true` keeping `feeddrop.inkandcoin.workers.dev` enabled too), and `FD_BASE_URL=https://feeddrop-demo.inkandcoin.com`. For your own account, replace the D1 configuration, domain, and `FD_BASE_URL` as described below.

---

## Contents

- [Deploy to Cloudflare Workers from scratch](#deploy-to-cloudflare-workers-from-scratch)
- [Cloudflare local development (wrangler dev + local D1)](#cloudflare-local-development-wrangler-dev--local-d1)
- [VPS / Docker / bare Node deployment](#vps--docker--bare-node-deployment)
- [Reverse proxy and HTTPS](#reverse-proxy-and-https)
- [Configuration](#configuration)
- [Admin initialization and CLI](#admin-initialization-and-cli)
- [Backup, export, and restore](#backup-export-and-restore)
- [Inbox spool (data/inbox, Node only)](#inbox-spool-datainbox-node-only)
- [Security model and Workers vs. Node differences](#security-model-and-workers-vs-node-differences)
- [Development and test commands](#development-and-test-commands)
- [Troubleshooting](#troubleshooting)

---

## Deploy to Cloudflare Workers from scratch

Prerequisites: Node.js ≥ 22 (local build and `bootstrap-sql`), npm, and a Cloudflare account with Workers and D1 enabled.

### 1. Install dependencies and log in to Wrangler

```bash
npm ci
npx wrangler login
# Or use an API token (needs Workers Scripts:Edit, D1:Edit, Account:Read, etc.):
# export CLOUDFLARE_API_TOKEN=...
```

Check the account:

```bash
npx wrangler whoami
```

### 2. Create the D1 database

```bash
npx wrangler d1 create feeddrop
```

The output contains something like:

```jsonc
{
  "binding": "feeddrop",
  "database_name": "feeddrop",
  "database_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
}
```

Put `database_id` into `wrangler.jsonc` → `d1_databases[0].database_id` (keep `binding: "DB"` and `migrations_dir: "migrations"`). If the name is already taken in your account, use a suffix such as `feeddrop-ts` and update `database_name` and the commands below.

### 3. Apply migrations

```bash
npx wrangler d1 migrations apply feeddrop --remote
```

`migrations/0001_init.sql` creates `meta`, `users`, `tokens`, `clients`, `feeds`, `entries`, `latest_entries`, `feed_cache`, and indexes. Wrangler auto-confirms in non-interactive mode; add `CI=1` in CI/local scripts if needed.

### 4. Initialize the admin user (choose one)

There is no default password. Workers has no loopback exception, so initialize the first user before logging in:

**Option A: generate SQL locally and execute once (recommended; leaves no password secret in the Worker)**

```bash
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password 'a-strong-password-8plus' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql
rm -f init-admin.sql
```

`bootstrap-sql` uses Node Web Crypto to compute the PBKDF2-HMAC-SHA256 hash (100,000 iterations) with a random salt and prints SQL inserting `meta.session_secret` and the `users` row. Running it again resets that user's password and session secret.

**Option B: bootstrap via Worker secrets on first request**

```bash
printf 'admin' | npx wrangler secret put FD_ADMIN_USER
printf 'a-strong-password-8plus' | npx wrangler secret put FD_ADMIN_PASSWORD
```

After deploy, the first request checks: if no user exists and both variables are set, it creates the admin and stores a session secret. Once a user exists, these variables are ignored. You can delete them afterwards (the user stays in D1):

```bash
npx wrangler secret delete FD_ADMIN_USER
npx wrangler secret delete FD_ADMIN_PASSWORD
```

You can also change the password/username from the Settings page after signing in.

### 5. Configure the public base URL and deploy

`wrangler.jsonc` `vars`:

```jsonc
"vars": {
  "FD_BASE_URL": "https://feeddrop-demo.inkandcoin.com",
  "FD_ICON": ""
}
```

- If you don't know your `workers.dev` URL before the first deploy (`https://<worker-name>.<your-subdomain>.workers.dev`), leave `FD_BASE_URL` empty; the Worker falls back to the request origin, then set it and redeploy.
- Replace it with your own `https://...workers.dev` URL if different.
- A fresh deployment can start with only the built-in `workers.dev` trigger and bind a custom domain later (section 7). This repository currently binds `feeddrop-demo.inkandcoin.com` and keeps `workers.dev` enabled too.

Deploy:

```bash
npx wrangler deploy
```

Expected output:

```
Uploaded feeddrop (...)
Deployed feeddrop triggers (...)
  https://feeddrop-demo.inkandcoin.com
```

Check the health endpoint and login page:

```bash
curl -sS https://feeddrop-demo.inkandcoin.com/healthz     # {"ok":true}
curl -sS -o /dev/null -w '%{http_code}\n' https://feeddrop-demo.inkandcoin.com/login  # 200
```

### 6. End-to-end acceptance

The repository includes a shared HTTP smoke script (login → register client + token → create feed → CORS preflight → ingest create/update/duplicate/partial rejection → channel idempotent feed → Atom/JSON/ETag 304 → preview/client page/settings → rename/disable/enable → token management → logout, 44 checks):

```bash
node scripts/smoke.mjs \
  --base https://feeddrop-demo.inkandcoin.com \
  --user admin \
  --password 'your-admin-password'
```

> If outbound internet requires a proxy, Node 22 supports `NODE_USE_ENV_PROXY=1`. You can also verify manually with curl/browser using the same flow.

### 7. Bind a custom domain (current deployment uses feeddrop-demo.inkandcoin.com)

1. Prepare DNS/TLS (e.g. point `drop.example.com` to Workers or host the zone on Cloudflare);
2. Cloudflare Dashboard → Workers & Pages → `feeddrop` → Settings → Domains & Routes → Add → Custom domain, or add to `wrangler.jsonc`:

   ```jsonc
   "routes": [
     { "pattern": "drop.example.com", "custom_domain": true }
   ]
   ```

3. Set `FD_BASE_URL` to `https://drop.example.com` (and `FD_ICON` if needed) and run `npx wrangler deploy`;
4. `feed_cache` automatically re-renders when `base_url` changes;
5. If another service/Traefik route already uses that hostname, coordinate the cutover first.

### 8. Backups and export on Cloudflare

```bash
# Export full SQL (schema + data)
npx wrangler d1 export feeddrop --remote --output feeddrop-backup.sql

# Restore into a new database (example)
npx wrangler d1 create feeddrop-restore
npx wrangler d1 execute feeddrop-restore --remote --file feeddrop-backup.sql

# D1 Time Travel (point-in-time restore; see `npx wrangler d1 time-travel --help`)
npx wrangler d1 time-travel info feeddrop --remote
```

Validate a restore against a throwaway database first.

### 9. Free-plan and performance notes

- Static assets (`web/base.css`, `ui.js`, `i18n.js`, `favicon.svg`, …) are served directly by Workers Static Assets without invoking the Worker; dynamic paths (`/`, `/settings`, `/login`, `/api/*`, `/u/*`, `/feed/*`, `/client/*`, `/healthz`) are routed to the Worker via `run_worker_first` for auth/rendering.
- Feed cache: `feed_cache(feed_key, format)` stores rendered Atom/JSON responses and ETags. On successful ingest the Worker pre-renders the affected feed and `all` when estimated body size is under 250 KB; entries are tagged with `FD_BASE_URL`/`FD_ICON` so changing them invalidates old bodies. Cache misses render lazily and are stored. Responses include `ETag` (`If-None-Match` → `304`) and `Cache-Control: private, max-age=60` to avoid shared proxies bypassing token auth.
- `/u/all.atom` and `/u/all.json` cap at 300 entries (`ALL_LIMIT`); single feeds cap at 2000 (`FEED_LIMIT`); preview pages show 20.
- PBKDF2 uses 100,000 iterations (Workers Web Crypto cap) and only runs on login. Normal reads do SHA-256 token or HMAC session checks.
- SQL is indexed: `latest_entries(source, published)`, `entries(source, id, fetched, seq)`, `entries(fetched_day)`, etc.

---

## Cloudflare local development (wrangler dev + local D1)

```bash
npm ci
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars
# Edit .dev.vars:
# FD_ADMIN_USER=admin
# FD_ADMIN_PASSWORD=dev-password-123
# FD_BASE_URL=http://127.0.0.1:8787
npx wrangler dev --local --port 8787
```

Notes:

- `.dev.vars` is gitignored; never commit it. It overrides `wrangler.jsonc` `vars`, so setting `FD_BASE_URL` to `http://127.0.0.1:8787` prevents local responses from linking to production.
- Local D1 state lives in `.wrangler/state/v3/d1`; remove `.wrangler` to reset (then re-run migrations).
- Local Workers has **no loopback exemption** either: `/u/*` needs a token/session and console pages need login, matching production Workers.
- Full smoke:

  ```bash
  node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
  ```

- Credential-free build check: `npx wrangler deploy --dry-run`.

---

## VPS / Docker / bare Node deployment

Requires **Node.js ≥ 22** (`node:sqlite` in 22.x prints an ExperimentalWarning; suppress with `NODE_OPTIONS=--disable-warning=ExperimentalWarning` or `node --disable-warning=ExperimentalWarning`; the Docker image and npm scripts already do).

### 1. Bare Node

```bash
npm ci
npm run build

# Create admin (data goes to ./data/feeddrop.db by default; use --root or FD_ROOT to choose)
node --disable-warning=ExperimentalWarning dist/src/cli.js user set admin --password 'strong-password-8plus'

# Start (default 127.0.0.1:8790)
FD_BASE_URL=https://drop.example.com \
node --disable-warning=ExperimentalWarning dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

Optional `config.toml` (`<root>/config.toml` or `~/.config/feeddrop/config.toml`):

```toml
[site]
base_url = "https://drop.example.com"
icon = "https://drop.example.com/icon.png"
```

`FD_BASE_URL` / `FD_ICON` env vars take priority.

`FD_DB_PATH` selects the SQLite file; `FD_ROOT` sets the app/data root (falls back to the compiled project root for `web/`/`migrations/` if missing). Startup/CLI auto-applies pending migrations from `migrations/`.

Health check:

```bash
curl -sS http://127.0.0.1:8790/healthz   # {"ok":true}
```

Signals: `SIGTERM` / `SIGINT` shut the HTTP server down gracefully.

### 2. Docker Compose (recommended)

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'strong-password-8plus'
docker compose ps        # wait for healthy
```

- Default mapping `127.0.0.1:8790:8790`; if 8790 is taken:

  ```bash
  FD_HOST_PORT=18790 docker compose up -d
  ```

- All state lives in the named volume `feeddrop-data` at `/app/data` (`feeddrop.db` + `-wal/-shm`, plus inbox).
- Runs as non-root user `node`, includes the `feeddrop` command (equivalent to `node dist/src/cli.js`) and a `HEALTHCHECK` hitting `/healthz`.
- Configure env vars in `.env` or the compose file (`FD_BASE_URL`, `FD_ADMIN_USER/PASSWORD`, `FD_SESSION_SECRET`, etc.).

### 3. Admin initialization in Docker

```bash
# Option A: CLI (recommended)
docker compose exec feeddrop feeddrop user set admin --password 'strong-password-8plus'

# Option B: compose environment (only used while no user exists yet)
# environment:
#   FD_ADMIN_USER: admin
#   FD_ADMIN_PASSWORD: 'strong-password-8plus'
```

### 4. Bare Node verification

`npm run smoke:node` starts a throwaway Node server in a temp directory, creates an admin, runs the 44-check HTTP smoke flow, and cleans up (default temp port 18790, override with `FD_SMOKE_PORT`).

---

## Reverse proxy and HTTPS

Node listens on `127.0.0.1` by default; terminate TLS in front of it. **You must forward `X-Forwarded-For`**: Node only treats a request as local when the TCP peer is loopback **and** there is no `X-Forwarded-For` header. Without it, proxied public requests would be mistaken for local. Also forward `X-Forwarded-Proto` for Secure cookies and absolute link generation.

Nginx example:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name drop.example.com;

    ssl_certificate     /etc/letsencrypt/live/drop.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/drop.example.com/privkey.pem;

    client_max_body_size 16m;   # matches MAX_BODY (16 MB)

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy example (handles TLS and `X-Forwarded-*` automatically):

```
drop.example.com {
    reverse_proxy 127.0.0.1:8790
    request_body {
        max_size 16MB
    }
}
```

Then set `FD_BASE_URL=https://drop.example.com` and restart; cached feed links refresh automatically when base_url changes.

---

## Configuration

| Variable | Runtime | Default | Meaning |
| --- | --- | --- | --- |
| `FD_BASE_URL` | Workers / Node | empty | Public base URL (trailing `/` stripped, subpaths supported) for Atom/JSON Feed and API links; falls back to request origin for feed output when empty |
| `FD_ICON` | Workers / Node | empty | Feed icon URL (must be `http(s)://`) |
| `FD_SESSION_SECRET` | Workers / Node | generated in DB | Session HMAC key (recommended: `openssl rand -hex 32`; even-length hex is used as bytes, other strings as UTF-8 bytes); if unset, a random 32-byte hex secret is stored in `meta.session_secret` on first user creation |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | Workers / Node | empty | Bootstrap admin: created on first request only when no user exists (Workers secrets; Node env optional, CLI `user set` recommended) |
| `FD_ROOT` | Node | auto-detected | App/data root; `data/` lives under it |
| `FD_DB_PATH` | Node | `<root>/data/feeddrop.db` | SQLite file path |
| `FD_HOST` / `FD_PORT` | Node | `127.0.0.1` / `8790` | Listen address/port; CLI `--host/--port` win |
| `FD_QUIET` | Node | unset | Any non-empty value disables startup/request logs |
| `FD_DEMO_MODE` | Workers / Node | unset | When `1`/`true`, `/` is the public read-only showcase page and `/demo` is always public; admin console stays at `/admin` and `/settings`; Workers cron cleanup also requires this flag |

Workers bindings:

- D1: `DB` (`wrangler.jsonc` → `d1_databases`)
- Static assets: `ASSETS` (`wrangler.jsonc` → `assets.directory = ./web`)
- Env/secrets: `FD_BASE_URL`, `FD_ICON` in `vars`; admin/optional secret via `wrangler secret put` / `.dev.vars`.

Node config files: `[site] base_url / icon` in `<root>/config.toml` or `~/.config/feeddrop/config.toml` (env wins; Workers does not read local TOML).

---

## Admin initialization and CLI

All Node CLI commands accept global `--root <dir>` (before the subcommand):

```bash
node dist/src/cli.js [--root DIR] <command>
```

| Command | Purpose |
| --- | --- |
| `user status` | Show current user |
| `user set <name> [--password PW]` | Create/reset username and password (prompts twice without `--password`) |
| `token list / add [label] / delete <id>` | Manage tokens (plaintext shown once) |
| `client list / add <name> / rename <key> <name> / delete <key>` | Manage collector clients (`add` mints a token; `delete` revokes it and unassigns feeds) |
| `feed list / add <name> [--client <key>] [--showcase] / showcase <key> [on\|off] / disable <key> / enable <key> / delete <key> / status <key>` | Manage feeds; `add` is idempotent by name; `--showcase` / `feed showcase` marks a public read-only showcase feed; delete keeps history; `status` prints latest entries |
| `demo cleanup --yes` | Hard-delete all non-showcase clients/tokens/feeds/entries/cache while preserving showcase feeds, their owning client/token, admin tokens, users, and meta |
| `ingest <feed_id\|name> [--file FILE] [--drain] [--now ISO]` | Write JSON/JSONL directly (no HTTP); `--drain` processes `data/inbox/<source_id>/*.jsonl` |
| `db backup <dest.sqlite>` | Consistent SQLite snapshot via `VACUUM INTO` (destination must not exist) |
| `bootstrap-sql --user <name> --password PW` | Print SQL to initialize admin in Workers D1 |

`--now` fixes the time for tests; `ingest` exits 2 when rows are rejected.

---

## Backup, export, and restore

### Node / Docker (SQLite)

**Online backup (recommended, no downtime):**

```bash
# Bare Node
node dist/src/cli.js --root /path/to/feeddrop db backup /path/to/backups/feeddrop-$(date +%F).sqlite

# Docker
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite
docker compose cp feeddrop:/app/data/backup.sqlite ./feeddrop-backup.sqlite
```

`VACUUM INTO` writes a complete, compacted single-file SQLite database.

**Cold backup:** stop the service and copy `data/feeddrop.db` (plus `-wal` / `-shm` if present).

**Restore:**

```bash
# Bare Node
# 1) Stop the service
# 2) Replace data/feeddrop.db with the backup and remove leftover feeddrop.db-wal / feeddrop.db-shm
# 3) Start the service

# Docker (named volume feeddrop-data)
docker compose down
docker compose run --rm \
  -v "$PWD/feeddrop-backup.sqlite:/tmp/backup.sqlite:ro" \
  --entrypoint sh feeddrop -c \
  'rm -f /app/data/feeddrop.db-wal /app/data/feeddrop.db-shm && cp /tmp/backup.sqlite /app/data/feeddrop.db'
docker compose up -d
```

Migrations are checked at startup, so restoring an older snapshot applies any pending migrations.

### Cloudflare Workers (D1)

```bash
npx wrangler d1 export feeddrop --remote --output feeddrop-backup.sql
```

Restore by creating a new D1 database and running `wrangler d1 execute <new-db> --remote --file feeddrop-backup.sql`; D1 also offers Time Travel (`npx wrangler d1 time-travel --help`).

---

## Inbox spool (data/inbox, Node only)

1. Drop `.jsonl` files into `<root>/data/inbox/<source_id>/` (one JSON entry per line, same fields as HTTP ingest);
2. Drain via Settings → "Drain Now", `POST /api/drain`, or:

   ```bash
   node dist/src/cli.js --root /path feeddrop ingest <feed_id-or-name> --drain
   ```

3. Successful files are renamed `*.jsonl.done`; failed batches stay in place and are listed in `rejected`;
4. `/api/settings` returns `spool` for the Settings page.

Workers has no local filesystem, so there is no inbox or `/api/drain` (returns 501); use `POST /api/ingest` / `POST /api/ingest/<feed>`.

---

## Public Showcase / Demo Mode

The demo deployment (`feeddrop-demo.inkandcoin.com`) uses a two-layer model:

- **Showcase layer**: feeds marked `showcase=1` and their entries, permanently preserved across cleanup/reset and publicly readable;
- **Visitor layer**: everything else (clients/tokens/feeds/entries), hard-deleted on cleanup;
- Showcase content is pushed by a dedicated collector client through normal `/api/ingest`; no hardcoded seed content in code.

### 1. Create the showcase collector client and token

Sign in at `/admin` (or use CLI):

```bash
# Dedicated collector client; token is shown once — store it in the collector client
feeddrop client add showcase-collector

# Create a feed owned by that client and mark it showcase
feeddrop feed add "Showcase Feed" --client showcase-collector --showcase
```

Toggle an existing feed any time:

```bash
feeddrop feed showcase "Showcase Feed" on    # or off
feeddrop feed list                           # shows [showcase]
```

Or via admin API:

```http
POST /api/feeds
Cookie: fd_session=...
Content-Type: application/json

{"name":"Showcase Feed","showcase":true}
```

Only admins (session or unlinked admin token) can set `showcase`; client tokens receive 403.

### 2. Push from the collector client

Use the client token with the normal ingest endpoint:

```bash
curl -X POST https://feeddrop-demo.inkandcoin.com/api/ingest/<feed_id> \
  -H 'Authorization: Bearer <showcase-collector-token>' \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/demo-1","title":"Sample Article","body_html":"<p>Body</p>"}'
```

You can also use `POST /api/ingest` with `{"channel":"Showcase Feed", ...}` (that feed must belong to this client). Re-pushing the same `(source, guid)` with unchanged content counts as duplicated; body updates keep the entry id.

### 3. Public routes and admin

The demo Worker sets `FD_DEMO_MODE=1`:

| Path | Access |
| --- | --- |
| `/`, `/demo` | Public; lists `showcase=1` feeds with preview / Atom / JSON links |
| `/feed/<showcase id>/` | Public read-only preview (`noindex`, strict CSP, `no-referrer`) |
| `/u/<showcase id>.atom` / `.json` | Public read-only Atom / JSON Feed (`noindex`; ETag/304 caching retained) |
| `/u/<non-showcase>`, `/u/all.*`, `/feed/<non-showcase>/`, `/client/*` | Existing auth unchanged (Workers needs token/session; Node machine endpoints keep loopback exemption) |
| `/admin`, `/settings`, `/api/*` | Admin console/APIs; client tokens still rejected on admin APIs |

Without `FD_DEMO_MODE`, `/` remains the original admin-gated page; only the extra `/demo` and showcase feed public routes are available, so existing deployments are unaffected.

### Minimal prompt for a pushing agent (copyable)

> You are responsible for pushing content to the FeedDrop demo showcase. Read env vars `FEEDDROP_BASE_URL`, `FEEDDROP_TOKEN`, `FEEDDROP_FEED_ID`; only call `POST /api/ingest/$FEEDDROP_FEED_ID` (`Authorization: Bearer $FEEDDROP_TOKEN`) and `GET` the same path to verify. Do not call admin APIs, change config, create/delete feeds, or print the token. Each JSON item may only use whitelisted fields `guid,url,title,body_html,body,text,published,author,lang,kind` (`url` and one body field are required; keep `guid` stable; `kind` is `article|excerpt|note|thread|video|podcast`; batch 1–20 items). Handle responses: `200` ok; `207` inspect `rejected` and fix failed rows; `400` check payload/feed; `401/403` stop and report; retry `5xx`/network errors at most twice with backoff. Then verify with `GET /api/ingest/$FEEDDROP_FEED_ID` and public `/u/<feed_id>.atom`, and report accepted/updated/duplicated/rejected plus preview links.

### 4. Cleanup / reset

**Node (manual or external scheduled job):**

```bash
feeddrop demo cleanup --yes
```

**Cloudflare Workers (optional Cron Trigger):**

The Worker exports a `scheduled` handler; add a Cron trigger to `wrangler.jsonc` and redeploy (`FD_DEMO_MODE` must be enabled):

```jsonc
"triggers": {
  "crons": ["0 4 * * *"]   // daily cleanup at 04:00 UTC
}
```

Cleanup rules (`src/demo.ts`):

- Keeps: `users`, `meta`, all `showcase=1` feeds, their entries/latest/cache, clients owning showcase feeds plus their tokens, and tokens not linked to a client (e.g. admin CLI tokens);
- Deletes: all non-showcase entries/latest_entries/feed_cache (`all` cache is always invalidated), non-showcase feeds, and clients not owning showcase feeds plus their tokens;
- Does not restore deleted showcase feeds: mark showcase feeds before enabling cleanup/cron, otherwise they are treated as visitor data.

---

## Security model and Workers vs. Node differences

| Item | Node (VPS / Docker) | Cloudflare Workers |
| --- | --- | --- |
| Password hash | PBKDF2-HMAC-SHA256, 100,000 iterations | Same (Web Crypto cap 100,000; Python used 210,000) |
| Token storage | SHA-256 only; `last_used` updated at most once per minute | Same |
| Session cookie | `fd_session`, HMAC-SHA256 signed, 30 days, HttpOnly/SameSite=Lax, Secure when `X-Forwarded-Proto=https` | Same, Secure when URL/proxy is https |
| Machine endpoints `/u/*`, `/api/ingest*` | Token/session, or loopback with no `X-Forwarded-For` | **No loopback exemption**; always requires token/session (admin login cookie also works) |
| Console pages/APIs | Session or token; when no user exists only loopback is allowed | Session or token; no user → 403 no-user, bootstrap admin needed |
| Client tokens | Can manage own feeds (`/api/feeds`, `/api/ingest`); cannot call admin APIs | Same |
| Inbox spool / `/api/drain` | Available | Not available (501; hidden in Settings) |
| Feed cache | `feed_cache` + SQLite file | `feed_cache` + D1 (lower CPU) |

Additional security details:

- Strict ingest whitelist: `guid,url,title,body_html,body,text,published,author,lang,kind`; `derived` explicitly rejected; unknown fields reject the row; `channel` is stripped at the entry point for feed selection.
- `canonical_url` strips `utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`, `ref`, `spm`, `from`, `share_*` and fragments; lowercase scheme/host.
- Entry id is `sha1(source|guid).slice(0,16)` prefixed `push:`; content updates append history but preserve the id.
- Body max 400,000 chars, 200 rows per batch, 16 MB request; clear 4xx errors.
- Preview responses carry `Content-Security-Policy: ... script-src 'none'` and `X-Content-Type-Options: nosniff`.
- Login throttling is per process/isolate in memory (5 failures / 30 s).
- Deleting a client revokes its token and unassigns feeds; deleting a feed keeps `entries`/`latest_entries` history, and `/u/all.atom` still includes those entries.

---

## Development and test commands

```bash
npm ci
npm run build        # tsc -> dist/
npm run typecheck    # TypeScript check
npm test             # node:test, runs compiled dist/test/*.test.js
npm run check:js     # syntax check web/i18n.js, web/ui.js
./tools/typecheck.sh # JSDoc type check for web (jsconfig.json)
npm run smoke:node   # throwaway Node server + 44-check HTTP smoke
```

Test coverage (36 `node:test` cases): PBKDF2 users/sessions/tokens/throttle (`auth.test.ts`), ingest whitelist/dedupe/update same id/old article fetched bucket/window query/future clamp/JSONL/spool (`ingest.test.ts`), client & feed lifecycle/Atom & JSON Feed/cache ETag/feed stats/all cap (`pushfeed.test.ts`), full real HTTP flow & isolation/no-user & bootstrap/spool (`http.test.ts`), full CLI & bootstrap-sql/db backup (`cli.test.ts`), URL/language/text/time helpers (`contract.test.ts`).

Local Cloudflare test:

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars
npx wrangler dev --local --port 8787
# another terminal:
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

Pre-deploy check: `npx wrangler deploy --dry-run`.

---

## Troubleshooting

**Q: `wrangler deploy` fails with invalid database id / D1 not found?**
`wrangler.jsonc` still has another account's ID or a placeholder; run `npx wrangler d1 create feeddrop` and update, or check `wrangler d1 list`.

**Q: Workers login fails with `Pbkdf2 failed: iteration counts above 100000 are not supported`?**
The code uses 100,000 iterations (`ITER` in `src/auth.ts`); do not raise it — Cloudflare Web Crypto caps PBKDF2 at 100,000. Re-generate old hashes with `bootstrap-sql` or `user set`.

**Q: After deploy `/` redirects to `/login` but no user can log in / API returns `reason: no-user`?**
Initialize the admin: run `bootstrap-sql` against D1, or set `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` secrets and make one request (bootstrap only runs while no user exists).

**Q: Node behind Nginx/Caddy lets untrusted requests read `/u/*` without a token?**
The proxy is not forwarding `X-Forwarded-For`. Add `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (Caddy does this by default). Also verify `FD_BASE_URL` and `X-Forwarded-Proto`.

**Q: Updated title/body but readers still see old feed content?**
Outputs use `feed_cache` and `ETag`, but a successful ingest (`accepted+updated>0`) refreshes that feed and `all`. Check reader-side caching too. Changing `FD_BASE_URL`/`FD_ICON` invalidates automatically; you can also clear with `DELETE FROM feed_cache` (SQLite directly or `wrangler d1 execute feeddrop --remote --command "DELETE FROM feed_cache"`).

**Q: Node prints `ExperimentalWarning: SQLite is an experimental feature`?**
That's Node 22's built-in `node:sqlite` notice; functionality is fine. Hide it with `--disable-warning=ExperimentalWarning` or `NODE_OPTIONS=--disable-warning=ExperimentalWarning` (the Docker image sets it).

**Q: Docker port 8790 is already in use?**
Use `FD_HOST_PORT=18790 docker compose up -d`, then access `http://127.0.0.1:18790`.

**Q: Can I import old Python `data/` (JSONL, clients.json, auth.json)?**
Not automatically. The new version uses SQLite; the old service can stay untouched. To migrate history, read entries via the old API/CLI and replay them into the new `/api/ingest/<feed>` (create feeds first); users/passwords must be recreated.

**Q: `/api/feeds` returns relative feed URLs?**
Set `FD_BASE_URL` (Workers: `wrangler.jsonc` vars or `.dev.vars`; Node: env or `config.toml`) and deploy/restart. Feed output itself falls back to the request origin when unset.
