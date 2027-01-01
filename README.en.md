# FeedDrop

[中文](README.md) · [Deployment (ZH)](docs/DEPLOYMENT.md) · [Deployment Guide](docs/DEPLOYMENT.en.md)

Turn pushed content into standard Atom & JSON Feeds. One TypeScript codebase for **Cloudflare Workers (D1)** and **Node ≥ 22 / Docker (SQLite)**, with a bilingual zh-CN / en UI.

```
Collector / Agent ──POST /api/ingest──> FeedDrop ──/u/<id>.atom | .json──> Readers
```

## Quick Start

**Node / Docker:**

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password 'change-me-long-password'
node dist/src/cli.js serve --host 127.0.0.1 --port 8790

# or Docker (data in feeddrop-data volume; default 127.0.0.1:8790)
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'change-me-long-password'
```

**Cloudflare Workers:** see the [Deployment Guide](docs/DEPLOYMENT.en.md) (D1 setup, migrations, admin init, deploy, local `wrangler dev`).

Sign in at the service URL and register a client to get a token. Clients come in two kinds: **push clients** (push to and manage their own feeds; cannot read feeds) and **read clients** (can read every feed; cannot push or modify feeds). Access tokens in Settings are also split into read tokens and admin tokens. Copied subscription URLs include `?token=<read token>` so external readers work directly. Then push:

```bash
curl -X POST http://127.0.0.1:8790/api/ingest \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"My Feed","url":"https://example.com/1","title":"Hello","text":"Body text"}'
```

Subscribe to `/u/<feed_id>.atom` or `/u/<feed_id>.json`, or preview at `/feed/<feed_id>/`. Config, Docker/reverse proxy, Showcase/Demo mode, backups, and the agent prompt live in the [Deployment Guide](docs/DEPLOYMENT.en.md).

## Development & Tests

```bash
npm test             # node:test
npm run typecheck
npm run check:js && ./tools/typecheck.sh
npm run smoke:node   # throwaway Node server + HTTP smoke
```

## Notes

- Passwords use PBKDF2-HMAC-SHA256 (100,000 iterations, Workers Web Crypto cap); old Python data is not auto-imported.
- Workers has no loopback exemption; Node keeps it, and reverse proxies must forward `X-Forwarded-For`.
- Local inbox `data/inbox` and `/api/drain` are Node-only.
- Push-client tokens cannot read feeds or call admin APIs; read clients/tokens are read-only and cannot push or modify feeds.
- A push client can only modify feeds it created, never feeds owned by other clients or unowned feeds.

## License

MIT
