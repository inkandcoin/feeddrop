/** Node HTTP server entry (VPS / Docker / bare Node >= 22). */

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "hono";
import { createApp } from "./app.ts";
import { Auth } from "./auth.ts";
import { loadNodeConfig, type NodeConfig } from "./node-config.ts";
import { openNodeDb } from "./adapter/node.ts";
import { NodeSpool } from "./spool.ts";
import { clientsPublic, feeds } from "./pushfeed.ts";
import type { AssetLoader, Runtime } from "./types.ts";

export function nodeRuntime(quiet: boolean): Runtime {
  return {
    isLoopback(c: Context): boolean {
      let addr = "";
      try {
        addr = getConnInfo(c).remote.address || "";
      } catch {
        addr = "";
      }
      const local = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
      return local && !c.req.header("x-forwarded-for");
    },
    clientIp(c: Context): string {
      try {
        const addr = getConnInfo(c).remote.address;
        return addr || "127.0.0.1";
      } catch {
        return "127.0.0.1";
      }
    },
    origin(c: Context): string {
      const host = c.req.header("host") || "127.0.0.1";
      const proto = c.req.header("x-forwarded-proto") || "http";
      return `${proto}://${host}`;
    },
    cookieSecure(c: Context): boolean {
      return (c.req.header("x-forwarded-proto") || "").toLowerCase() === "https";
    },
    logRequests: !quiet,
  };
}

export function nodeAssets(webDir: string): AssetLoader {
  return async (path: string) => {
    const clean = path.replace(/^\/+/, "");
    if (!clean || clean.includes("..") || clean.includes("\\") || clean.includes("\0")) {
      return null;
    }
    try {
      const buf = await readFile(join(webDir, clean));
      return new Response(new Uint8Array(buf), { status: 200 });
    } catch {
      return null;
    }
  };
}

export function startNodeServer(opts: {
  root?: string;
  host?: string;
  port?: number;
  quiet?: boolean;
  config?: NodeConfig;
} = {}): { close: () => void } {
  const config = opts.config ?? loadNodeConfig({ root: opts.root });
  const host = opts.host ?? (process.env.FD_HOST || "127.0.0.1");
  const port = opts.port ?? Number(process.env.FD_PORT || "8790");
  const quiet = opts.quiet ?? Boolean(process.env.FD_QUIET);
  const db = openNodeDb({ dbPath: config.dbPath, migrationsDir: config.migrationsDir });
  const spool = new NodeSpool(db, config.inboxDir);
  const runtime = nodeRuntime(quiet);
  const app = createApp({
    db,
    site: config.site,
    runtime,
    assets: nodeAssets(config.webDir),
    spool,
    sessionSecret: config.sessionSecret,
    bootstrap: { user: config.adminUser, password: config.adminPassword },
    quiet,
    demoMode: config.demoMode,
  });

  if (!quiet) {
    if (config.site.problem) console.log(`[serve] ！${config.site.problem}`);
    if (host !== "127.0.0.1") {
      console.log(
        `[serve] ！绑在 ${host}：请放在反代后面终结 TLS，否则 cookie 和令牌会明文上网`,
      );
    }
  }

  // Ensure bootstrap credentials (if configured) exist before printing stats.
  const boot = new Auth(db, config.sessionSecret);
  void boot
    .ensureBootstrap(config.adminUser, config.adminPassword)
    .then(async () => {
      if (quiet) return;
      try {
        const chans = await feeds(db);
        const who = (await clientsPublic(db)).length;
        if (chans.length || who) {
          console.log(
            `[serve] 推送托管：${who} 个客户端 / ${chans.length} 条 feed，地址 /u/<feed id>.atom（外部要令牌，回环免鉴权）`,
          );
        } else {
          console.log(
            "[serve] 推送托管：还没有客户端（首页点击「+ 注册客户端」即可领取令牌）",
          );
        }
      } catch (err) {
        console.log(`[serve] ！读取配置失败：${(err as Error).name}: ${(err as Error).message}`);
      }
    })
    .catch(() => undefined);

  const server = serve({
    fetch: app.fetch,
    hostname: host,
    port,
  });

  if (!quiet) {
    console.log(`[serve] http://${host}:${port}  (root=${config.root})`);
  }

  let closing = false;
  const stop = (sig: string) => {
    if (closing) return;
    closing = true;
    if (!quiet) console.log(`\n[serve] 收到信号 ${sig}，正在退出…`);
    try {
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));

  return {
    close: () => {
      try {
        server.close();
      } catch {
        // ignore
      }
    },
  };
}
