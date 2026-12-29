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
- With `FD_DEMO_MODE=1`: `/` and `/demo` list showcase feeds publicly; showcase feeds expose `/feed/<id>/`, `/u/<id>.atom|json` (`noindex`, strict CSP, `no-referrer`); other feeds, `/u/all.atom`, and `/client/*` keep auth; admin stays at `/admin`, `/settings`.
- Only admins can set `showcase`; client tokens get 403.
- Setup: admin creates a dedicated client/token and a feed owned by it, then marks showcase (`POST /api/feeds {"id":"...","showcase":true}`; Node CLI: `feed showcase <key> on` or `feed add <name> --client <key> --showcase`). The client pushes via `POST /api/ingest/<feed_id>`.
- Cleanup: Node `feeddrop demo cleanup --yes`; Workers add `"triggers": {"crons": ["0 4 * * *"]}` to `wrangler.jsonc` to enable the `scheduled` cleanup (requires `FD_DEMO_MODE=1`, mark showcase first). Keeps users/meta, showcase feeds + entries/cache, their owning client/token, and unlinked tokens; deleted showcase feeds are not restored.

**Prompt for an external pushing agent (copyable, self-contained, no source code needed)**

```text
You are a content-pushing agent responsible for pushing user-provided articles/content to the FeedDrop demo showcase. You do not need to know the project source code; use only the HTTP API below.

Configuration (read from environment variables; never print, log, or commit the token):
- FEEDDROP_BASE_URL=https://feeddrop-demo.inkandcoin.com
- FEEDDROP_TOKEN=<Bearer token>
- FEEDDROP_FEED_ID=<target feed id>

Push request:
POST $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID
Authorization: Bearer $FEEDDROP_TOKEN
Content-Type: application/json
Body: one entry JSON object, or an array of entries (1–20 per batch).

Allowed fields per entry only (any other field rejects that entry; do not send channel, derived, etc.):
- url: required, public http:// or https:// original article URL; the server canonicalizes it and strips tracking params such as utm_*
- title: title string
- body_html / body / text: one of these is required; body_html and body are stored as raw HTML, text is escaped into paragraphs; do not include <script>, <iframe>, <form>, or on* event attributes; use absolute https URLs for images
- guid: stable unique id for this item within the feed; reuse the same guid (or same url) when fixing a title/body, use a new guid for a different article
- published: original publish time, ISO 8601 (e.g. 2026-12-29T08:00:00Z) or Unix seconds; do not use future times
- author: author name (optional)
- lang: language code such as zh, en
- kind: one of article (default), excerpt, note, thread, video, podcast

Limits: body ≤ 400000 chars per entry; ≤ 200 entries per request; request body ≤ 16 MB.
Idempotency: same guid with unchanged title and body → duplicated (no new row); same guid with changed title or body → updated (entry id stays the same); new guid → accepted.

Response handling (HTTP status + JSON):
- 200: {accepted, updated, duplicated, rejected: []} — all succeeded.
- 207: some entries rejected; inspect rejected[].index and rejected[].error, fix those entries and retry once; skip unfixable ones and report them.
- 400: request or feed configuration problem (see error), do not blindly retry.
- 401: invalid/revoked token; stop and report, do not try other auth or login.
- 403: feed disabled or no permission; stop and report.
- 413: request too large; reduce batch size or body length and retry.
- 5xx or network error: back off 2s/5s, retry at most twice; if still failing, report.

Workflow:
1. Read config and check the feed: GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID (same Bearer header), expecting count and latest; handle failures as above.
2. Map content into the fields above, preserving original title/body/publish time and never fabricating content; do not push private data, credentials, intranet links, or sensitive information.
3. POST in batches and validate responses; retry only failed entries or follow the error rules.
4. Verify with GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID (count/latest); optionally GET $FEEDDROP_BASE_URL/u/$FEEDDROP_FEED_ID.atom to confirm the public Atom contains new titles (if the public endpoint returns 401/403, the feed is not marked public showcase yet — report to the admin and do not try to change it).
5. Use only the ingest endpoints above and public GET feed: do not call /api/clients, /api/auth*, /api/settings, /api/feeds, /api/drain; do not create/delete/modify feeds; do not change config; do not output the token. Report accepted/updated/duplicated/rejected counts, rejection reasons, and preview/Atom links.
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
