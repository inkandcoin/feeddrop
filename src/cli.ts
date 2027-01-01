#!/usr/bin/env node
/** FeedDrop CLI (Node >= 22): admin, clients, feeds, ingest, spool drain, bootstrap SQL. */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadNodeConfig } from "./node-config.ts";
import { openNodeDb } from "./adapter/node.ts";
import { Auth, AuthError, nowIsoSeconds, pbkdf2Hex } from "./auth.ts";
import { IngestError, accept, status as ingestStatus } from "./ingest.ts";
import {
  PushError,
  clientsPublic,
  createFeed,
  deleteClient,
  deleteFeed,
  feedPath,
  feedsPublic,
  registerClient,
  renameClient,
  resolveClient,
  resolveFeed,
  updateFeed,
} from "./pushfeed.ts";
import { NodeSpool } from "./spool.ts";
import { cleanupDemoData } from "./demo.ts";
import { parseTime } from "./contract.ts";
import { randomHex } from "./ids.ts";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

function promptHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (d: string) => {
        buf += d;
        if (buf.includes("\n")) resolve(buf.split(/\r?\n/)[0] ?? "");
      });
      stdin.on("end", () => resolve(buf.split(/\r?\n/)[0] ?? ""));
      return;
    }
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

function parseCommandArgs(
  args: string[],
  valueFlags: string[] = [],
  boolFlags: string[] = [],
): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) break;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (boolFlags.includes(name)) {
        flags[name] = true;
        continue;
      }
      if (valueFlags.includes(name)) {
        if (eq >= 0) {
          flags[name] = arg.slice(eq + 1);
        } else {
          const val = args[i + 1];
          if (val === undefined) throw new Error(`缺少 --${name} 的值`);
          flags[name] = val;
          i++;
        }
        continue;
      }
      throw new Error(`未知选项：--${name}`);
    }
    positional.push(arg);
  }
  return { positional, flags };
}

function sqlQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const USAGE = `FeedDrop：外部推送内容的 Feed 托管服务

用法:
  feeddrop [--root <dir>] serve [--host 127.0.0.1] [--port 8790]
  feeddrop [--root <dir>] user status
  feeddrop [--root <dir>] user set <name> [--password <pw>]
  feeddrop [--root <dir>] token list
  feeddrop [--root <dir>] token add [label] [--admin]
  feeddrop [--root <dir>] token delete <id>
  feeddrop [--root <dir>] client list
  feeddrop [--root <dir>] client add <name> [--read]
  feeddrop [--root <dir>] client rename <key> <name>
  feeddrop [--root <dir>] client delete <key>
  feeddrop [--root <dir>] feed list
  feeddrop [--root <dir>] feed add <name> [--client <key>] [--showcase]
  feeddrop [--root <dir>] feed showcase <key> [on|off]
  feeddrop [--root <dir>] feed disable|enable|delete|status <key>
  feeddrop [--root <dir>] ingest <source_id> [--file <path>] [--drain] [--now <iso>]
  feeddrop [--root <dir>] demo cleanup --yes
  feeddrop [--root <dir>] db backup <dest.sqlite>
  feeddrop bootstrap-sql --user <name> --password <pw>
`;

function openDbForRoot(root: string) {
  const config = loadNodeConfig({ root });
  const db = openNodeDb({ dbPath: config.dbPath, migrationsDir: config.migrationsDir });
  return { config, db };
}

async function cmdServe(root: string, args: string[]): Promise<number> {
  const { positional, flags } = parseCommandArgs(args, ["host", "port"]);
  void positional;
  const host = typeof flags.host === "string" ? flags.host : process.env.FD_HOST || "127.0.0.1";
  const port = typeof flags.port === "string" ? Number(flags.port) : Number(process.env.FD_PORT || "8790");
  if (!Number.isFinite(port) || port < 0) {
    console.error("错误：--port 必须是数字");
    return 2;
  }
  const { startNodeServer } = await import("./node.ts");
  startNodeServer({ root, host, port });
  return 0;
}

