# FeedDrop 部署文档

[English](DEPLOYMENT.en.md) · [README](../README.md)

FeedDrop 是一个单一 TypeScript 代码库，可部署到：

1. **Cloudflare Workers + D1 + Static Assets**（免费套餐友好设计，默认使用 `*.workers.dev`）；
2. **普通 VPS / Docker / 裸 Node ≥ 22 + SQLite**（`node:sqlite`，无原生编译依赖）。

两端共享同一套路由、鉴权、入站校验、Feed 渲染逻辑与 `web/` 静态前端。

> 当前仓库的 `wrangler.jsonc` 已配置为一次实际部署：Worker `feeddrop`、D1 `feeddrop`（`database_id: 4631948b-705a-4496-84e0-d63505623853`）、自定义域 `feeddrop-demo.inkandcoin.com`（`routes[].custom_domain`，同时显式 `workers_dev: true` 保留 `feeddrop.inkandcoin.workers.dev`）以及变量 `FD_BASE_URL=https://feeddrop-demo.inkandcoin.com`。若用于你自己的账号，请按下面步骤替换 D1 配置、域名与 `FD_BASE_URL`。

---

## 目录

- [Cloudflare Workers 从零部署](#cloudflare-workers-从零部署)
- [Cloudflare 本地开发（wrangler dev + 本地 D1）](#cloudflare-本地开发wrangler-dev--本地-d1)
- [VPS / Docker / 裸 Node 部署](#vps--docker--裸-node-部署)
- [反向代理与 HTTPS](#反向代理与-https)
- [配置项](#配置项)
- [管理员初始化与日常命令行](#管理员初始化与日常命令行)
- [数据备份、导出与恢复](#数据备份导出与恢复)
- [同步盘收件箱（data/inbox，仅 Node）](#同步盘收件箱datainbox仅-node)
- [安全模型与 Workerd / Node 差异](#安全模型与-workerd--node-差异)
- [开发与测试命令](#开发与测试命令)
- [常见问题排查](#常见问题排查)

---

## Cloudflare Workers 从零部署

前提：Node.js ≥ 22（本地构建与 `bootstrap-sql` 使用）、npm、一个启用了 Workers 与 D1 的 Cloudflare 账号。

### 1. 安装依赖并登录 Wrangler

```bash
npm ci
npx wrangler login
# 或使用 API Token（需要 Workers Scripts:Edit、D1:Edit、Account:Read 等权限）：
# export CLOUDFLARE_API_TOKEN=...
```

确认账号：

```bash
npx wrangler whoami
```

### 2. 创建 D1 数据库

```bash
npx wrangler d1 create feeddrop
```

输出里会有类似：

```jsonc
{
  "binding": "feeddrop",
  "database_name": "feeddrop",
  "database_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
}
```

把 `database_id` 填到 `wrangler.jsonc` 的 `d1_databases[0].database_id`（保留 `binding: "DB"` 与 `migrations_dir: "migrations"`）。如果账号里已有同名数据库，可以换一个名字（如 `feeddrop-ts`），同时更新 `database_name` 与部署命令里的数据库名。

### 3. 执行迁移

```bash
npx wrangler d1 migrations apply feeddrop --remote
```

`migrations/0001_init.sql` 会创建 `meta`、`users`、`tokens`、`clients`、`feeds`、`entries`、`latest_entries`、`feed_cache` 及相关索引。Wrangler 会在非交互环境下自动确认；本地或 CI 也可加 `CI=1`。

### 4. 初始化管理员（二选一）

FeedDrop 没有默认密码。Workers 端没有「本机回环」可用来在网页上创建首个用户，因此需要先写入管理员：

**方式 A：本地生成 SQL 并一次性执行（推荐，不把密码留在 Worker secret 中）**

```bash
npm run build
node dist/src/cli.js bootstrap-sql --user admin --password '你的强口令至少8位' > init-admin.sql
npx wrangler d1 execute feeddrop --remote --file init-admin.sql
rm -f init-admin.sql
```

`bootstrap-sql` 使用 Node Web Crypto 计算 PBKDF2-HMAC-SHA256（100,000 次迭代）哈希与随机盐，生成一条写入 `meta.session_secret` 和 `users` 的 SQL；重复执行会重置该用户口令与会话密钥。

**方式 B：通过 Worker Secret 在首次请求时引导创建**

```bash
printf 'admin' | npx wrangler secret put FD_ADMIN_USER
printf '你的强口令至少8位' | npx wrangler secret put FD_ADMIN_PASSWORD
```

部署后任意首个请求会检查：若数据库中还没有用户且这两个变量存在，则创建管理员并写入会话密钥；一旦用户已存在，后续不再使用这两个变量。创建完成后可删除 secret（用户仍在 D1 中）：

```bash
npx wrangler secret delete FD_ADMIN_USER
npx wrangler secret delete FD_ADMIN_PASSWORD
```

也可以直接在设置页登录后修改口令或用户名。

### 5. 配置对外地址并部署

`wrangler.jsonc` 的 `vars`：

```jsonc
"vars": {
  "FD_BASE_URL": "https://feeddrop-demo.inkandcoin.com",
  "FD_ICON": ""
}
```

- 第一次部署前若还不知道 `workers.dev` 地址（通常是 `https://<worker-name>.<你的子域>.workers.dev`），可先把 `FD_BASE_URL` 留空；Worker 会按请求 origin 生成 Feed 链接，部署后再填上真实地址重新部署即可。
- 如果你的 Worker 名称/子域不同，请改成你自己的 `https://...workers.dev` 地址。
- 全新部署可先只使用 Workers 自带的 `workers.dev` 触发地址，确认无误后再按第 7 节绑定自定义域。本仓库当前配置已绑定 `feeddrop-demo.inkandcoin.com`，并保留 `workers.dev` 地址。

部署：

```bash
npx wrangler deploy
```

成功后会输出类似：

```
Uploaded feeddrop (...)
Deployed feeddrop triggers (...)
  https://feeddrop-demo.inkandcoin.com
```

检查健康接口与登录页：

```bash
curl -sS https://feeddrop-demo.inkandcoin.com/healthz     # {"ok":true}
curl -sS -o /dev/null -w '%{http_code}\n' https://feeddrop-demo.inkandcoin.com/login  # 200
```

### 6. 端到端验收

仓库自带通用 HTTP 冒烟脚本（登录 → 注册客户端领令牌 → 建 feed → CORS 预检 → ingest 新增/更新/去重/部分拒收 → 按 channel 幂等建 feed → Atom/JSON/ETag 304 → 网页预览/客户端页/设置 → 改名/停用/启用 → 令牌管理 → 退出，共 44 项检查）：

```bash
node scripts/smoke.mjs \
  --base https://feeddrop-demo.inkandcoin.com \
  --user admin \
  --password '你的管理员口令'
```

> 如果本机访问外网需要代理，Node 22 可使用 `NODE_USE_ENV_PROXY=1`。也可以直接按冒烟脚本里的请求用 curl/浏览器手动验收。

### 7. 绑定自定义域名（当前部署已绑定 feeddrop-demo.inkandcoin.com）

1. 先准备好 DNS 与证书（例如把 `drop.example.com` 的 DNS 记录指向 Workers 或托管在 Cloudflare Zone 下）；
2. 在 Cloudflare Dashboard → Workers & Pages → `feeddrop` → Settings → Domains & Routes → Add → Custom domain，或在 `wrangler.jsonc` 增加：

   ```jsonc
   "routes": [
     { "pattern": "drop.example.com", "custom_domain": true }
   ]
   ```

3. 把 `FD_BASE_URL` 改为 `https://drop.example.com`（以及 `FD_ICON` 如需），重新 `npx wrangler deploy`；
4. `feed_cache` 会因 `base_url` 变化自动在下次请求时重渲染，无需手动清缓存；
5. 若同一主机名上已有旧服务/Traefik 路由，务必先协调切换，避免影响旧服务。

### 8. Cloudflare 侧的数据备份与导出

```bash
# 导出完整 SQL（结构 + 数据）
npx wrangler d1 export feeddrop --remote --output feeddrop-backup.sql

# 恢复到新库（示例）
npx wrangler d1 create feeddrop-restore
npx wrangler d1 execute feeddrop-restore --remote --file feeddrop-backup.sql

# D1 自带 Time Travel（按时间点恢复，具体子命令以 wrangler 版本为准）
npx wrangler d1 time-travel info feeddrop --remote
```

`wrangler d1 export` 不包含 D1 的 `d1_migrations` 之外的本地 wrangler 状态；恢复到同名库前请先在测试库验证。

### 9. 免费套餐与性能说明

- 静态资源（`web/base.css`、`ui.js`、`i18n.js`、`favicon.svg` 等）由 Workers Static Assets 直接分发，不消耗 Worker 调用；动态路径（`/`、`/settings`、`/login`、`/api/*`、`/u/*`、`/feed/*`、`/client/*`、`/healthz`）通过 `run_worker_first` 进入 Worker 做鉴权/渲染。
- Feed 输出缓存：`feed_cache(feed_key, format)` 保存已渲染的 Atom/JSON 响应与 ETag。Ingest 成功后在写入路径预渲染该 feed 与 `all`（仅当条目正文估算小于 250 KB，避免大响应）并校验 `FD_BASE_URL`/`FD_ICON` 是否变化；缓存缺失或失效时在 GET 时懒渲染并写入。响应带 `ETag`，支持 `If-None-Match` → `304`；`Cache-Control: private, max-age=60`，避免共享代理绕过令牌鉴权。
- `/u/all.atom` 与 `/u/all.json` 限制最多 300 条（`ALL_LIMIT`），单条 feed 上限 2000 条（`FEED_LIMIT`）；网页预览 20 条。
- 口令 PBKDF2 固定 100,000 次迭代（Workers Web Crypto 上限），登录接口才会触发；日常读取只做 SHA-256 令牌校验或 HMAC 会话校验，开销很小。
- SQL 查询均带索引：`latest_entries(source, published)`、`entries(source, id, fetched, seq)`、`entries(fetched_day)` 等，避免全表扫描。

---

## Cloudflare 本地开发（wrangler dev + 本地 D1）

```bash
npm ci
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars：
# FD_ADMIN_USER=admin
# FD_ADMIN_PASSWORD=dev-password-123
# FD_BASE_URL=http://127.0.0.1:8787
npx wrangler dev --local --port 8787
```

说明：

- `.dev.vars` 已被 `.gitignore` 忽略，切勿提交；它会覆盖 `wrangler.jsonc` 的 `vars`，所以本地开发时把 `FD_BASE_URL` 设为 `http://127.0.0.1:8787`，避免生成线上链接。
- 本地 D1 数据在 `.wrangler/state/v3/d1`；删除 `.wrangler` 可重置本地库（之后需重新执行 `migrations apply --local`）。
- Workers 本地环境同样**没有回环免鉴权**：`/u/*` 也需要 token/session，预览/控制台需要登录 Cookie；这与线上 Workers 行为一致。
- 完整冒烟：

  ```bash
  node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
  ```

- 无凭据做本地构建检查：`npx wrangler deploy --dry-run`。

---

## VPS / Docker / 裸 Node 部署

要求 **Node.js ≥ 22**（`node:sqlite` 在 22.x 仍会打印一条 ExperimentalWarning，可用 `NODE_OPTIONS=--disable-warning=ExperimentalWarning` 或 `node --disable-warning=ExperimentalWarning` 抑制；Docker 镜像与 npm scripts 已处理）。

### 1. 裸 Node 运行

```bash
npm ci
npm run build

# 初始化管理员（数据默认写到 ./data/feeddrop.db；可用 --root 或 FD_ROOT 指定目录）
node --disable-warning=ExperimentalWarning dist/src/cli.js user set admin --password '强口令至少8位'

# 启动（默认 127.0.0.1:8790）
FD_BASE_URL=https://drop.example.com \
node --disable-warning=ExperimentalWarning dist/src/cli.js serve --host 127.0.0.1 --port 8790
```

也可以配置 `config.toml`（`<root>/config.toml` 或 `~/.config/feeddrop/config.toml`）：

```toml
[site]
base_url = "https://drop.example.com"
icon = "https://drop.example.com/icon.png"
```

环境变量 `FD_BASE_URL`、`FD_ICON` 优先于 `config.toml`。

`FD_DB_PATH` 可指定 SQLite 文件位置；`FD_ROOT` 同时影响默认数据目录、`web/` 与 `migrations/` 的查找（若指定目录下没有 `web/` 或 `migrations/`，会回退到编译产物所属项目根目录）。启动/CLI 会自动执行 `migrations/` 下尚未应用的迁移。

健康检查：

```bash
curl -sS http://127.0.0.1:8790/healthz   # {"ok":true}
```

进程信号：`SIGTERM` / `SIGINT` 会优雅停止 HTTP 服务。

### 2. Docker Compose（推荐）

```bash
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password '强口令至少8位'
docker compose ps        # 等待 healthy
```

- 默认端口映射 `127.0.0.1:8790:8790`；若 8790 已被占用，可用临时宿主机端口：

  ```bash
  FD_HOST_PORT=18790 docker compose up -d
  ```

- 所有状态保存在命名卷 `feeddrop-data` 的 `/app/data`（`feeddrop.db` + `-wal/-shm`，以及 Node 端 inbox）。
- 镜像以非 root 用户 `node` 运行，内置 `feeddrop` 命令（等价 `node dist/src/cli.js`）与 `HEALTHCHECK`（请求 `/healthz`）。
- 配置环境变量可写在 `.env` 或 compose 文件里（`FD_BASE_URL`、`FD_ADMIN_USER/PASSWORD`、`FD_SESSION_SECRET` 等）。

### 3. Docker 下初始化管理员

```bash
# 方式 A：CLI 直接设置（推荐）
docker compose exec feeddrop feeddrop user set admin --password '强口令至少8位'

# 方式 B：compose 环境变量（仅首次无用户时生效）
# environment:
#   FD_ADMIN_USER: admin
#   FD_ADMIN_PASSWORD: '强口令至少8位'
```

### 4. 裸 Node 启动验证

仓库提供 `npm run smoke:node`：它会在临时目录启动完整 Node 服务、创建管理员并执行 44 项冒烟检查，结束后自动清理，不占用现有数据或端口（默认临时端口 18790，可用 `FD_SMOKE_PORT` 覆盖）。

---

## 反向代理与 HTTPS

Node 端默认只监听 `127.0.0.1`，请在前方放 TLS 终结反代。**必须传递 `X-Forwarded-For`**：Node 端只有「TCP 来源是回环地址 且 没有 `X-Forwarded-For`」才视为本机免鉴权；如果反代不设置该头，来自公网的请求会被误判为本机。同时传递 `X-Forwarded-Proto` 以正确设置 Secure Cookie 与生成绝对链接。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name drop.example.com;

    ssl_certificate     /etc/letsencrypt/live/drop.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/drop.example.com/privkey.pem;

    client_max_body_size 16m;   # 与 MAX_BODY 一致（16 MB）

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy 示例（自动处理 TLS 与 X-Forwarded-*）：

```
drop.example.com {
    reverse_proxy 127.0.0.1:8790
    request_body {
        max_size 16MB
    }
}
```

配置后设置 `FD_BASE_URL=https://drop.example.com` 并重启服务；写入 feed 链接的旧缓存会因 base_url 变化自动重渲染。

---

## 配置项

| 变量 | 适用 | 默认 | 说明 |
| --- | --- | --- | --- |
| `FD_BASE_URL` | Workers / Node | 空 | 对外地址（末尾 `/` 自动去掉，支持子路径）；用于 Atom/JSON Feed、API 返回链接；为空时 Feed 链接按请求 origin 回退 |
| `FD_ICON` | Workers / Node | 空 | Feed 的图标 URL（必须 `http(s)://`） |
| `FD_SESSION_SECRET` | Workers / Node | 自动生成并存 DB | 会话 HMAC 签名密钥（推荐 `openssl rand -hex 32`；偶数长度十六进制按字节使用，其他字符串按其 UTF-8 字节使用）；不设置时首次 `setUser` 生成 32 字节随机 hex 写入 `meta.session_secret` |
| `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` | Workers / Node | 空 | 引导管理员；仅当数据库无用户时在首个请求创建（Workers 用 secret，Node 可用 env；Node CLI 更推荐） |
| `FD_ROOT` | Node | 自动探测 | 应用/数据根目录；`data/` 位于其下 |
| `FD_DB_PATH` | Node | `<root>/data/feeddrop.db` | SQLite 文件路径 |
| `FD_HOST` / `FD_PORT` | Node | `127.0.0.1` / `8790` | 监听地址/端口；CLI `--host/--port` 优先 |
| `FD_QUIET` | Node | 未设置 | 任意非空值关闭启动/请求日志 |
| `FD_DEMO_MODE` | Workers / Node | 未设置 | 设为 `1`/`true` 时 `/` 为公开只读 showcase 展示页，`/demo` 始终公开；管理后台在 `/admin` 与 `/settings`；Workers 的 cron 清理也要求开启此项 |

> 推荐不设置 `FD_SESSION_SECRET`，由数据库保存随机密钥；多实例或需要外部固定密钥时再显式设置。

Workers 绑定：

- D1：`DB`（`wrangler.jsonc` → `d1_databases`）
- 静态资源：`ASSETS`（`wrangler.jsonc` → `assets.directory = ./web`）
- 环境变量/secret：`FD_BASE_URL`、`FD_ICON` 可在 `vars`；管理员与可选密钥用 `wrangler secret put` / `.dev.vars`。

Node 配置文件：`<root>/config.toml`、`~/.config/feeddrop/config.toml` 的 `[site] base_url` / `icon`（环境变量优先；`wrangler` 端不读取本地 TOML）。

---

## 管理员初始化与日常命令行

所有 Node CLI 均支持全局 `--root <dir>`（须放在子命令前）：

```bash
node dist/src/cli.js [--root DIR] <command>
```

| 命令 | 作用 |
| --- | --- |
| `user status` | 查看当前用户 |
| `user set <name> [--password PW]` | 创建/重置用户名与口令（不给 `--password` 时交互输入两次） |
| `token list / add [label] / delete <id>` | 管理访问令牌（明文只显示一次） |
| `client list / add <name> / rename <key> <name> / delete <key>` | 管理采集客户端（add 同时生成令牌；delete 吊销其令牌并把 feed 置为无归属） |
| `feed list / add <name> [--client <key>] [--showcase] / showcase <key> [on\|off] / disable <key> / enable <key> / delete <key> / status <key>` | 管理 feed；`feed add` 同名幂等；`--showcase` / `feed showcase` 标记公开只读展示源；删除保留历史日志；`status` 打印最新入库条目 |
| `demo cleanup --yes` | 硬删除所有非 showcase 的客户端/令牌/feed/条目/缓存，保留 showcase feed、其拥有者客户端/令牌、管理员令牌、用户与 meta |
| `ingest <feed_id\|name> [--file FILE] [--drain] [--now ISO]` | 直接把 JSON/JSONL 写入条目（不走 HTTP）；`--drain` 收取 `data/inbox/<source_id>/*.jsonl` |
| `db backup <dest.sqlite>` | 用 `VACUUM INTO` 生成一致性的 SQLite 快照（目标文件须不存在） |
| `bootstrap-sql --user <name> --password PW` | 输出用于 Workers D1 的管理员初始化 SQL |

`--now` 可用于测试固定时间；`ingest` 遇到拒绝项返回退出码 2。

---

## 数据备份、导出与恢复

### Node / Docker（SQLite）

**在线备份（推荐，无需停服）**：

```bash
# 裸 Node
node dist/src/cli.js --root /path/to/feeddrop db backup /path/to/backups/feeddrop-$(date +%F).sqlite

# Docker
docker compose exec feeddrop feeddrop db backup /app/data/backup.sqlite
docker compose cp feeddrop:/app/data/backup.sqlite ./feeddrop-backup.sqlite
```

`VACUUM INTO` 会生成完整、已整理页面的单文件 SQLite 数据库，不包含 WAL 中未 checkpoint 的变化遗漏。

**冷备份**：停止服务后复制 `data/feeddrop.db`（以及同目录 `-wal` / `-shm`，若存在）。

**恢复**：

```bash
# 裸 Node
# 1) 停止服务
# 2) 用备份覆盖 data/feeddrop.db，并删除残留的 feeddrop.db-wal / feeddrop.db-shm
# 3) 启动服务

# Docker（命名卷 feeddrop-data）
docker compose down
docker compose run --rm \
  -v "$PWD/feeddrop-backup.sqlite:/tmp/backup.sqlite:ro" \
  --entrypoint sh feeddrop -c \
  'rm -f /app/data/feeddrop.db-wal /app/data/feeddrop.db-shm && cp /tmp/backup.sqlite /app/data/feeddrop.db'
docker compose up -d
```

`migrations` 在启动时自动检查，恢复较旧备份后会自动应用尚未执行的迁移（如有）。

### Cloudflare Workers（D1）

```bash
npx wrangler d1 export feeddrop --remote --output feeddrop-backup.sql
```

把 SQL 恢复到新库可创建新 D1 后 `wrangler d1 execute <new-db> --remote --file feeddrop-backup.sql`；D1 亦提供 Time Travel 时间点恢复，请用 `npx wrangler d1 time-travel --help` 查看当前版本的具体参数。

---

## 同步盘收件箱（data/inbox，仅 Node）

1. 把 `.jsonl` 文件放入 `<root>/data/inbox/<source_id>/`（每行一条 JSON 条目，字段与 HTTP ingest 相同）；
2. 通过设置页「立即收件」、`POST /api/drain`，或：

   ```bash
   node dist/src/cli.js --root /path feeddrop ingest <feed_id或名称> --drain
   ```

3. 处理成功后文件改名为 `*.jsonl.done` 留存证据；解析失败的批次保留原文件并在返回的 `rejected` 中列出；
4. `/api/settings` 返回当前 `spool` 列表供设置页显示。

Workers 端没有本地文件系统，没有 inbox 与 `/api/drain`（调用返回 501），请使用 `POST /api/ingest` / `POST /api/ingest/<feed>`。

---

## 公开示例展示（Showcase / Demo 模式）

Demo 部署（`feeddrop-demo.inkandcoin.com`）使用「常驻展示层 + 可清理访客层」：

- **展示层**：通过 `showcase=1` 标记的 feed 及其条目，清理/重置时永久保留，公开可读；
- **访客层**：其他 clients/tokens/feeds/entries，清理时硬删除；
- 展示内容由独立采集客户端通过正常 `/api/ingest` 推送，不在代码中硬编码种子数据。

### 1. 创建专门推送 showcase 的客户端与 token

登录管理后台 `/admin`（或 CLI）：

```bash
# 创建专用客户端，令牌只显示一次，保存到采集客户端配置里
feeddrop client add showcase-collector

# 创建 feed 并标记 showcase（归属该客户端，清理时会连同客户端/令牌保留）
feeddrop feed add "Showcase Feed" --client showcase-collector --showcase
```

已有 feed 可随时切换：

```bash
feeddrop feed showcase "Showcase Feed" on    # 或 off
feeddrop feed list                           # 显示 [showcase]
```

也可以管理员 API：

```http
POST /api/feeds
Cookie: fd_session=...
Content-Type: application/json

{"name":"Showcase Feed","showcase":true}
```

只有管理员（会话或非客户端管理令牌）可以设置 `showcase`；客户端令牌调用会被拒绝（403）。

### 2. 客户端推送

采集客户端使用该客户端 token 正常推送（与普通 FeedDrop 客户端完全一致）：

```bash
curl -X POST https://feeddrop-demo.inkandcoin.com/api/ingest/<feed_id> \
  -H 'Authorization: Bearer <showcase-collector-token>' \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/demo-1","title":"示例文章","body_html":"<p>正文</p>"}'
```

也可以 `POST /api/ingest` + `{"channel":"Showcase Feed", ...}`（该 feed 必须归这个客户端所有）。重复推送同一 `(source, guid)` 内容不变会计入 duplicated；正文更新保留条目 id。

### 3. 公开访问与后台

当前 demo Worker 配置了 `FD_DEMO_MODE=1`：

| 路径 | 访问权限 |
| --- | --- |
| `/`、`/demo` | 公开，展示所有 `showcase=1` feed 的只读列表与预览/Atom/JSON 链接 |
| `/feed/<showcase id>/` | 公开只读预览（`noindex`、严格 CSP、`no-referrer`） |
| `/u/<showcase id>.atom` / `.json` | 公开只读 Atom / JSON Feed（`noindex`，ETag/304 缓存保留） |
| `/u/<非 showcase id>`、`/u/all.*`、`/feed/<非 showcase id>/`、`/client/*` | 维持原有鉴权（Workers 需 token/session；Node 机器接口回环免鉴权） |
| `/admin`、`/settings`、`/api/*` | 管理后台/API，需管理员登录；`/api/settings` 等仍拒绝客户端令牌 |

如果 `FD_DEMO_MODE` 未开启，`/` 仍是原来的管理首页（需登录），仅额外的 `/demo` 与 showcase feed 公开路由可用；不影响既有部署行为。

### 给推送 Agent 的最小指令（可复制）

> 你负责向 FeedDrop demo showcase 推送内容。读取环境变量 `FEEDDROP_BASE_URL`、`FEEDDROP_TOKEN`、`FEEDDROP_FEED_ID`；只调用 `POST /api/ingest/$FEEDDROP_FEED_ID`（`Authorization: Bearer $FEEDDROP_TOKEN`）和 `GET` 同路径做校验；不要调用管理员接口、不改配置、不创建/删除 feed、不打印 token。每条 JSON 只含白名单字段 `guid,url,title,body_html,body,text,published,author,lang,kind`（`url` 和正文至少一个必填；`guid` 保持稳定；`kind` 为 `article|excerpt|note|thread|video|podcast`；批量 1–20 条）。按响应处理：`200` 成功；`207` 查看 `rejected` 修正失败条目；`400` 检查载荷/feed；`401/403` 停止并报告；`5xx`/网络错误退避重试最多 2 次。完成后用 `GET /api/ingest/$FEEDDROP_FEED_ID` 和公开 `/u/<feed_id>.atom` 校验，汇报 accepted/updated/duplicated/rejected 与预览链接。

### 4. 清理 / 重置

**Node（手动或外部定时）**：

```bash
feeddrop demo cleanup --yes
```

**Cloudflare Workers（可选 Cron Trigger）**：

Worker 已实现 `scheduled` 处理器；在 `wrangler.jsonc` 增加 Cron 后重新部署即可定期清理（`FD_DEMO_MODE` 必须为开启状态）：

```jsonc
"triggers": {
  "crons": ["0 4 * * *"]   // 每天 UTC 04:00 清理访客数据
}
```

清理规则（`src/demo.ts`）：

- 保留：`users`、`meta`、所有 `showcase=1` 的 feed、这些 feed 的条目/最新物化/缓存、拥有 showcase feed 的客户端及其令牌、未绑定客户端的令牌（如管理员 CLI 令牌）；
- 删除：所有非 showcase 的 entries/latest_entries/feed_cache（`all` 缓存无条件失效重建）、非 showcase feed、不拥有 showcase feed 的客户端及其令牌；
- 不会恢复已删除的 showcase feed；重置前请确认展示 feed 已标记 `showcase`，否则会被当作访客数据清理。

---

## 安全模型与 Workerd / Node 差异

| 项目 | Node（VPS / Docker） | Cloudflare Workers |
| --- | --- | --- |
| 口令哈希 | PBKDF2-HMAC-SHA256, 100,000 次 | 同左（Web Crypto 上限 100,000；原 Python 为 210,000） |
| 令牌存储 | 仅存 SHA-256；`last_used` 每分钟最多更新一次 | 同左 |
| 会话 Cookie | `fd_session`，HMAC-SHA256 签名，30 天，HttpOnly/SameSite=Lax，`X-Forwarded-Proto=https` 时 Secure | 同左，URL 为 https 或代理头为 https 时 Secure |
| 机器接口 `/u/*`、`/api/ingest*` | 令牌/会话，或「回环地址且无 `X-Forwarded-For`」免鉴权 | **无回环免鉴权**，全部需要令牌/会话（管理员登录 Cookie 也有效） |
| 控制台页面/API | 需会话或令牌；未建用户时仅回环允许 | 需会话或令牌；未建用户返回 403 no-user，需引导管理员 |
| 客户端令牌 | 可管理自己的 feed（`/api/feeds`、`/api/ingest`）；不能调用后台 API | 同左 |
| 收件箱 spool / `/api/drain` | 可用 | 不可用（501；设置页隐藏） |
| Feed 缓存 | `feed_cache` + SQLite 文件 | `feed_cache` + D1（更省 CPU） |

其他安全细节：

- 严格入站字段白名单：`guid,url,title,body_html,body,text,published,author,lang,kind`；`derived` 明确拒绝；未知字段拒收；`channel` 仅在入口剥离用于选 feed。
- `canonical_url` 去掉 `utm_*`、`fbclid`、`gclid`、`mc_cid`、`mc_eid`、`ref`、`spm`、`from`、`share_*` 与 fragment；scheme/host 小写。
- 入口 id 由 `sha1(source|guid).slice(0,16)` 生成，前缀 `push:`；同一 id 正文更新追加新历史行但保留 id。
- 正文最大 400,000 字符，单批 200 条，请求体 16 MB；全部超限返回清晰 4xx。
- 网页预览响应带 `Content-Security-Policy: ... script-src 'none'` 和 `X-Content-Type-Options: nosniff`。
- 登录失败限流在进程/isolate 内存中（5 次/30 秒），多实例下为每实例独立计数。
- 删除客户端：删除其令牌并将 feed.client 清空；删除 feed：保留 `entries`/`latest_entries` 历史，`/u/all.atom` 仍包含这些条目。

---

## 开发与测试命令

```bash
npm ci
npm run build        # tsc -> dist/
npm run typecheck    # 类型检查
npm test             # node:test，编译后运行 dist/test/*.test.js
npm run check:js     # web/i18n.js、web/ui.js 语法检查
./tools/typecheck.sh # web 前端 JSDoc 类型检查（jsconfig.json）
npm run smoke:node   # 自动起临时 Node 服务并跑 44 项 HTTP 冒烟
```

测试覆盖（共 36 个 `node:test` 用例）：PBKDF2 用户/会话/令牌/节流（`auth.test.ts`）、入站白名单/去重/更新保 id/旧文按 fetched 分桶/窗口查询/未来时间钳制/JSONL/spool（`ingest.test.ts`）、客户端与 feed 生命周期/Atom 与 JSON Feed 输出/缓存 ETag/feed 统计/all 上限（`pushfeed.test.ts`）、完整真实 HTTP 流程与权限隔离/无用户与 bootstrap/收件箱（`http.test.ts`）、CLI 全流程与 bootstrap-sql/db backup（`cli.test.ts`）、URL/语言/文本/时间工具（`contract.test.ts`）。

Cloudflare 本地测试：

```bash
npx wrangler d1 migrations apply feeddrop --local
cp .dev.vars.example .dev.vars
npx wrangler dev --local --port 8787
# 另开终端：
node scripts/smoke.mjs --base http://127.0.0.1:8787 --user admin --password dev-password-123
```

部署前预检：`npx wrangler deploy --dry-run`。

---

## 常见问题排查

**Q: `wrangler deploy` 报数据库 ID 无效 / D1 not found？**
`wrangler.jsonc` 里的 `database_id` 还是别的账号或占位值；执行 `npx wrangler d1 create feeddrop` 并更新，或在 `wrangler d1 list` 中确认。

**Q: Workers 登录报 `Pbkdf2 failed: iteration counts above 100000 are not supported`？**
代码固定使用 100,000 次迭代（`src/auth.ts` 的 `ITER`），不要调高；Cloudflare Web Crypto 上限为 100,000。已有的旧哈希需用当前 `bootstrap-sql` 或 `user set` 重新生成。

**Q: 部署后访问 `/` 被重定向到 `/login`，但没有用户可登录 / API 返回 `reason: no-user`？**
还没初始化管理员。按上面第 4 步执行 `bootstrap-sql` 写入 D1，或配置 `FD_ADMIN_USER` / `FD_ADMIN_PASSWORD` secret 后再发一个请求；注意 secret 方式是「首次请求且无用户时」才创建。

**Q: Node 服务放在 Nginx/Caddy 后，外部请求没带令牌也能读 `/u/*`？**
反代没有转发 `X-Forwarded-For`。务必按上面配置 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`（Caddy 默认会带）。也可确认 `FD_BASE_URL` 与 `X-Forwarded-Proto` 已设置。

**Q: 更新了标题/正文但阅读器还看到旧 Feed？**
Feed 输出有 `feed_cache` 与 `ETag`，但 Ingestion 成功（`accepted+updated>0`）会刷新该 feed 与 `all` 缓存；确认不是阅读器自身缓存。若修改了 `FD_BASE_URL` / `FD_ICON` 会因缓存元数据不匹配自动重渲染；也可以手动 `DELETE FROM feed_cache`（Node 用 sqlite 或重建；D1 用 `wrangler d1 execute feeddrop --remote --command "DELETE FROM feed_cache"`）。

**Q: Node 启动时出现 `ExperimentalWarning: SQLite is an experimental feature`？**
Node 22 内置 `node:sqlite` 的提示，功能可用。可用 `--disable-warning=ExperimentalWarning` 或 `NODE_OPTIONS=--disable-warning=ExperimentalWarning` 隐藏（Docker 镜像已设置）。

**Q: Docker 端口 8790 已被占用？**
`FD_HOST_PORT=18790 docker compose up -d`，然后访问 `http://127.0.0.1:18790`。

**Q: 旧 Python 的 `data/`（JSONL、clients.json、auth.json）能直接导入吗？**
不能自动读取。新架构使用 SQLite；旧服务可保持不动。如需迁移历史内容，可用旧服务 API/CLI 读出条目后通过新服务 `/api/ingest/<feed>` 重放（feed 需先创建），口令与用户需重新设置。

**Q: `/api/feeds` 返回的 Feed URL 是相对路径？**
配置 `FD_BASE_URL`（Workers 在 `wrangler.jsonc` vars 或 `.dev.vars`，Node 用环境变量或 `config.toml`）后部署/重启即可；Feed 输出本身在未配置时会回退到请求 origin。
