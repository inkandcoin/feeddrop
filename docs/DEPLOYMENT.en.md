# FeedDrop Deployment Guide

[中文](DEPLOYMENT.md) · [README](../README.en.md)

One TypeScript codebase for **Cloudflare Workers (D1)** and **Node ≥ 22 / Docker (node:sqlite)**.

> Current demo setup: Worker `feeddrop`, D1 `feeddrop` (`4631948b-705a-4496-84e0-d63505623853`), custom domain `https://feeddrop-demo.inkandcoin.com` (`https://feeddrop.inkandcoin.workers.dev` also enabled), `FD_DEMO_MODE=1`, `FD_BASE_URL=https://feeddrop-demo.inkandcoin.com`. Admin console: `/admin` (`/settings` also works). For your own deploy, replace the D1 ID, domain, and `routes`.

## 1. Deploy to Cloudflare Workers

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # put database_id into wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote
```

Initialize an admin (choose one):

```bash
# A) One-time SQL (recommended; no password secret left behind)
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password 'strong-password-8plus' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql

# B) Create on first request via secrets (delete secrets afterwards if desired)
printf 'admin' | npx wrangler secret put FD_ADMIN_USER
printf 'strong-password-8plus' | npx wrangler secret put FD_ADMIN_PASSWORD
```

Configure `wrangler.jsonc` vars (`FD_BASE_URL`, optional `FD_ICON`, `FD_DEMO_MODE`) and optional custom domain:

```jsonc
"routes": [{ "pattern": "feeddrop-demo.inkandcoin.com", "custom_domain": true }],
"vars": { "FD_BASE_URL": "https://feeddrop-demo.inkandcoin.com", "FD_ICON": "", "FD_DEMO_MODE": "1" }
```

Deploy and verify:

```bash
npx wrangler deploy
curl -sS https://feeddrop-demo.inkandcoin.com/healthz   # {"ok":true}
node scripts/smoke.mjs --base https://feeddrop-demo.inkandcoin.com --user admin --password 'pw'
```

Only `workers.dev` is used unless a custom domain route is added (zone must be in the same account). `wrangler deploy --dry-run` checks the build without deploying.

**Local wrangler dev**:

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # edit admin password; optionally FD_BASE_URL=http://127.0.0.1:8787
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

Local D1 lives in `.wrangler/state`; delete `.wrangler` to reset.

## 2. Node / Docker / Reverse Proxy

**Bare Node** (Node ≥ 22; suppress the `node:sqlite` warning with `--disable-warning=ExperimentalWarning`):

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password 'strong-password-8plus'
FD_BASE_URL=https://drop.example.com node dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

Optional `config.toml` (`<root>/config.toml` or `~/.config/feeddrop/config.toml`):

```toml
[site]
base_url = "https://drop.example.com"
icon = "https://drop.example.com/icon.png"
```

**Docker Compose** (data in named volume `feeddrop-data` at `/app/data`):

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'strong-password-8plus'
FD_HOST_PORT=18790 docker compose up -d --build   # if 8790 is taken
```

