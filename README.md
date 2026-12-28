# FeedDrop

[English](README.en.md) · [部署文档](docs/DEPLOYMENT.md) · [Deployment Guide (EN)](docs/DEPLOYMENT.en.md)

把「别人推给我的东西」托管发布成标准 Atom / JSON Feed。TypeScript 重写版：**单一代码库同时支持 Cloudflare Workers（D1）与普通 VPS / Docker（Node ≥ 22 + SQLite）**，中/英双语界面，与 FeedGraph 共享 **Ink & Coin** 设计语言。

```
采集脚本 / 扩展 ──POST /api/ingest──> FeedDrop ──/u/<id>.atom | .json──> 阅读器 / FeedGraph
```

## 特性

- **一套代码，两种部署**：共享 Hono 路由与业务逻辑，存储层适配器分别对接 Cloudflare D1 与 Node 内置 `node:sqlite`（无需原生编译依赖）。
- **客户端与 Feed 两层模型**：注册客户端并领取专属令牌，客户端可按名幂等创建并管理自己的 feed，彼此隔离。
- **标准输出与网页预览**：每条 feed 提供 Atom 1.0（`/u/<id>.atom`）、JSON Feed 1.1（`/u/<id>.json`）、网页阅读预览（`/feed/<id>/`）与合订源 `/u/all.atom`（同时支持 `/u/all.json`）。
- **严格入站与幂等更新**：白名单字段校验，拒收未知/派生字段；按 `(source, guid)` 去重，正文更新时保留条目 id；`published` 保真（未来时间钳到 now），`fetched` 按 UTC 日分桶存入 `fetched_day`。
- **内外分权与安全模型**：PBKDF2-HMAC-SHA256 口令哈希、令牌只存 sha256、HMAC 签名会话 Cookie（HttpOnly / SameSite=Lax / 反代 https 时 Secure）；Node 端保留本机回环免鉴权机器接口，Workers 端无回环概念（全部需凭据，文档说明）；`/api/ingest` 支持 CORS。
- **SQLite 数据模型**：`entries` 追加历史表 + `latest_entries` 最新物化表 + 索引覆盖来源、按日窗口、同 id 取最新 `fetched`；删除 feed 不删历史。
- **Feed 性能优化**：写入时预渲染 / 懒缓存到 `feed_cache` 表，响应带 `ETag` 与 `304`，`Cache-Control: private, max-age=60`；单条 feed 最多 2000 条，`/u/all.atom` 上限 300 条，适配 Workers 免费套餐 CPU 预算。
- **公开示例展示（Demo）**：把 `FD_DEMO_MODE=1` 打开后，`/`（及 `/demo`）展示公开只读 showcase feeds，管理后台仍在 `/admin` / `/settings`；通过 CLI/API 给 feed 打上 `showcase` 标记即可公开 `/u/<id>.atom|json` 与 `/feed/<id>/`，清理命令只删非 showcase 的访客数据。
- **同步盘收件箱（Node 端）**：将 `.jsonl` 放入 `data/inbox/<source_id>/`，用 `feeddrop ingest <feed> --drain` 或设置页「立即收件」/`POST /api/drain` 收件，完成后改名为 `.jsonl.done`；Workers 端请直接使用 HTTP `/api/ingest`。

## 架构

```
src/
  app.ts         共享 Hono 应用：路由、鉴权门禁、API、页面、Feed 输出
  auth.ts        用户/令牌/会话/Throttle（Web Crypto PBKDF2 / SHA-256 / HMAC）
  contract.ts    Entry 契约、canonical URL、稳定 id、时间与文本工具
  ingest.ts      normalize / accept / status / 窗口查询
  pushfeed.ts    客户端、feed、Atom/JSON 渲染、feed_cache 缓存与失效
  emit.ts        HTML 预览、JSON Feed、文本转义
  templates.ts   /client/<id> 与未初始化页服务端模板
  worker.ts      Cloudflare Workers 入口（D1 + Static Assets）
  node.ts        Node HTTP 服务入口（@hono/node-server）
  cli.ts         Node CLI（user/token/client/feed/ingest/db/bootstrap-sql）
  adapter/       d1.ts / node.ts（node:sqlite）存储适配器
  spool.ts       Node 本地 inbox 收件箱
  site.ts        FD_BASE_URL / FD_ICON 站点配置
  node-config.ts Node 配置加载（环境变量 + 可选 config.toml）
web/             原样复用的双语静态前端（登录/首页/设置/CSS/JS/图标）
migrations/      SQLite / D1 迁移（0001_init.sql）
test/            node:test 测试（auth / ingest / pushfeed / HTTP / CLI / contract）
scripts/         HTTP 端到端冒烟脚本（Node 与 Workers 通用）
```

