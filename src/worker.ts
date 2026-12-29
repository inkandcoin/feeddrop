/** Cloudflare Workers entry: D1 + Static Assets, no loopback exemption. */

import type { Hono } from "hono";
import { createApp } from "./app.ts";
import { d1Db, type D1DatabaseLike } from "./adapter/d1.ts";
import { isTruthyFlag, siteFromEnv, type WorkerEnvLike } from "./site.ts";
import { cleanupDemoData } from "./demo.ts";
import type { AssetLoader, Runtime } from "./types.ts";

export interface Env extends WorkerEnvLike {
  DB: D1DatabaseLike;
  ASSETS: {
    fetch(input: Request | URL | string): Promise<Response>;
  };
}

const WORKER_NOUSER_MSG =
  "还没有用户。请先配置 FD_ADMIN_USER 与 FD_ADMIN_PASSWORD secret（或执行 bootstrap-sql），见部署文档 docs/DEPLOYMENT.md。";

let cached: { db: D1DatabaseLike; app: Hono } | null = null;

function getApp(env: Env): Hono {
  if (cached && cached.db === env.DB) return cached.app;
  const db = d1Db(env.DB);
  const site = siteFromEnv(env);
  const runtime: Runtime = {
    isLoopback(): boolean {
      // Cloudflare Workers has no loopback concept: every request needs credentials.
      return false;
    },
    clientIp(c): string {
      const cf = c.req.header("cf-connecting-ip");
      if (cf) return cf;
      const xff = c.req.header("x-forwarded-for");
      return xff ? (xff.split(",")[0] ?? "unknown").trim() : "unknown";
    },
    origin(c): string {
      return site.baseUrl || new URL(c.req.url).origin;
    },
    cookieSecure(c): boolean {
      const proto = new URL(c.req.url).protocol;
      return proto === "https:" || (c.req.header("x-forwarded-proto") || "").toLowerCase() === "https";
    },
  };
  const assets: AssetLoader = async (path: string, request?: Request) => {
    try {
      const base = request ? request.url : "https://feeddrop.invalid/";
      const res = await env.ASSETS.fetch(new Request(new URL(path, base).toString()));
      if (!res.ok) return null;
      return res;
    } catch {
      return null;
    }
  };
  const app = createApp({
    db,
    site,
    runtime,
    assets,
    sessionSecret: env.FD_SESSION_SECRET || "",
    bootstrap: {
      user: env.FD_ADMIN_USER,
      password: env.FD_ADMIN_PASSWORD,
    },
    noUserMessage: WORKER_NOUSER_MSG,
    demoMode: isTruthyFlag(env.FD_DEMO_MODE),
  });
  cached = { db: env.DB, app };
  return app;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await getApp(env).fetch(request, env);
    } catch (err) {
      return new Response(
        JSON.stringify({ error: `${(err as Error).name}: ${(err as Error).message}` }),
        {
          status: 500,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        },
      );
    }
  },

  // Runs only when a Cron Trigger is configured (see docs/DEPLOYMENT.md).
  async scheduled(_controller: unknown, env: Env, _ctx: unknown): Promise<void> {
    if (!isTruthyFlag(env.FD_DEMO_MODE)) return;
    const db = d1Db(env.DB);
    const report = await cleanupDemoData(db);
    console.log(`[demo] cleanup ${JSON.stringify(report)}`);
  },
};