async function cmdUser(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  const { config, db } = openDbForRoot(root);
  const auth = new Auth(db, config.sessionSecret);
  try {
    if (action === "status") {
      const u = await auth.getUser();
      console.log(u ? `当前用户：${u.name}` : "还没有用户（本机免登录，外部禁止访问）");
      return 0;
    }
    if (action === "set") {
      const { positional, flags } = parseCommandArgs(rest, ["password"]);
      const name = positional[0];
      if (!name) {
        console.error("错误：缺少用户名");
        return 2;
      }
      let password = typeof flags.password === "string" ? flags.password : "";
      if (!password) {
        password = await promptHidden("设置口令（至少 8 位）：");
        const again = await promptHidden("再输一遍：");
        if (password !== again) {
          console.error("两次输入不一致");
          return 2;
        }
      }
      await auth.setUser(name, password);
      const u = await auth.getUser();
      console.log(`用户已设置为 ${u?.name || name}`);
      return 0;
    }
    console.error(`错误：未知 user 操作 ${action || ""}`);
    return 2;
  } catch (err) {
    if (err instanceof AuthError || err instanceof Error) {
      console.error(`错误：${err.message}`);
      return 2;
    }
    throw err;
  }
}

async function cmdToken(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  const { config, db } = openDbForRoot(root);
  const auth = new Auth(db, config.sessionSecret);
  try {
    if (action === "list") {
      const rows = await auth.tokens();
      if (!rows.length) {
        console.log("还没有令牌");
        return 0;
      }
      for (const t of rows) {
        console.log(`${t.id}  [${t.kind || "admin"}]  ${t.label || ""}  last_used=${t.last_used || "never"}`);
      }
      return 0;
    }
    if (action === "add") {
      const { positional, flags } = parseCommandArgs(rest, [], ["admin", "read"]);
      const label = positional[0] || "CLI";
      const kind = flags.admin ? "admin" : "read";
      const minted = await auth.addToken(label, kind);
      console.log(
        `令牌已生成（id=${minted.id}，类型=${minted.kind}，仅显示这一次）：\n\n  ${minted.token}\n`,
      );
      return 0;
    }
    if (action === "delete") {
      const { positional } = parseCommandArgs(rest);
      const id = positional[0];
      if (!id) {
        console.error("错误：缺少令牌 id");
        return 2;
      }
      const deleted = await auth.deleteToken(id);
      if (!deleted) {
        console.error(`没有这个令牌：${id}`);
        return 2;
      }
      console.log(`已删除令牌 ${deleted.id}（${deleted.label || ""}）`);
      return 0;
    }
    console.error(`错误：未知 token 操作 ${action || ""}`);
    return 2;
  } catch (err) {
    if (err instanceof AuthError) {
      console.error(`错误：${err.message}`);
      return 2;
    }
    throw err;
  }
}

async function cmdClient(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  const { config, db } = openDbForRoot(root);
  const auth = new Auth(db, config.sessionSecret);
  try {
    if (action === "list") {
      const rows = await clientsPublic(db);
      if (!rows.length) {
        console.log("还没有客户端");
        return 0;
      }
      for (const c of rows) {
        console.log(`${c.id}  [${c.kind}]  ${c.name}  feeds=${c.feeds}  last_push=${c.last_push || "-"}`);
      }
      return 0;
    }
    if (action === "add") {
      const { positional, flags } = parseCommandArgs(rest, [], ["read", "push"]);
      const name = positional[0];
      if (!name) {
        console.error("错误：缺少客户端名称");
        return 2;
      }
      if (!(await auth.isEnabled())) {
        console.error("先建一个用户（feeddrop user set <名字>），才有令牌可发");
        return 2;
      }
      const kind = flags.read ? "read" : "push";
      const minted = await auth.addToken(`客户端：${name}`, kind);
      let row;
      try {
        row = await registerClient(db, name, minted.id, kind);
      } catch (err) {
        await auth.deleteToken(minted.id).catch(() => null);
        throw err;
      }
      console.log(
        `已注册客户端：${row.name}（${kind === "read" ? "阅读客户端" : "推送客户端"}）  id=${row.id}\n令牌（仅显示这一次）：\n\n  ${minted.token}\n`,
      );
      return 0;
    }
    if (action === "rename") {
      const { positional } = parseCommandArgs(rest);
      const [key, name] = positional;
      if (!key || !name) {
        console.error("错误：用法 feeddrop client rename <key> <name>");
        return 2;
      }
      const row = await renameClient(db, key, name);
      console.log(`已改名：${row.id} -> ${row.name}`);
      return 0;
    }
    if (action === "delete") {
      const { positional } = parseCommandArgs(rest);
      const key = positional[0];
      if (!key) {
        console.error("错误：缺少客户端");
        return 2;
      }
      const row = await deleteClient(db, key);
      if (row.token_id) await auth.deleteToken(row.token_id);
      console.log(`已删除客户端：${row.name}（${row.id}）`);
      return 0;
    }
    console.error(`错误：未知 client 操作 ${action || ""}`);
    return 2;
  } catch (err) {
    if (err instanceof PushError || err instanceof AuthError) {
      console.error(`错误：${err.message}`);
      return 2;
    }
    throw err;
  }
}

