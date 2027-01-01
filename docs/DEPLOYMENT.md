# FeedDrop 部署文档

[English](DEPLOYMENT.en.md) · [README](../README.md)

> 当前 demo：Worker `feeddrop`、D1 `feeddrop`（`4631948b-705a-4496-84e0-d63505623853`）、`https://feeddrop-demo.inkandcoin.com`（保留 `feeddrop.inkandcoin.workers.dev`）、`FD_DEMO_MODE=1`、`FD_BASE_URL` 为自定义域。管理后台 `/admin`，设置 `/settings`。自行部署请替换 D1 ID、域名与 `routes`。

## Cloudflare Workers

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # 将 database_id 填入 wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote

# 初始化管理员（二选一）
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password '强口令至少8位' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql
# 或：printf 'admin' | npx wrangler secret put FD_ADMIN_USER
#     printf '强口令至少8位' | npx wrangler secret put FD_ADMIN_PASSWORD

npx wrangler deploy
curl -sS https://feeddrop-demo.inkandcoin.com/healthz
node scripts/smoke.mjs --base https://feeddrop-demo.inkandcoin.com --user admin --password '口令'
```

`wrangler.jsonc` 关键项：`routes[].custom_domain`（可省略，仅用 workers.dev）、`workers_dev`、`vars.FD_BASE_URL`、`vars.FD_DEMO_MODE`。`wrangler deploy --dry-run` 可只构建不部署。

**本地开发 / 本地 D1：**

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # 编辑 FD_ADMIN_PASSWORD；FD_BASE_URL 用 http://127.0.0.1:8787
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

删 `.wrangler` 可重置本地 D1。

## Node / Docker

需要 Node ≥ 22（`node:sqlite` 提示可用 `--disable-warning=ExperimentalWarning` 关闭）。

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password '强口令至少8位'
FD_BASE_URL=https://drop.example.com node dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

- 配置文件可选用 `<root>/config.toml` 或 `~/.config/feeddrop/config.toml` 的 `[site] base_url / icon`；环境变量优先。
- Docker：`docker compose up -d --build`，初始化 `docker compose exec feeddrop feeddrop user set admin --password '...'`；端口冲突用 `FD_HOST_PORT=18790`。
- 反向代理必须传 `Host`、`X-Forwarded-For`（否则回环请求会被视为本机免鉴权）、`X-Forwarded-Proto`，并允许 16 MB 请求体。Caddy 会自动设置这些头。
- 本地收件箱（仅 Node）：`.jsonl` 放 `data/inbox/<feed_id>/`，用设置页、`POST /api/drain` 或 `feeddrop ingest <feed> --drain` 收件，完成后改名 `.jsonl.done`。
- Node CLI 命令见 `node dist/src/cli.js --help`。

**配置（两端通用除非注明）：**

| 变量 | 说明 |
| --- | --- |
| `FD_BASE_URL` / `FD_ICON` | 对外地址 / Feed 图标（http/https） |
| `FD_DEMO_MODE` | `1`/`true`：`/` 与 `/demo` 为公开 showcase，管理后台在 `/admin` |
| `FD_SESSION_SECRET` | 可选会话签名密钥（默认生成并存 `meta`） |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | 无用户时首次请求创建管理员（Node 推荐 CLI `user set`） |
| `FD_ROOT` / `FD_DB_PATH` | Node：根目录 / SQLite 路径（默认 `<root>/data/feeddrop.db`） |
| `FD_HOST` / `FD_PORT` / `FD_QUIET` | Node：监听地址、端口、静默日志 |

## Showcase / Demo 模式

- `showcase=1` 的 feed 及其条目为常驻展示层，清理时保留；其他 clients/tokens/feeds/entries 会被清理硬删。
- 开启 `FD_DEMO_MODE=1` 后：`/`、`/demo` 公开列出 showcase feeds；showcase feed 公开 `/feed/<id>/`（支持 `#<date>` 锚点与 `?date=YYYY-MM-DD`）、单条永久页 `/feed/<id>/entry/<guid 或条目 id>/`、`/u/<id>.atom|json`（`noindex`、严格 CSP、`no-referrer`）；其他 feed、`/u/all.atom`、`/client/*` 保持鉴权；管理后台在 `/admin`、`/settings`。
- 只有管理员能设置 `showcase`；推送/阅读客户端 token 都会被拒绝（403）。
- 推送客户端可创建并管理自己的 feed（不能改其他客户端或无归属的 feed），令牌不能读取 `/u/*` 订阅；阅读客户端/阅读令牌可读全部 feed（`/u/*`、`/feed/*`、`GET /api/feeds`），不能推送或修改 feed。`/api/clients` 创建时用 `kind: "push"|"read"` 指定类型；`/api/auth/tokens` 用 `kind: "read"|"admin"`（默认 `read`）。
- 复制订阅地址会自动携带 `?token=<阅读令牌>`；令牌明文仅用于拼出该地址（仍按 sha256 校验）。旧版本已存在的令牌没有保存明文，需要重新创建阅读客户端/阅读令牌才能生成带 token 的地址。
- 准备：管理员创建专用 client/token 和归其所有的 feed，再标记 showcase（`POST /api/feeds {"id":"...","showcase":true}`；Node CLI：`feed showcase <key> on` 或 `feed add <name> --client <key> --showcase`）。客户端用该 token 正常 `POST /api/ingest/<feed_id>`。
- 清理：Node 执行 `feeddrop demo cleanup --yes`；Workers 可在 `wrangler.jsonc` 添加 `"triggers": {"crons": ["0 4 * * *"]}` 启用 `scheduled` 清理（需 `FD_DEMO_MODE=1`，先标记 showcase）。保留 users/meta、showcase feeds 及条目/缓存、其所属客户端/token、未绑定客户端的 token；不恢复已删除的 showcase feed。