数据库表：`meta`、`users`、`tokens`、`clients`、`feeds`、`entries`（append-only 历史，多行同 id）、`latest_entries`（`PRIMARY KEY (source, id)` 最新物化）、`feed_cache`（Atom/JSON 预渲染缓存）。

## 快速开始（Node / Docker）

需要 **Node.js ≥ 22**（使用内置 `node:sqlite`）。

```bash
npm ci
npm run build

# 1. 初始化管理员（Node CLI）
node dist/src/cli.js user set admin --password 'change-me-long-password'

# 2. 启动服务（默认 127.0.0.1:8790）
node dist/src/cli.js serve --host 127.0.0.1 --port 8790
# 或 npm start
```

浏览器打开 `http://127.0.0.1:8790/`：

1. 登录后点击 **+ 注册客户端**，保存仅显示一次的令牌；
2. 采集端携带 `Authorization: Bearer <token>` 推送条目（必填 `url` 与 `body_html` / `body` / `text` 之一；传入 `channel` 时按名幂等建 feed）：

```bash
curl -X POST http://127.0.0.1:8790/api/ingest \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"我的订阅","url":"https://example.com/1","title":"示例文章","text":"正文内容"}'
```

3. 订阅 `/u/<feed_id>.atom` 或 `/u/<feed_id>.json`，或打开 `/feed/<feed_id>/` 直接阅读。

Docker：

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'change-me-long-password'
```

默认端口映射 `127.0.0.1:8790:8790`；临时端口可用 `FD_HOST_PORT=18790 docker compose up -d`。数据保存在命名卷 `feeddrop-data` 的 `/app/data`。详见 [部署文档](docs/DEPLOYMENT.md)。

## Cloudflare Workers 快速开始

```bash
npm ci
npx wrangler login
npx wrangler d1 create feeddrop                 # 把输出的 database_id 填入 wrangler.jsonc
npx wrangler d1 migrations apply feeddrop --remote

# 初始化管理员（二选一）
# A) 一次性 SQL（推荐，不保留密码 secret）
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password 'change-me-long-password' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql && rm init-admin.sql
# B) 首次请求时用 secret 引导创建
# printf 'admin' | npx wrangler secret put FD_ADMIN_USER
# printf 'change-me-long-password' | npx wrangler secret put FD_ADMIN_PASSWORD

# 把 wrangler.jsonc 里 FD_BASE_URL 改成你的 workers.dev 地址后部署
npx wrangler deploy
```

`wrangler.jsonc` 当前已指向本仓库的部署配置（D1 `feeddrop`、自定义域 `https://feeddrop-demo.inkandcoin.com` 与 `FD_BASE_URL`，同时保留 `workers.dev` 地址）；自行部署请替换 `database_id`、`database_name`、`routes` 与 `FD_BASE_URL`。本地开发与完整步骤见 [部署文档](docs/DEPLOYMENT.md)。

## 配置

| 变量 | 适用 | 说明 |
| --- | --- | --- |
| `FD_BASE_URL` | 两端 | 对外访问地址（可带子路径）；用于 Atom/JSON Feed 与 API 返回的绝对链接；缺失时按请求 origin 回退 |
| `FD_ICON` | 两端 | Feed 图标绝对 URL（http/https） |
| `FD_SESSION_SECRET` | 可选 | 会话 HMAC 签名密钥；未设时首次建用户写入 SQLite/D1 `meta` 表 |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | 两端 | 引导管理员：仅在尚无用户时于首次请求创建（Workers 用 secret，Node 可用 env；Node 仍推荐 CLI `user set`） |
| `FD_DEMO_MODE` | 两端 | 设为 `1`/`true` 时 `/` 变为公开只读 showcase 展示页，管理后台在 `/admin`；`/demo` 始终可访问。不设时保持原默认行为 |
| `FD_ROOT` | Node | 应用/数据根目录；默认自动探测项目根或编译产物上级目录 |
| `FD_DB_PATH` | Node | SQLite 文件路径；默认 `<root>/data/feeddrop.db` |
| `FD_HOST` / `FD_PORT` | Node | 监听地址与端口（CLI `--host` / `--port` 优先；默认 127.0.0.1:8790） |
| `FD_QUIET` | Node | 设置后关闭请求与启动日志 |