async function cmdFeed(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  const { config, db } = openDbForRoot(root);
  try {
    if (action === "list") {
      const rows = await feedsPublic(db, config.site, config.site.baseUrl);
      if (!rows.length) {
        console.log("还没有 feed");
        return 0;
      }
      for (const f of rows) {
        const flag = `${f.disabled ? " [停用]" : ""}${f.showcase ? " [showcase]" : ""}`;
        console.log(`${f.id}  ${f.name}${flag}  entries=${f.entries}  feed=${f.feed}`);
      }
      return 0;
    }
    if (action === "add") {
      const { positional, flags } = parseCommandArgs(rest, ["client"], ["showcase"]);
      const name = positional[0];
      if (!name) {
        console.error("错误：缺少 feed 名称");
        return 2;
      }
      let cid = "";
      if (typeof flags.client === "string" && flags.client) {
        cid = (await resolveClient(db, flags.client)).id;
      }
      const showcase = Boolean(flags.showcase);
      const createdRes = await createFeed(db, name, cid, showcase);
      let row = createdRes.row;
      const created = createdRes.created;
      if (showcase && !row.showcase) {
        row = await updateFeed(db, row.id, { showcase: true });
      }
      console.log(`${created ? "已创建" : "已存在"}：${row.name}  id=${row.id}  feed=${feedPath(row.id)}${row.showcase ? "  [showcase]" : ""}`);
      return 0;
    }
    if (action === "showcase") {
      const { positional } = parseCommandArgs(rest);
      const key = positional[0];
      const mode = (positional[1] || "on").toLowerCase();
      if (!key) {
        console.error("错误：缺少 feed");
        return 2;
      }
      if (!["on", "off", "enable", "disable", "true", "false", "1", "0"].includes(mode)) {
        console.error("错误：用法 feeddrop feed showcase <key> [on|off]");
        return 2;
      }
      const on = ["on", "enable", "true", "1"].includes(mode);
      const row = await updateFeed(db, key, { showcase: on });
      console.log(`${on ? "已设为 showcase" : "已取消 showcase"}：${row.name}（${row.id}）`);
      return 0;
    }
    if (action === "disable" || action === "enable") {
      const { positional } = parseCommandArgs(rest);
      const key = positional[0];
      if (!key) {
        console.error("错误：缺少 feed");
        return 2;
      }
      const row = await updateFeed(db, key, { disabled: action === "disable" });
      console.log(`${action === "disable" ? "已停用" : "已启用"}：${row.name}（${row.id}）`);
      return 0;
    }
    if (action === "delete") {
      const { positional } = parseCommandArgs(rest);
      const key = positional[0];
      if (!key) {
        console.error("错误：缺少 feed");
        return 2;
      }
      await deleteFeed(db, key);
      console.log(`已删除：${key}（历史日志保留）`);
      return 0;
    }
    if (action === "status") {
      const { positional } = parseCommandArgs(rest);
      const key = positional[0];
      if (!key) {
        console.error("错误：缺少 feed");
        return 2;
      }
      const row = await resolveFeed(db, key);
      console.log(JSON.stringify(await ingestStatus(row.id, db), null, 1));
      return 0;
    }
    console.error(`错误：未知 feed 操作 ${action || ""}`);
    return 2;
  } catch (err) {
    if (err instanceof PushError) {
      console.error(`错误：${err.message}`);
      return 2;
    }
    throw err;
  }
}

async function cmdIngest(root: string, args: string[]): Promise<number> {
  const { positional, flags } = parseCommandArgs(args, ["file", "now"], ["drain"]);
  const sourceArg = positional[0];
  if (!sourceArg) {
    console.error("错误：缺少 source_id");
    return 2;
  }
  const { config, db } = openDbForRoot(root);
  const nowArg = typeof flags.now === "string" ? flags.now : "";
  const now = nowArg ? parseTime(nowArg, Date.now()) : new Date();
  let sourceId = sourceArg;
  try {
    sourceId = (await resolveFeed(db, sourceArg)).id;
  } catch {
    // Keep the raw source id like the Python CLI does.
  }
  try {
    let rep;
    if (flags.drain) {
      const spool = new NodeSpool(db, config.inboxDir);
      rep = await spool.drainSource(sourceId, now);
    } else {
      const text =
        typeof flags.file === "string" && flags.file
          ? readFileSync(flags.file, "utf8")
          : await readStdin();
      rep = await accept(sourceId, text, db, { now });
    }
    console.log(JSON.stringify(rep, null, 1));
    return rep.rejected.length ? 2 : 0;
  } catch (err) {
    if (err instanceof IngestError) {
      console.error(`拒收：${err.message}`);
      return 2;
    }
    throw err;
  }
}

