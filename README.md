# FeedDrop

[English](README.en.md) · [部署文档](docs/DEPLOYMENT.md) · [Deployment Guide (EN)](docs/DEPLOYMENT.en.md)

把推送内容托管发布成标准 Atom / JSON Feed。TypeScript 单代码库，同时支持 **Cloudflare Workers（D1）** 与 **Node ≥ 22 / Docker（SQLite）**，中/英双语界面。

```
采集端/Agent ──POST /api/ingest──> FeedDrop ──/u/<id>.atom | .json──> 阅读器
```

## 快速开始

**Node / Docker：**

```bash
npm ci && npm run build
node dist/src/cli.js user set admin --password 'change-me-long-password'
node dist/src/cli.js serve --host 127.0.0.1 --port 8790

# 或 Docker（数据在 feeddrop-data 卷；默认映射 127.0.0.1:8790）
docker compose up -d --build
docker compose exec feeddrop feeddrop user set admin --password 'change-me-long-password'
```

**Cloudflare Workers：** 见 [部署文档](docs/DEPLOYMENT.md)（D1 创建、迁移、管理员初始化、部署与本地 `wrangler dev`）。

浏览器打开服务地址，登录后注册客户端领取 token。客户端分两种：**推送客户端**（推送并管理自己的 feed，不能读取订阅）与**阅读客户端**（可读全部 feed，不能推送或修改 feed）；设置页的访问令牌也分阅读令牌 / 管理令牌。订阅地址复制时会带上 `?token=<阅读令牌>`，外部阅读器可直接使用。然后推送条目：

```bash
curl -X POST http://127.0.0.1:8790/api/ingest \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"我的订阅","url":"https://example.com/1","title":"示例文章","text":"正文内容"}'
```

订阅 `/u/<feed_id>.atom` 或 `/u/<feed_id>.json`，或打开 `/feed/<feed_id>/` 预览。环境变量、Docker/反代、Showcase/Demo 模式、备份与 Agent 推送 prompt 见 [部署文档](docs/DEPLOYMENT.md)。

## 开发与测试

```bash
npm test             # node:test
npm run typecheck
npm run check:js && ./tools/typecheck.sh
npm run smoke:node   # 临时 Node 服务 + HTTP 冒烟
```

## 注意

- 口令使用 PBKDF2-HMAC-SHA256（100,000 次迭代，Workers Web Crypto 上限）；不自动导入旧 Python 数据。
- Workers 无回环免鉴权；Node 保留回环免鉴权，反向代理需转发 `X-Forwarded-For`。
- 本地收件箱 `data/inbox` 与 `/api/drain` 仅 Node 支持。
- 推送客户端 token 不能读取订阅或调用管理员接口；阅读客户端/阅读令牌只读，不能推送或修改 feed。
- 推送客户端只能修改自己创建的 feed，不能操作其他客户端或无归属的 feed。

## License

MIT
