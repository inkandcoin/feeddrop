# Agent 通用指引：FeedDrop Demo Showcase 内容推送

本文档适用于任何负责向 FeedDrop demo 推送内容的 Agent（编码助手、自动化脚本、定时任务或人工驱动的 Agent）。你只使用专属的 **showcase collector token + 单个 showcase feed id**，不接触管理员账号、不修改部署、不创建/删除 feed。

- Demo 地址：`https://feeddrop-demo.inkandcoin.com`
- 公开首页：`https://feeddrop-demo.inkandcoin.com/`（或 `/demo`）
- 目标 feed 在管理后台标记为 `showcase=1` 后，会在这里公开展示：
  - 预览：`https://feeddrop-demo.inkandcoin.com/feed/<FEEDDROP_FEED_ID>/`
  - Atom：`https://feeddrop-demo.inkandcoin.com/u/<FEEDDROP_FEED_ID>.atom`
  - JSON Feed：`https://feeddrop-demo.inkandcoin.com/u/<FEEDDROP_FEED_ID>.json`

---

## 0. 你需要的最小配置

从运行环境或操作者提供的 secret 文件读取，**不要写死在任何仓库/日志/回复里**：

```bash
FEEDDROP_BASE_URL=https://feeddrop-demo.inkandcoin.com
FEEDDROP_TOKEN=<showcase collector client 的 Bearer token>
FEEDDROP_FEED_ID=<目标 showcase feed 的 12 位 id>
```

如果缺少这三个值，**停止并向操作者索取**。不要猜测、不要尝试用管理员密码登录、不要自行创建客户端或 feed。

> 如果 `GET /api/ingest/<FEEDDROP_FEED_ID>` 返回 401：token 无效/已被撤销；返回 400 且提示「没有这个 feed」：feed id 错误。把错误原样报告给操作者，等待新配置。

---

## 1. 操作者一次性准备（仅操作者/管理员执行，推送 Agent 不执行）

在 demo 部署上创建专用客户端、创建 showcase feed 并标记公开（由管理员/操作者执行，普通推送 Agent 不执行）：

```bash
BASE=https://feeddrop-demo.inkandcoin.com
# 管理员登录（口令不要交给推送 Agent；只用于下面几步）
curl -sS -c /tmp/fd-admin.cookie -X POST "$BASE/api/login" \
  -H 'Content-Type: application/json' -d '{"user":"admin","password":"<ADMIN_PASSWORD>"}'

# 1) 创建采集客户端，token 只显示这一次，保存到安全位置
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/clients" \
  -H 'Content-Type: application/json' -d '{"name":"showcase-collector"}'
# 记下返回的 token 和 client.id

# 2) 用客户端 token 创建归它所有的 feed（这样清理时才会连同 token 保留）
curl -sS -X POST "$BASE/api/feeds" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"Showcase Feed"}'
# 记下返回的 feed.id

# 3) 管理员把该 feed 标记为 showcase（只有管理员可以设置）
curl -sS -b /tmp/fd-admin.cookie -X POST "$BASE/api/feeds" \
  -H 'Content-Type: application/json' -d '{"id":"<FEED_ID>","showcase":true}'

# 4) 清理本地登录文件
rm -f /tmp/fd-admin.cookie
```

验证准备成功（不需要登录，公开返回 200 即可）：

```bash
curl -sS -o /dev/null -w '%{http_code}\n' "$BASE/u/<FEED_ID>.atom"   # 期望 200
curl -sS "$BASE/demo" | grep 'Showcase Feed'                      # 首页出现该 feed
```

把 `FEEDDROP_BASE_URL`、`FEEDDROP_TOKEN`、`FEEDDROP_FEED_ID` 通过安全渠道交给负责推送的 Agent。

---

## 2. 推送 Agent 的权限边界（必须遵守）

**只能做：**

- `POST /api/ingest/<FEEDDROP_FEED_ID>`：推送条目；
- `GET /api/ingest/<FEEDDROP_FEED_ID>`：查看该 feed 当前条目数/最新条目（校验用）；
- `GET /u/<FEEDDROP_FEED_ID>.atom|.json`、`GET /feed/<FEEDDROP_FEED_ID>/`：公开只读校验（可选）。

**不要做：**

- 不要使用 `POST /api/ingest` + `channel`（容易误建/误归属 feed）；始终用 `/api/ingest/<FEEDDROP_FEED_ID>`。
- 不要调用 `/api/clients`、`/api/auth/*`、`/api/settings`、`/api/drain`、`/api/feeds` 的创建/改名/删除/切换 `showcase`（客户端 token 也会被管理员接口拒绝，但不要尝试）。
- 不要修改 `wrangler.jsonc`、D1、部署、清理/cron、DNS、域名或任何服务器配置。
- 不要在消息、日志、文件、commit 或报错输出中打印 `FEEDDROP_TOKEN`。请求日志里用 `Authorization: Bearer ***`。
- 不要抓取或推送私密、登录后、内网/本机地址、凭据、个人敏感信息；只推送公开可访问的 http(s) 来源。