async function cmdDemo(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  if (action !== "cleanup") {
    console.error(`错误：未知 demo 操作 ${action || ""}（可用：cleanup）`);
    return 2;
  }
  const { flags } = parseCommandArgs(rest, [], ["yes"]);
  if (!flags.yes) {
    console.error("错误：demo cleanup 会硬删除所有非 showcase 的客户端/令牌/feed/条目/缓存，请加 --yes 确认");
    return 2;
  }
  const { db } = openDbForRoot(root);
  const report = await cleanupDemoData(db);
  console.log(JSON.stringify(report, null, 1));
  return 0;
}

async function cmdDb(root: string, args: string[]): Promise<number> {
  const action = args[0];
  const rest = args.slice(1);
  if (action !== "backup") {
    console.error(`错误：未知 db 操作 ${action || ""}（可用：backup）`);
    return 2;
  }
  const { positional } = parseCommandArgs(rest);
  const destArg = positional[0];
  if (!destArg) {
    console.error("错误：用法 feeddrop db backup <dest.sqlite>");
    return 2;
  }
  const dest = resolve(destArg);
  if (existsSync(dest)) {
    console.error(`错误：目标文件已存在：${dest}`);
    return 2;
  }
  mkdirSync(dirname(dest), { recursive: true });
  const { db } = openDbForRoot(root);
  db.vacuumInto(dest);
  console.log(`已备份到 ${dest}`);
  return 0;
}

async function cmdBootstrapSql(args: string[]): Promise<number> {
  const { positional, flags } = parseCommandArgs(args, ["user", "name", "password"]);
  void positional;
  const name = String(flags.user || flags.name || "").trim();
  let password = typeof flags.password === "string" ? flags.password : "";
  if (!name) {
    console.error("错误：缺少 --user");
    return 2;
  }
  if (!password) {
    password = await promptHidden("设置口令（至少 8 位）：");
    const again = await promptHidden("再输一遍：");
    if (password !== again) {
      console.error("两次输入不一致");
      return 2;
    }
  }
  if (password.length < 8) {
    console.error("错误：口令至少 8 位");
    return 2;
  }
  const salt = randomHex(16);
  const hash = await pbkdf2Hex(password, salt);
  const created = nowIsoSeconds();
  const secret = randomHex(32);
  console.log(
    `INSERT OR IGNORE INTO meta (key, value) VALUES ('session_secret', ${sqlQuote(secret)});\n` +
      `INSERT INTO users (id, name, salt, hash, created) VALUES (1, ${sqlQuote(name)}, ${sqlQuote(salt)}, ${sqlQuote(hash)}, ${sqlQuote(created)})\n` +
      "ON CONFLICT(id) DO UPDATE SET name = excluded.name, salt = excluded.salt, hash = excluded.hash, created = excluded.created;",
  );
  return 0;
}

async function main(argv: string[]): Promise<number> {
  let root = "";
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) break;
    if (arg === "--root") {
      const val = argv[i + 1];
      if (val === undefined) {
        console.error("错误：--root 缺少目录");
        return 2;
      }
      root = val;
      i++;
      continue;
    }
    if (arg.startsWith("--root=")) {
      root = arg.slice("--root=".length);
      continue;
    }
    args.push(arg);
  }
  const cmd = args[0];
  const rest = args.slice(1);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return 0;
  }
  try {
    switch (cmd) {
      case "serve":
        return await cmdServe(root, rest);
      case "user":
        return await cmdUser(root, rest);
      case "token":
        return await cmdToken(root, rest);
      case "client":
        return await cmdClient(root, rest);
      case "feed":
        return await cmdFeed(root, rest);
      case "ingest":
        return await cmdIngest(root, rest);
      case "demo":
        return await cmdDemo(root, rest);
      case "db":
        return await cmdDb(root, rest);
      case "bootstrap-sql":
        return await cmdBootstrapSql(rest);
      default:
        console.error(`错误：未知命令 ${cmd}`);
        console.error(USAGE);
        return 2;
    }
  } catch (err) {
    console.error(`错误：${(err as Error).message}`);
    return 2;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch((err) => {
    console.error(`错误：${(err as Error).stack || (err as Error).message}`);
    process.exitCode = 1;
  });