**给外部推送 Agent 的指令（可复制）**

```text
你负责向 FeedDrop demo showcase 推送内容。只使用以下 HTTP 接口（配置从环境变量读取，不要输出 FEEDDROP_TOKEN）：

POST $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID
Authorization: Bearer $FEEDDROP_TOKEN
Content-Type: application/json

请求体为单个条目 JSON 或条目数组（每批 1–20 条）。每条只允许这些字段：
- url：必填，公开 http(s) 链接
- title：标题
- body_html / body / text：三选一必填（HTML 用 body_html/body，纯文本用 text）
- guid：稳定唯一标识（同一内容更新复用同一 guid；不同文章用不同 guid）
- published：原始发布时间 ISO 8601 或 Unix 秒（可选）
- author、lang、kind：可选；kind 为 article|excerpt|note|thread|video|podcast

响应为 JSON：200 表示成功；207 表示部分条目被拒（查看 rejected[].index/error，修正后可重试一次）；400/401/403/413 不要盲目重试，停止并报告 error；5xx/网络错误退避重试最多 2 次。相同 guid 且标题和正文不变不会重复入库，标题或正文变化会更新原条目。
推送前后可用 GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID（同样 Authorization）校验 count 和 latest。完成后汇报 accepted/updated/duplicated/rejected 数量、失败原因及预览/Atom 链接：$FEEDDROP_BASE_URL/feed/$FEEDDROP_FEED_ID/ 、$FEEDDROP_BASE_URL/u/$FEEDDROP_FEED_ID.atom。
```

## 备份与恢复

```bash
node dist/src/cli.js --root /path db backup /path/backup.sqlite          # Node：VACUUM INTO
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite   # Docker（再 docker compose cp 取出）
npx wrangler d1 export feeddrop --remote --output backup.sql              # Cloudflare D1
```

恢复：停服后用备份替换 `data/feeddrop.db` 并删除 `-wal/-shm`；D1 导入新库或使用 `wrangler d1 time-travel`。

## 测试

```bash
npm test             # node:test
npm run typecheck
npm run check:js && ./tools/typecheck.sh
npm run smoke:node   # 临时 Node 服务 + HTTP 冒烟
```

## 排障

- 403 `no-user`：先 `bootstrap-sql` 或配置 `FD_ADMIN_USER/PASSWORD`。
- 反代后未鉴权可读：检查是否转发 `X-Forwarded-For`。
- D1 报 database_id 无效：`npx wrangler d1 list` 后更新 `wrangler.jsonc`。
- PBKDF2 报迭代数过高：固定 100,000（Workers 上限）；旧 Python 哈希需用 `bootstrap-sql`/`user set` 重生成。