---

## 3. 推送契约（FeedDrop Ingest）

### 请求

```http
POST https://feeddrop-demo.inkandcoin.com/api/ingest/<FEEDDROP_FEED_ID>
Authorization: Bearer <FEEDDROP_TOKEN>
Content-Type: application/json
```

请求体支持：单个 JSON 对象、JSON 数组、`{"entries":[...]}` 或 JSONL 文本。

### 每条允许的字段（严格白名单）

只允许以下字段；出现任何其他字段（包括 `derived`、`channel` 或拼错的字段）会被整条拒收并计入 `rejected`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `url` | 是 | `http://` 或 `https://` 的原文链接；服务端会规范化（去掉 `utm_*`、`fbclid`、`gclid`、`mc_cid`、`mc_eid`、`ref`、`spm`、`from`、`share_*` 和 `#fragment`；host 小写） |
| `title` | 建议 | 标题；连续空白会合并；为空时回退为规范化 URL |
| `body_html` | 三选一 | 原文 HTML，会原样存储；优先字段 |
| `body` | 三选一 | `body_html` 的别名（同样按 HTML 存储） |
| `text` | 三选一 | 纯文本；服务端会转义并转成 `<p>` 段落（没有 HTML 时用这个最安全） |
| `guid` | 建议 | 源内稳定唯一 id；省略时回退为规范化 URL。同一内容更新时必须保持不变 |
| `published` | 建议 | 发布时间，ISO 8601（如 `2026-12-29T08:00:00Z`）或 epoch 秒；未来时间会被钳到 now；缺失/无法解析则用推送时间 |
| `author` | 可选 | 作者名（纯文本） |
| `lang` | 建议 | 语言码，如 `zh`、`en`；`zh-CN` 会归一为 `zh`；省略时按正文自动检测 |
| `kind` | 可选 | `article` / `excerpt` / `note` / `thread` / `video` / `podcast`，默认 `article` |

每条必须有 `url` 且 `body_html` / `body` / `text` 至少一个；正文上限 400,000 字符；单次请求最多 200 条；HTTP 请求上限 16 MB。

### 推荐载荷

```json
{
  "guid": "stable-source-id-001",
  "url": "https://example.com/article/1",
  "title": "文章标题",
  "body_html": "<p>第一段正文</p><p>第二段正文</p>",
  "author": "作者名",
  "lang": "zh",
  "kind": "article",
  "published": "2026-12-29T08:00:00Z"
}
```

批量推送用 JSON 数组（推荐每批 1–20 条），减少请求数又便于定位失败条目。

### 幂等与更新

- 身份由 `(feed_id, guid)` 决定；`guid` 缺省时等于规范化 URL。
- 同一 `guid` 再推、且 `title` 和正文（`body`）都没变：`duplicated` +1，不写新条目；
- 同一 `guid` 修改了 `title` 或正文：`updated` +1，条目 **id 不变**（读者不会丢已读状态），历史表追加新行；
- 因此：**修错别字/更新内容 = 用同一个 `guid`/`url` 重推**；不同文章不要复用同一 `guid`，否则会互相覆盖。
- 不要每轮把历史全部重推一遍；维护你自己的已推送 `guid` 集合，只推新增/变更。

### 响应与错误处理

成功响应（`200`，若部分条目被拒为 `207`）：

```json
{
  "source_id": "<FEEDDROP_FEED_ID>",
  "source": "<feed 名称>",
  "accepted": 1,
  "updated": 0,
  "duplicated": 0,
  "rejected": []
}
```

- `200`：全部接收（`accepted + updated + duplicated` 为总数）。记录本次新增/更新/重复条数。
- `207`：有条目被拒；查看 `rejected[].index` 与 `rejected[].error`，修正对应字段后仅重推失败条目（最多重试一次）；无法修复的跳过并报告。
- `400`：请求级错误/feed 不存在/不属于该客户端/请求体为空/JSON 非法/义务字段缺失等；停止并检查配置/载荷。
- `401`：token 无效或已被撤销；**停止**，不要尝试登录或更换 token，报告需要新 token。
- `403`：feed 已停用或权限不足；停止并报告。
- `413`：载荷过大；降低单条正文/批次大小再试。
- `5xx`/网络超时：最多重试 2 次（指数退避 2s/5s）；仍失败则报告；重试是幂等的（相同内容会计入 `duplicated`）。

---

## 4. 每次推送流程

1. **读取配置**：三个环境变量；确认 `FEEDDROP_BASE_URL` 是 `https://feeddrop-demo.inkandcoin.com`。不要打印 token。
2. **检查 feed 可用**：
   ```bash
   curl -sS -H "Authorization: Bearer $FEEDDROP_TOKEN" \
     "$FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID"
   ```
   返回 `{source_id, count, latest:[...]}` 即可用；若返回 401/400/403，按上文停止并报告。