Node 端也兼容 `<root>/config.toml` 与 `~/.config/feeddrop/config.toml` 的 `[site] base_url / icon`（环境变量优先）。Workers 端绑定：D1 `DB`、静态资源 `ASSETS`（见 `wrangler.jsonc`）。

## 命令行（Node）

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

Docker 镜像内已提供 `feeddrop` 命令（等价于 `node dist/src/cli.js`）。

## 开发与测试

```bash
npm run build
npm run typecheck
npm test                 # node:test：auth / ingest / pushfeed / HTTP / CLI / contract
npm run check:js         # web/i18n.js 与 web/ui.js 语法检查
./tools/typecheck.sh     # web 前端 JSDoc 类型检查（jsconfig.json）
npm run smoke:node       # 临时 Node 服务 + 完整 HTTP 冒烟（44 项检查）
```

Workers 本地实测：

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars   # 编辑 FD_ADMIN_PASSWORD
npx wrangler dev --local --port 8787
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

## 与 Python 原版的兼容与有意差异

- **API 与 Feed 输出契约保留**：`POST /api/ingest`（含 `/api/ingest/<feed>`、Bearer/`?token=`、CORS、`channel` 幂等建 feed）、`/u/<id>.atom`、`/u/<id>.json`、`/u/all.atom`、`/feed/<id>/`、`/client/<id>`、登录/退出、`/settings` 与 `/api/feeds`、`/api/clients`、`/api/settings`、`/api/drain`（仅 Node）、`/api/auth/user|password|tokens`、`GET /api/ingest/<id>` 状态查询。静态资源与页面布局/双语词典沿用原版。
- **口令 PBKDF2 迭代次数为 100,000**（原 Python 为 210,000）：Cloudflare Workers Web Crypto 对 PBKDF2 上限为 100,000，为保证同一份代码两端可用统一采用 100,000 次 PBKDF2-HMAC-SHA256。如果从旧 Python `auth.json` 导入需重新哈希；本版不自动读取旧 JSON 文件。
- **Workers 无回环免鉴权**：`wrangler dev` 与线上 Workers 都按外部请求处理，`/u/*` 与 `/api/ingest` 也需会话或令牌；Node 端保留原版回环免鉴权，且反代必须传 `X-Forwarded-For`（否则来自反代回环的请求会被视为本机）与 `X-Forwarded-Proto`。
- **管理员接口收紧**：绑定客户端的令牌仍可读写自己的 feed，但不能访问 `/api/clients`、`/api/settings`、`/api/auth/*`、`/api/drain` 等后台接口。
- **分页/上限**：单条 feed 默认最多 2000 条（`FEED_LIMIT`）；`/u/all.atom` / `/u/all.json` 上限 300 条（`ALL_LIMIT`）。Feed 级 `<updated>` 取条目最大更新时间（无条目时取 feed last_push/created），不再每次请求都变化，便于 ETag/缓存。
- **本地收件箱仅 Node**：Workers 的 `/api/drain` 返回 501；设置页无 spool 时隐藏入口。
- **JSONL 日志 → SQLite**：`entries` 仍为 append-only 多行历史，`latest_entries` 提供最新视图；按日窗口查询保留 `fetched_day` 语义；`data/feeddrop.db` 单文件（含 WAL）替代按天 JSONL/client/feed/auth 文件。
- **内容安全**：网页预览维持严格 CSP（`script-src 'none'`）、`nosniff`；纯文本入站始终转义。

## 安全模型

- 会话 Cookie：`fd_session`，HMAC-SHA256 签名（取前 32 hex），30 天过期；`HttpOnly; SameSite=Lax`，反代/HTTPS 时 `Secure`。
- 令牌：32 字符 base64url（24 字节随机），数据库只存 SHA-256；`last_used` 按分钟节流更新。删除客户端同时吊销其令牌但保留其 feed（解除归属）。
- 登录失败节流：同一 IP 连续 5 次失败等待 30 秒（进程/isolate 内存级）。
- 入站限制：请求体 16 MB、单批 200 条、正文 400,000 字符；严格白名单字段，`derived` 明确拒收；未知字段整条拒收并计入 rejected；部分拒收返回 207。
- 内外分权：客户端令牌只能管理自己的 feed（按 id 或 channel）；feed 归属冲突明确报错。
- 删除 feed 不删历史；同名重建生成新 id，不复活旧条目；`/u/all.atom` 仍包含历史条目（与旧日志语义一致）。

更多局部署、备份、反向代理与排障见 [部署文档](docs/DEPLOYMENT.md)。

## License

MIT
