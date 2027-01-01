# FeedDrop Deployment Guide

[中文](DEPLOYMENT.md) · [README](../README.en.md)

> Current demo: Worker `feeddrop`, D1 `feeddrop` (`4631948b-705a-4496-84e0-d63505623853`), `https://feeddrop-demo.inkandcoin.com` (also `feeddrop.inkandcoin.workers.dev`), `FD_DEMO_MODE=1`, `FD_BASE_URL` set to the custom domain. Admin: `/admin`; settings: `/settings`. For your own deploy, replace the D1 ID, domain, and `routes`.

## Cloudflare Workers

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # put database_id into wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote

# Initialize admin (choose one)
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password 'strong-password-8plus' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql
# or: printf 'admin' | npx wrangler secret put FD_ADMIN_USER
#     printf 'strong-password-8plus' | npx wrangler secret put FD_ADMIN_PASSWORD

npx wrangler deploy
curl -sS https://feeddrop-demo.inkandcoin.com/healthz
node scripts/smoke.mjs --base https://feeddrop-demo.inkandcoin.com --user admin --password 'pw'
```

Key `wrangler.jsonc` fields: `routes[].custom_domain` (optional; workers.dev only otherwise), `workers_dev`, `vars.FD_BASE_URL`, `vars.FD_DEMO_MODE`. `wrangler deploy --dry-run` builds without deploying.

**Local dev / local D1:**

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # set FD_ADMIN_PASSWORD; FD_BASE_URL=http://127.0.0.1:8787
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

Delete `.wrangler` to reset local D1.

## Node / Docker

Requires Node ≥ 22 (suppress `node:sqlite` warning with `--disable-warning=ExperimentalWarning`).

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password 'strong-password-8plus'
FD_BASE_URL=https://drop.example.com node dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

- Optional config: `[site] base_url / icon` in `<root>/config.toml` or `~/.config/feeddrop/config.toml` (env wins).
- Docker: `docker compose up -d --build`, init via `docker compose exec feeddrop feeddrop user set admin --password '...'`; use `FD_HOST_PORT=18790` if 8790 is taken.
- Reverse proxy must forward `Host`, `X-Forwarded-For` (otherwise loopback is treated as local and auth is bypassed), and `X-Forwarded-Proto`, and allow 16 MB bodies. Caddy sets these automatically.
- Local inbox (Node only): put `.jsonl` in `data/inbox/<feed_id>/`; drain via Settings, `POST /api/drain`, or `feeddrop ingest <feed> --drain` (renamed `.jsonl.done`).
- CLI commands: `node dist/src/cli.js --help`.

**Configuration (both runtimes unless noted):**

| Variable | Meaning |
| --- | --- |
| `FD_BASE_URL` / `FD_ICON` | Public base URL / feed icon (http/https) |
| `FD_DEMO_MODE` | `1`/`true`: public showcase at `/` and `/demo`, admin at `/admin` |
| `FD_SESSION_SECRET` | Optional session signing key (generated into `meta` by default) |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | Bootstrap admin on first request when no user exists (Node: prefer CLI `user set`) |
| `FD_ROOT` / `FD_DB_PATH` | Node: app root / SQLite path (default `<root>/data/feeddrop.db`) |
| `FD_HOST` / `FD_PORT` / `FD_QUIET` | Node: listen host, port, quiet logs |

## Showcase / Demo Mode

- Feeds marked `showcase=1` and their entries are the permanent showcase layer; cleanup hard-deletes everything else (visitor clients/tokens/feeds/entries).
- With `FD_DEMO_MODE=1`: `/` and `/demo` list showcase feeds publicly; showcase feeds expose `/feed/<id>/` (supports `#<date>` anchors and `?date=YYYY-MM-DD`), per-entry pages `/feed/<id>/entry/<guid or entry id>/`, `/u/<id>.atom|json` (`noindex`, strict CSP, `no-referrer`); other feeds, `/u/all.atom`, and `/client/*` keep auth; admin stays at `/admin`, `/settings`.
- Only admins can set `showcase`; both push and read client tokens get 403.
- Push clients can create and manage their own feeds (never feeds of other clients or unowned feeds) and cannot read `/u/*`; read clients/tokens can read all feeds (`/u/*`, `/feed/*`, `GET /api/feeds`) but cannot push or modify feeds. Create clients with `kind: "push"|"read"`; mint tokens with `kind: "read"|"admin"` (default `read`).
- Copied subscription URLs include `?token=<read token>`; tokens keep their secret only to build such URLs (verification remains sha256). Tokens created before this change have no stored secret; create a new read client/token to get tokenized URLs.
- Setup: admin creates a dedicated client/token and a feed owned by it, then marks showcase (`POST /api/feeds {"id":"...","showcase":true}`; Node CLI: `feed showcase <key> on` or `feed add <name> --client <key> --showcase`). The client pushes via `POST /api/ingest/<feed_id>`.
- Cleanup: Node `feeddrop demo cleanup --yes`; Workers add `"triggers": {"crons": ["0 4 * * *"]}` to `wrangler.jsonc` to enable the `scheduled` cleanup (requires `FD_DEMO_MODE=1`, mark showcase first). Keeps users/meta, showcase feeds + entries/cache, their owning client/token, and unlinked tokens; deleted showcase feeds are not restored.