**Reverse proxy** (must forward `X-Forwarded-For`; Node's loopback exemption only applies when absent; forward `X-Forwarded-Proto` too):

```nginx
location / {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 16m;
}
```

Caddy: `drop.example.com { reverse_proxy 127.0.0.1:8790 }`.

**Inbox spool** (Node only): put `.jsonl` files in `data/inbox/<feed_id>/`, drain with `POST /api/drain` or `feeddrop ingest <feed> --drain` (renamed `.jsonl.done`); Workers use HTTP `/api/ingest`.

## 3. Showcase / Demo Mode

- Feeds marked `showcase=1` and their entries are the permanent showcase layer, preserved by cleanup. Other clients/tokens/feeds/entries are the visitor layer and are hard-deleted by cleanup.
- With `FD_DEMO_MODE=1`: `/` and `/demo` are public read-only showcase pages; showcase feeds expose `/feed/<id>/`, `/u/<id>.atom`, `/u/<id>.json` (`noindex`, strict CSP, `no-referrer`); admin console is `/admin` and `/settings`. `/u/all.atom` and non-showcase feeds keep auth.
- Only admins can set/unset `showcase` (client tokens get 403). Content is pushed by a dedicated collector client; no hardcoded seed content.

Create the showcase feed (admin):

```bash
BASE=https://feeddrop-demo.inkandcoin.com
curl -sS -c /tmp/fd-admin.cookie -X POST "$BASE/api/login" -H 'Content-Type: application/json' -d '{"user":"admin","password":"<password>"}'
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/clients" -H 'Content-Type: application/json' -d '{"name":"showcase-collector"}'   # save returned token
# Create feed owned by that client
curl -sS -X POST "$BASE/api/feeds" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"name":"Showcase Feed"}'
# Mark as showcase as admin
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/feeds" -H 'Content-Type: application/json' -d '{"id":"<FEED_ID>","showcase":true}'
rm -f /tmp/fd-admin.cookie
```

(Node CLI equivalent: `feeddrop client add showcase-collector`, `feeddrop feed add "Showcase Feed" --client showcase-collector --showcase`, `feeddrop feed showcase <key> on`.)

The collector client pushes via `POST /api/ingest/<FEED_ID>` (or `/api/ingest` + `channel` for a feed owned by that client).

**Cleanup / reset**:

```bash
feeddrop demo cleanup --yes     # Node CLI: hard-delete all non-showcase data
```

Workers can enable the implemented `scheduled` cleanup with a Cron trigger (requires `FD_DEMO_MODE`; mark showcase feeds first):

```jsonc
"triggers": { "crons": ["0 4 * * *"] }   // daily 04:00 UTC
```

Cleanup keeps: `users`, `meta`, showcase feeds + entries/cache, clients owning showcase feeds + their tokens, and tokens not linked to a client. Deletes other clients/tokens/feeds/entries/latest/feed_cache; deleted showcase feeds are not restored.

**Minimal prompt for a pushing agent (copyable)**

> You are responsible for pushing content to the FeedDrop demo showcase. Read env vars `FEEDDROP_BASE_URL`, `FEEDDROP_TOKEN`, `FEEDDROP_FEED_ID`; only call `POST /api/ingest/$FEEDDROP_FEED_ID` (`Authorization: Bearer $FEEDDROP_TOKEN`) and `GET` the same path to verify. Do not call admin APIs, change config, create/delete feeds, or print the token. Each JSON item may only use whitelisted fields `guid,url,title,body_html,body,text,published,author,lang,kind` (`url` and one body field are required; keep `guid` stable; `kind` is `article|excerpt|note|thread|video|podcast`; batch 1–20 items). Handle responses: `200` ok; `207` inspect `rejected` and fix failed rows; `400` check payload/feed; `401/403` stop and report; retry `5xx`/network errors at most twice with backoff. Then verify with `GET /api/ingest/$FEEDDROP_FEED_ID` and public `/u/<feed_id>.atom`, and report accepted/updated/duplicated/rejected plus preview links.

## 4. Configuration

| Variable | Runtime | Meaning |
| --- | --- | --- |
| `FD_BASE_URL` | both | Public base URL (subpaths allowed) for feed/API links; empty falls back to request origin for feed output |
| `FD_ICON` | both | Feed icon URL (http/https) |
| `FD_DEMO_MODE` | both | `1`/`true` enables public showcase root page and Worker cron cleanup |
| `FD_SESSION_SECRET` | both | Session signing key (use `openssl rand -hex 32`); otherwise stored in `meta.session_secret` |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | both | Create admin on first request when no user exists (Workers secrets; Node CLI recommended) |
| `FD_ROOT` / `FD_DB_PATH` | Node | App root / SQLite path (default `<root>/data/feeddrop.db`) |
| `FD_HOST` / `FD_PORT` / `FD_QUIET` | Node | Listen host, port, quiet logs |

Workers bindings: D1 `DB`, static assets `ASSETS` (see `wrangler.jsonc`).

**CLI (Node; inside Docker the command is `feeddrop`):**

```bash
node dist/src/cli.js [--root DIR] serve [--host H] [--port P]
node dist/src/cli.js [--root DIR] user status|set <name> [--password PW]
node dist/src/cli.js [--root DIR] token list|add [label]|delete <id>
node dist/src/cli.js [--root DIR] client list|add <name>|rename <key> <name>|delete <key>
node dist/src/cli.js [--root DIR] feed list|add <name> [--client <key>] [--showcase]|showcase <key> [on|off]|disable|enable|delete|status <key>
node dist/src/cli.js [--root DIR] ingest <feed_id|name> [--file FILE] [--drain] [--now ISO]
node dist/src/cli.js [--root DIR] demo cleanup --yes
node dist/src/cli.js [--root DIR] db backup <dest.sqlite>
node dist/src/cli.js bootstrap-sql --user <name> --password PW
```

## 5. Backup & Restore

```bash
# Node online consistent backup (VACUUM INTO)
node dist/src/cli.js --root /path db backup /path/backup.sqlite
# Docker
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite
docker compose cp feeddrop:/app/data/backup.sqlite ./backup.sqlite
# Cloudflare D1
npx wrangler d1 export feeddrop --remote --output backup.sql
```

Restore: stop the service, replace `data/feeddrop.db` with the backup, remove `-wal/-shm`; for D1 import into a new database or use `wrangler d1 time-travel` (`--help`).

## 6. Development & Tests

```bash
npm test             # 42 node:test cases (auth/ingest/pushfeed/http/cli/contract/demo)
npm run typecheck
npm run check:js       && ./tools/typecheck.sh
npm run smoke:node     # throwaway Node server + 46-check HTTP smoke
```

## 7. Notes & Troubleshooting

- **PBKDF2 uses 100,000 iterations** (Cloudflare Workers Web Crypto cap); old Python 210,000 hashes must be regenerated. Old JSONL/auth files are not imported.
- **Workers has no loopback exemption**; Node keeps it — reverse proxies must set `X-Forwarded-For`.
- **Tighter permissions**: client tokens cannot call `/api/clients`, `/api/settings`, `/api/auth/*`, `/api/drain`, or change `showcase`.
- **Caching/caps**: feed responses use `feed_cache` + ETag/304; single feed caps at 2000 entries, `/u/all.atom|json` at 300; changing `FD_BASE_URL` re-renders automatically.
- **No user / 403 no-user**: run `bootstrap-sql` or configure `FD_ADMIN_USER/PASSWORD` secrets.
- **Invalid D1 database_id**: confirm with `npx wrangler d1 list` and update `wrangler.jsonc`.
- **Relative links from `/api/feeds`**: set `FD_BASE_URL` and redeploy/restart.
