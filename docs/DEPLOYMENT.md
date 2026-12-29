# FeedDrop 部署文档

[English](DEPLOYMENT.en.md) · [README](../README.md)

单一 TypeScript 代码库，支持 **Cloudflare Workers（D1）** 与 **Node ≥ 22 / Docker（node:sqlite）**。

> 当前 demo 配置：Worker `feeddrop`、D1 `feeddrop`（`4631948b-705a-4496-84e0-d63505623853`）、自定义域 `https://feeddrop-demo.inkandcoin.com`（同时保留 `https://feeddrop.inkandcoin.workers.dev`）、`FD_DEMO_MODE=1`、`FD_BASE_URL=https://feeddrop-demo.inkandcoin.com`。管理后台：`/admin`（`/settings` 同）。自行部署请替换 D1 ID、域名与 `routes`。

## 1. Cloudflare Workers 部署

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # 把 database_id 填入 wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote
```

初始化管理员（任选其一）：

```bash
# A) 一次性 SQL（推荐，不把密码留在 Secret）
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password '强口令至少8位' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql

# B) 首次请求时用 Secret 引导创建（创建后可删除 Secret）
printf 'admin' | npx wrangler secret put FD_ADMIN_USER
printf '强口令至少8位' | npx wrangler secret put FD_ADMIN_PASSWORD
```

在 `wrangler.jsonc` 设置 `vars.FD_BASE_URL`（如 `https://feeddrop.example.com`）、可选 `FD_ICON`、`FD_DEMO_MODE`；按需保留/添加自定义域：

```jsonc
"routes": [{ "pattern": "feeddrop-demo.inkandcoin.com", "custom_domain": true }],
"vars": { "FD_BASE_URL": "https://feeddrop-demo.inkandcoin.com", "FD_ICON": "", "FD_DEMO_MODE": "1" }
```

部署与验收：

```bash
npx wrangler deploy
curl -sS https://feeddrop-demo.inkandcoin.com/healthz   # {"ok":true}
node scripts/smoke.mjs --base https://feeddrop-demo.inkandcoin.com --user admin --password '口令'
```

默认只使用 `workers.dev`；绑定自定义域需域名 Zone 在同一账号。`wrangler deploy --dry-run` 可做无凭据构建检查。

**本地 wrangler dev**：

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # 编辑管理员密码；本地可设 FD_BASE_URL=http://127.0.0.1:8787
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

本地 D1 在 `.wrangler/state`；删除 `.wrangler` 可重置。

## 2. Node / Docker / 反向代理

**裸 Node**（Node ≥ 22，`node:sqlite` 的 ExperimentalWarning 可用 `--disable-warning=ExperimentalWarning` 抑制）：

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password '强口令至少8位'
FD_BASE_URL=https://drop.example.com node dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

可选 `config.toml`（`<root>/config.toml` 或 `~/.config/feeddrop/config.toml`）：

```toml
[site]
base_url = "https://drop.example.com"
icon = "https://drop.example.com/icon.png"
```