**Prompt for an external pushing agent (copyable)**

```text
You push content to the FeedDrop demo showcase. Use only this HTTP API (read config from env vars; never output FEEDDROP_TOKEN):

POST $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID
Authorization: Bearer $FEEDDROP_TOKEN
Content-Type: application/json

Body is one entry object or an array of entries (1–20 per batch). Allowed fields per entry:
- url: required, public http(s) link
- title: title
- body_html / body / text: at least one required (HTML via body_html/body, plain text via text)
- guid: stable unique id (reuse the same guid when updating an item; new guid for a new article)
- published: original publish time as ISO 8601 or Unix seconds (optional)
- author, lang, kind: optional; kind is article|excerpt|note|thread|video|podcast

Response JSON: 200 ok; 207 partial rejection (inspect rejected[].index/error, fix and retry once); on 400/401/403/413 do not blindly retry—stop and report error; retry 5xx/network errors at most twice with backoff. Same guid with unchanged title and body is deduplicated; changed title or body updates the same entry.
Verify with GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID (same Authorization) for count/latest. Report accepted/updated/duplicated/rejected counts, failure reasons, and preview/Atom links: $FEEDDROP_BASE_URL/feed/$FEEDDROP_FEED_ID/ and $FEEDDROP_BASE_URL/u/$FEEDDROP_FEED_ID.atom.
```

## Backup & Restore

```bash
node dist/src/cli.js --root /path db backup /path/backup.sqlite          # Node: VACUUM INTO
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite   # Docker (copy out with docker compose cp)
npx wrangler d1 export feeddrop --remote --output backup.sql              # Cloudflare D1
```

Restore: stop the service, replace `data/feeddrop.db`, remove `-wal/-shm`; for D1 import into a new database or use `wrangler d1 time-travel`.

## Tests

```bash
npm test             # node:test
npm run typecheck
npm run check:js && ./tools/typecheck.sh
npm run smoke:node   # throwaway Node server + HTTP smoke
```

## Troubleshooting

- 403 `no-user`: run `bootstrap-sql` or set `FD_ADMIN_USER/PASSWORD`.
- Unauthenticated reads behind a proxy: ensure `X-Forwarded-For` is forwarded.
- Invalid D1 `database_id`: check `npx wrangler d1 list` and update `wrangler.jsonc`.
- PBKDF2 iteration error: fixed at 100,000 (Workers cap); regenerate old Python hashes via `bootstrap-sql`/`user set`.
