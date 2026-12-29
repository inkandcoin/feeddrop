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
- 开启 `FD_DEMO_MODE=1` 后：`/`、`/demo` 公开列出 showcase feeds；showcase feed 公开 `/feed/<id>/`、`/u/<id>.atom|json`（`noindex`、严格 CSP、`no-referrer`）；其他 feed、`/u/all.atom`、`/client/*` 保持鉴权；管理后台在 `/admin`、`/settings`。
- 只有管理员能设置 `showcase`；客户端 token 会被拒绝（403）。
- 准备：管理员创建专用 client/token 和归其所有的 feed，再标记 showcase（`POST /api/feeds {"id":"...","showcase":true}`；Node CLI：`feed showcase <key> on` 或 `feed add <name> --client <key> --showcase`）。客户端用该 token 正常 `POST /api/ingest/<feed_id>`。
- 清理：Node 执行 `feeddrop demo cleanup --yes`；Workers 可在 `wrangler.jsonc` 添加 `"triggers": {"crons": ["0 4 * * *"]}` 启用 `scheduled` 清理（需 `FD_DEMO_MODE=1`，先标记 showcase）。保留 users/meta、showcase feeds 及条目/缓存、其所属客户端/token、未绑定客户端的 token；不恢复已删除的 showcase feed。

**给外部推送 Agent 的指令（可复制，自包含，无需读源码）**

```text
你是内容推送 Agent，负责把用户提供的文章/内容推送到 FeedDrop demo showcase。你不需要了解项目源码，只通过下面这个 HTTP API 操作。

配置（从环境变量读取，绝不打印、记录或提交 token）：
- FEEDDROP_BASE_URL=https://feeddrop-demo.inkandcoin.com
- FEEDDROP_TOKEN=<Bearer token>
- FEEDDROP_FEED_ID=<目标 feed id>

推送请求：
POST $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID
Authorization: Bearer $FEEDDROP_TOKEN
Content-Type: application/json
Body：单个条目 JSON 对象，或条目 JSON 数组（每批 1–20 条）。

每个条目只允许以下字段（出现其他字段会导致该条被拒收；不要发送 channel、derived 等）：
- url：必填，http:// 或 https:// 公开原文链接；服务端会规范化 URL 并去掉 utm_* 等跟踪参数
- title：标题字符串
- body_html / body / text：三选一必填；body_html 和 body 按 HTML 原样存储，text 会转义并转成段落；不要包含 <script>、<iframe>、<form>、on* 事件属性，图片用绝对 https URL
- guid：该条目在 feed 内的稳定唯一标识；同一文章修正标题或正文时复用同一个 guid（或同一 url），不同文章用不同 guid
- published：原始发布时间，ISO 8601（如 2026-12-29T08:00:00Z）或 Unix 秒；不要填未来时间
- author：作者（可选）
- lang：语言码，如 zh、en
- kind：article（默认）、excerpt、note、thread、video、podcast 之一

限制：单条正文 ≤ 400000 字符；单次 ≤ 200 条；请求体 ≤ 16 MB。
幂等规则：相同 guid 且 title 和正文都不变 → duplicated（不新增）；相同 guid 但 title 或正文变化 → updated（条目 id 不变）；新 guid → accepted。

响应处理（HTTP 状态 + JSON）：
- 200：{accepted, updated, duplicated, rejected: []}，全部成功。
- 207：部分条目被拒；查看 rejected[].index 与 rejected[].error，修正对应条目后可重试一次；无法修复则跳过并在汇报中说明。
- 400：请求或 feed 配置有问题（error 字段为原因），不要盲目重试。
- 401：token 无效或被撤销；停止并报告，不要尝试其他认证或登录。
- 403：feed 已停用或无权限；停止并报告。
- 413：请求过大；减少条数或正文长度后重试。
- 5xx 或网络错误：退避 2 秒/5 秒重试最多 2 次，仍失败则报告。

工作流程：
1. 读取配置并检查 feed：GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID（同样带 Bearer），应返回 count 和 latest；若失败按上面的错误处理。
2. 把待推内容整理为上述字段，保持原文标题/正文/发布时间，不编造内容；不推送隐私、凭据、内网链接或敏感数据。
3. 分批 POST 推送并校验响应；仅重试失败条目或按错误规则处理。
4. 完成后再次 GET $FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID 确认 count/latest；可 GET $FEEDDROP_BASE_URL/u/$FEEDDROP_FEED_ID.atom 检查公开 Atom 是否包含新标题（若公开接口返回 401/403，说明该 feed 尚未被管理员标记为公开 showcase，报告给管理员，不要自行尝试修改）。
5. 只允许使用上述 ingest 接口和公开 GET feed：不要调用 /api/clients、/api/auth*、/api/settings、/api/feeds、/api/drain，不创建/删除/修改 feed，不修改任何配置，不输出 token。最后汇报 accepted/updated/duplicated/rejected 数量、被拒原因和预览/Atom 链接。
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