3. **准备条目**：
   - 选择公开、可访问、与 showcase 主题相关的内容；保留原文标题/正文/作者/发布时间，不编造、不篡改原意；
   - 清理 HTML：去掉 `<script>`、`<iframe>`、`<form>`、`<style>`、事件属性（`on*`）和追踪像素；外链图片用绝对 HTTPS URL；
   - 没有可靠 HTML 时优先用 `text`（纯文本更安全）；
   - 校验：`url` 是公网 http(s)、`guid` 稳定、`title` 非空、正文非空且不超过 400k 字符、`published` 用 ISO UTC、`lang` 明确、`kind` 在枚举内；
   - 检查非法/额外字段，确保载荷只含白名单字段。
4. **推送**（每批 1–20 条）：
   ```bash
   curl -sS -i -X POST "$FEEDDROP_BASE_URL/api/ingest/$FEEDDROP_FEED_ID" \
     -H "Authorization: Bearer $FEEDDROP_TOKEN" \
     -H 'Content-Type: application/json' \
     --data-binary @payload.json
   ```
   或 Node：
   ```js
   const res = await fetch(`${base}/api/ingest/${feedId}`, {
     method: "POST",
     headers: {
       Authorization: `Bearer ${token}`,
       "Content-Type": "application/json",
     },
     body: JSON.stringify(items),
   });
   const report = await res.json();
   ```
5. **处理响应**：按 200/207/4xx/5xx 规则处理；不要盲目循环重试 4xx。
6. **验证**：
   - 再查一次 `GET /api/ingest/<feed_id>`，确认 `count` 与最新条目的 `title`/`url`；
   - 可选检查公开输出：`GET /u/<feed_id>.atom`（确认包含新标题）和 `GET /feed/<feed_id>/`（200）；
   - 如果公开接口返回 401/403，说明 feed 尚未被管理员标记为 `showcase`，报告给操作者（不要自己去改）。
7. **汇报**：用简短摘要返回给操作者：推了多少条、accepted/updated/duplicated 数量、被拒条目及原因、示例链接（预览/Atom）；**不要包含 token**。

---

## 5. 内容与频率建议

- 每轮先分析要推的新内容，控制在合理数量（建议一次 1–10 条，最多 20 条/批），避免刷屏。
- 保持 showcase 的多样性与可读性：中/英文、`article`/`note`/`thread` 等按内容实际选择 `kind`。
- 发布时间用原发布日期的 UTC ISO 时间，保证 feed 排序正确；不要把旧文 `published` 改成现在。
- 同一篇文章更新正文/标题：复用 `guid`（或 URL）重推，更新同一条目。
- 不要把 `url` 里的 query 跟踪参数当成不同文章；服务端会 strip 常见跟踪参数，`guid` 最好用源自己的稳定 id 或规范化 URL。
- 每批推送完成后保留本地去重记录（例如最近的 `guid`/URL 列表），避免下一轮重复推送；服务端去重只是兜底。

---

## 6. 常见错误排查

| 现象 | 原因/处理 |
| --- | --- |
| `207` 且 `rejected[].error` 含 `未知字段` | 载荷带了不在白名单的字段（如 `summary`/`content`/`channel`/`derived`）；删掉多余字段 |
| `rejected` 含 `不接受 derived` | 入站只接收原始内容，去掉 `derived` |
| `需要 http(s) 的 url` | URL 缺失或不是 `http://`/`https://` |
| `没有正文：body_html / body / text 里至少给一个` | 正文为空；补 `text` 或 `body_html` |
| `正文太大` | 单条 > 400,000 字符；拆分/精简 |
| `一次最多 200 条` | 分批 |
| 401 | token 错误/撤销；向操作者索取新 token |
| 403 `已停用` | 该 feed 被管理员停用；报告操作者 |
| 400 `这个 feed 不归你管` | feed id 不属于这个 token 的客户端；核对配置 |
| 公开 `/u/<id>.atom` 返回 401 | feed 尚未标记 showcase，或 feed id 错误；报告操作者，不要自行改 showcase |
| 重复推送后 `duplicated` 增加 | 同 `guid` 且 title+body 未变，属正常幂等行为 |

---

## 7. 可直接复用的任务说明（给任意推送 Agent）

> 你负责向 FeedDrop demo showcase 推送内容。读取环境变量 `FEEDDROP_BASE_URL`、`FEEDDROP_TOKEN`、`FEEDDROP_FEED_ID`，只调用 `POST /api/ingest/$FEEDDROP_FEED_ID`（Bearer token）和 `GET /api/ingest/$FEEDDROP_FEED_ID` 做校验；不要使用任何管理员接口、不改配置、不创建或删除 feed、不打印 token。严格按 `docs/AGENT-SHOWCASE-GUIDE.md` 的字段白名单、幂等规则和错误处理执行：每条包含 `url` 与 `body_html`/`body`/`text` 之一，保持 `guid` 稳定，用原始 `published`，批量 1–20 条；根据 200/207/4xx/5xx 处理并汇报 accepted/updated/duplicated/rejected 与预览/Atom 链接。