**Docker Compose**（数据在命名卷 `feeddrop-data` 的 `/app/data`）：

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password '强口令至少8位'
FD_HOST_PORT=18790 docker compose up -d --build   # 8790 被占用时换宿主机端口
```

**反向代理**（必须转发 `X-Forwarded-For`；Node 回环免鉴权仅在无此头时生效，同时转发 `X-Forwarded-Proto`）：

```nginx
location / {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 16m;
}
```

Caddy：`drop.example.com { reverse_proxy 127.0.0.1:8790 }`。

**本地收件箱**（仅 Node）：把 `.jsonl` 放到 `data/inbox/<feed_id>/`，用 `POST /api/drain` 或 `feeddrop ingest <feed> --drain` 收件（完成改名为 `.jsonl.done`）；Workers 用 HTTP `/api/ingest`。

## 3. Showcase / Demo 模式

- 标记 `showcase=1` 的 feed 及其条目为常驻展示层，清理时保留；其他客户端/token/feed/条目为访客层，清理时硬删除。
- `FD_DEMO_MODE=1` 时：`/` 与 `/demo` 为公开只读展示页；showcase feed 公开 `/feed/<id>/`、`/u/<id>.atom`、`/u/<id>.json`（`noindex`、严格 CSP、`no-referrer`）；管理后台在 `/admin`、`/settings`。`/u/all.atom` 与非 showcase feed 维持鉴权。
- 只有管理员可设置/取消 `showcase`（客户端 token 403）。展示内容由专用采集客户端推送，不内置种子。

准备展示 feed（管理员执行）：

```bash
BASE=https://feeddrop-demo.inkandcoin.com
curl -sS -c /tmp/fd-admin.cookie -X POST "$BASE/api/login" -H 'Content-Type: application/json' -d '{"user":"admin","password":"<口令>"}'
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/clients" -H 'Content-Type: application/json' -d '{"name":"showcase-collector"}'   # 保存返回的 token
# 用上一步 token 创建 feed（归该客户端所有）
curl -sS -X POST "$BASE/api/feeds" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"name":"Showcase Feed"}'
# 管理员标记 showcase
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/feeds" -H 'Content-Type: application/json' -d '{"id":"<FEED_ID>","showcase":true}'
rm -f /tmp/fd-admin.cookie
```

（Node 端也可用 `feeddrop client add showcase-collector`、`feeddrop feed add "Showcase Feed" --client showcase-collector --showcase`、`feeddrop feed showcase <key> on`。）

推送客户端使用该 token 正常调用 `POST /api/ingest/<FEED_ID>`（或 `/api/ingest` + `channel`，feed 须归该客户端所有）。

**清理 / 重置**：

```bash
feeddrop demo cleanup --yes     # Node CLI：硬删所有非 showcase 数据
```

Workers 可加 Cron 触发已实现的 `scheduled` 清理（需开启 `FD_DEMO_MODE`，且先标记好 showcase）：

```jsonc
"triggers": { "crons": ["0 4 * * *"] }   // 每天 UTC 04:00
```

清理保留：`users`、`meta`、showcase feed 及条目/缓存、拥有 showcase feed 的客户端/token、未绑定客户端的 token；删除其余 clients/tokens/feeds/entries/latest/feed_cache；不会恢复已删除的 showcase feed。

**给推送 Agent 的最小指令（可复制）**

> 你负责向 FeedDrop demo showcase 推送内容。读取环境变量 `FEEDDROP_BASE_URL`、`FEEDDROP_TOKEN`、`FEEDDROP_FEED_ID`；只调用 `POST /api/ingest/$FEEDDROP_FEED_ID`（`Authorization: Bearer $FEEDDROP_TOKEN`）和 `GET` 同路径做校验；不要调用管理员接口、不改配置、不创建/删除 feed、不打印 token。每条 JSON 只含白名单字段 `guid,url,title,body_html,body,text,published,author,lang,kind`（`url` 和正文至少一个必填；`guid` 保持稳定；`kind` 为 `article|excerpt|note|thread|video|podcast`；批量 1–20 条）。按响应处理：`200` 成功；`207` 查看 `rejected` 修正失败条目；`400` 检查载荷/feed；`401/403` 停止并报告；`5xx`/网络错误退避重试最多 2 次。完成后用 `GET /api/ingest/$FEEDDROP_FEED_ID` 和公开 `/u/<feed_id>.atom` 校验，汇报 accepted/updated/duplicated/rejected 与预览链接。

## 4. 配置

| 变量 | 适用 | 说明 |
| --- | --- | --- |
| `FD_BASE_URL` | 两端 | 对外地址（可带子路径）；用于 Feed/API 链接；空则 Feed 输出按请求 origin 回退 |
| `FD_ICON` | 两端 | Feed 图标 URL（http/https） |
| `FD_DEMO_MODE` | 两端 | `1`/`true` 开启公开 showcase 根页面与 Worker cron 清理 |
| `FD_SESSION_SECRET` | 两端 | 会话签名密钥（推荐 `openssl rand -hex 32`）；不设则写入 `meta.session_secret` |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | 两端 | 无用户时首个请求创建管理员（Workers 用 secret；Node 用 CLI 更稳） |
| `FD_ROOT` / `FD_DB_PATH` | Node | 根目录 / SQLite 路径（默认 `<root>/data/feeddrop.db`） |
| `FD_HOST` / `FD_PORT` / `FD_QUIET` | Node | 监听地址、端口、静默日志 |

Workers 绑定：D1 `DB`、静态资源 `ASSETS`（见 `wrangler.jsonc`）。

**CLI（Node；Docker 内命令为 `feeddrop`）**：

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

## 5. 备份恢复

```bash
# Node 在线一致性备份（VACUUM INTO）
node dist/src/cli.js --root /path db backup /path/backup.sqlite
# Docker
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite
docker compose cp feeddrop:/app/data/backup.sqlite ./backup.sqlite
# Cloudflare D1
npx wrangler d1 export feeddrop --remote --output backup.sql
```

恢复：停服后用备份替换 `data/feeddrop.db` 并删除 `-wal/-shm`；D1 可导入新库或使用 `wrangler d1 time-travel`（详见 `--help`）。

## 6. 开发与测试

```bash
npm test             # 42 个 node:test 用例（auth/ingest/pushfeed/http/cli/contract/demo）
npm run typecheck
npm run check:js       && ./tools/typecheck.sh
npm run smoke:node     # 临时 Node 服务 + 46 项 HTTP 冒烟
```

## 7. 注意事项与排障

- **PBKDF2 迭代 100,000**：Cloudflare Workers Web Crypto 上限；旧 Python 210,000 哈希需重新生成。旧 JSONL/auth 文件不自动导入。
- **Workers 无回环免鉴权**；Node 保留回环免鉴权，反代务必设置 `X-Forwarded-For`。
- **权限收紧**：客户端 token 不能调用 `/api/clients`、`/api/settings`、`/api/auth/*`、`/api/drain`，也不能修改 `showcase`。
- **缓存/上限**：Feed 响应有 `feed_cache` + ETag/304；单 feed 上限 2000 条，`/u/all.atom|json` 上限 300 条；修改 `FD_BASE_URL` 会自动重新渲染。
- **无用户/403 no-user**：先执行 `bootstrap-sql` 或配置 `FD_ADMIN_USER/PASSWORD` Secret。
- **D1 报无效 database_id**：`npx wrangler d1 list` 确认并更新 `wrangler.jsonc`。
- **`/api/feeds` 返回相对链接**：设置 `FD_BASE_URL` 后重新部署/重启。
