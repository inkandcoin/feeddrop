/** Shared Hono application: routing, auth gates, APIs, feeds, previews. */

import { Hono } from "hono";
import type { Context } from "hono";
import {
  Auth,
  AuthError,
  NOUSER_MSG,
  SESSION_COOKIE,
  SESSION_DAYS,
  Throttle,
} from "./auth.ts";
import { composeEntry, htmlPage } from "./emit.ts";
import { IngestError, accept, status as ingestStatus } from "./ingest.ts";
import {
  FEED_LIMIT,
  PushError,
  clientByToken,
  clientsPublic,
  createFeed,
  deleteClient,
  deleteFeed,
  feedByChannel,
  feedEntries,
  feedEntryByKey,
  feedsPublic as publicFeeds,
  getFeedPayload,
  ingestUrl,
  feedUrl,
  withToken,
  refreshFeedCaches,
  registerClient,
  renameClient,
  resolveFeed,
  touch,
  updateFeed,
} from "./pushfeed.ts";
import { clientPageHtml, noUserPageHtml, showcasePageHtml } from "./templates.ts";
import type { AssetLoader, ClientKind, Db, FeedRow, Runtime, SiteConfig, SpoolService, TokenKind, TokenRow } from "./types.ts";

export const MAX_BODY = 16 * 1024 * 1024;
export const PUSH_PAGE_LIMIT = 500;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

export interface AppDeps {
  db: Db;
  site: SiteConfig;
  runtime: Runtime;
  assets: AssetLoader;
  spool?: SpoolService;
  sessionSecret?: string;
  bootstrap?: { user?: string; password?: string };
  quiet?: boolean;
  noUserMessage?: string;
  demoMode?: boolean;
}

interface Caller {
  kind: "admin" | "client";
  id: string;
  role: "admin" | "read" | "push";
}

interface GateOk {
  ok: true;
  who: string;
  token: TokenRow | null;
  rawToken: string;
  caller: Caller;
  admin: boolean;
}

interface GateDeny {
  ok: false;
  response: Response;
}

type GateResult = GateOk | GateDeny;

function pathname(c: Context): string {
  return new URL(c.req.url).pathname;
}

function json(c: Context, obj: unknown, status = 200, headers: Record<string, string> = {}): Response {
  void c;
  const h = new Headers();
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function htmlResponse(body: string, status = 200, headers: Record<string, string> = {}): Response {
  const h = new Headers();
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(body, { status, headers: h });
}

function cookieValue(c: Context, name: string): string {
  const raw = c.req.header("cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return "";
}

function extractToken(c: Context): string {
  const hdr = c.req.header("authorization") || "";
  if (hdr.toLowerCase().startsWith("bearer ")) return hdr.slice(7).trim();
  try {
    return (new URL(c.req.url).searchParams.get("token") || "").trim();
  } catch {
    return "";
  }
}

function cookieFlags(c: Context, runtime: Runtime): string {
  return "; HttpOnly; SameSite=Lax" + (runtime.cookieSecure(c) ? "; Secure" : "");
}

function sessionCookie(c: Context, runtime: Runtime, value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}${cookieFlags(c, runtime)}`;
}

function quotePath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pyStr(value: unknown): string {
  if (value === null || value === undefined || value === false || value === 0) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function prefLang(c: Context): string {
  const hdr = (c.req.header("accept-language") || "").toLowerCase();
  return hdr.startsWith("en") && !(hdr.split(",")[0] ?? "").includes("zh") ? "en" : "zh-CN";
}

async function readRawBody(
  c: Context,
): Promise<{ ok: true; text: string } | { ok: false; response: Response }> {
  const clHeader = c.req.header("content-length");
  if (clHeader !== undefined) {
    const trimmed = clHeader.trim();
    if (!/^\d+$/.test(trimmed)) return { ok: false, response: json(c, { error: "bad Content-Length" }, 400) };
    const n = Number(trimmed);
    if (n < 0 || n > MAX_BODY) {
      return {
        ok: false,
        response: json(c, { error: `请求体过大（上限 ${MAX_BODY} 字节）` }, 413),
      };
    }
  }
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (buf.byteLength > MAX_BODY) {
    return { ok: false, response: json(c, { error: `请求体过大（上限 ${MAX_BODY} 字节）` }, 413) };
  }
  return { ok: true, text: new TextDecoder().decode(buf) };
}

async function readJsonObject(
  c: Context,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const raw = await readRawBody(c);
  if (!raw.ok) return raw;
  let parsed: unknown = {};
  if (raw.text.trim()) {
    try {
      parsed = JSON.parse(raw.text);
    } catch {
      return { ok: false, response: json(c, { error: "bad json" }, 400) };
    }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, response: json(c, { error: "JSON 体必须是对象" }, 400) };
  }
  return { ok: true, body: parsed };
}

export function createApp(deps: AppDeps): Hono {
  const { db, site, runtime, assets } = deps;
  const sessionSecret = deps.sessionSecret || "";
  const noUserMessage = deps.noUserMessage || NOUSER_MSG;
  const demoMode = Boolean(deps.demoMode);
  const app = new Hono();
  const throttle = new Throttle();
  let bootstrapPromise: Promise<void> | null = null;

  const authOf = () => new Auth(db, sessionSecret);

  async function gate(
    c: Context,
    mode: "machine" | "console",
  ): Promise<GateResult> {
    const path = pathname(c);
    const auth = authOf();
    const user = await auth.getUser();
    if (!user) {
      if (runtime.isLoopback(c)) {
        const token = null;
        return {
          ok: true,
          who: "open-local",
          token,
          rawToken: "",
          caller: { kind: "admin", id: "", role: "admin" },
          admin: true,
        };
      }
      if (path.startsWith("/api/") || path.startsWith("/u/")) {
        return {
          ok: false,
          response: json(c, { error: noUserMessage, reason: "no-user" }, 403),
        };
      }
      return {
        ok: false,
        response: htmlResponse(noUserPageHtml(noUserMessage), 403),
      };
    }

    const makeOk = async (
      who: string,
      token: TokenRow | null,
      rawToken = "",
    ): Promise<GateOk> => {
      let caller: Caller = { kind: "admin", id: "", role: "admin" };
      let admin = true;
      if (token) {
        const cl = await clientByToken(db, token.id);
        if (cl) {
          const role = cl.kind === "read" ? "read" : "push";
          caller = { kind: "client", id: cl.id, role };
          admin = false;
        } else if (token.kind === "read") {
          caller = { kind: "client", id: "", role: "read" };
          admin = false;
        } else {
          caller = { kind: "admin", id: "", role: "admin" };
        }
      }
      return { ok: true, who, token, rawToken, caller, admin };
    };

    if (mode === "machine") {
      const raw = extractToken(c);
      const tok = await auth.checkToken(raw);
      if (tok) return makeOk(`token:${tok.id}`, tok, raw);
      const sess = await auth.checkSession(cookieValue(c, SESSION_COOKIE));
      if (sess) return makeOk("cookie", null);
      if (runtime.isLoopback(c)) return makeOk("local", null);
    } else {
      const sess = await auth.checkSession(cookieValue(c, SESSION_COOKIE));
      if (sess) return makeOk("cookie", null);
      const raw = extractToken(c);
      const tok = await auth.checkToken(raw);
      if (tok) return makeOk(`token:${tok.id}`, tok, raw);
    }

    if (path.startsWith("/api/") || path.startsWith("/u/")) {
      return {
        ok: false,
        response: json(c, { error: "未登录", login: "/login" }, 401),
      };
    }
    const next = path === "/" ? "/" : path;
    return {
      ok: false,
      response: new Response(null, {
        status: 303,
        headers: { Location: `/login?next=${quotePath(next)}` },
      }),
    };
  }

  async function serveAsset(
    c: Context,
    path: string,
    contentType?: string,
  ): Promise<Response> {
    const res = await assets(path, c.req.raw);
    if (!res) return json(c, { error: `缺少 ${path.replace(/^\//, "")}` }, 404);
    const ext = path.includes(".") ? path.slice(path.lastIndexOf(".")) : "";
    const headers = new Headers();
    headers.set("Content-Type", contentType || res.headers.get("content-type") || MIME[ext] || "application/octet-stream");
    headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: 200, headers });
  }

  function ensureAdmin(c: Context, g: GateOk): Response | null {
    if (!g.admin) {
      const msg =
        g.caller.role === "read"
          ? "阅读令牌只读，不能访问管理后台"
          : "这个令牌只属于推送客户端，不能管理后台";
      return json(c, { error: msg }, 403);
    }
    return null;
  }

  function denyPushRead(c: Context, g: GateOk): Response | null {
    if (g.caller.role === "push") {
      return json(c, { error: "推送客户端令牌不能读取订阅，请使用阅读客户端或阅读令牌" }, 403);
    }
    return null;
  }

  async function defaultReadToken(): Promise<string> {
    const row = await db.first<{ secret: string }>(
      "SELECT secret FROM tokens WHERE revoked = 0 AND kind = 'read' AND secret <> '' ORDER BY rowid ASC LIMIT 1",
    );
    return row?.secret || "";
  }

  async function defaultAdminToken(): Promise<string> {
    const row = await db.first<{ secret: string }>(
      "SELECT secret FROM tokens WHERE revoked = 0 AND kind = 'admin' AND secret <> '' ORDER BY rowid ASC LIMIT 1",
    );
    return row?.secret || "";
  }

  async function pushTokenSecrets(): Promise<Record<string, string>> {
    const rows = await db.all<{ cid: string; secret: string }>(
      `SELECT c.id AS cid, t.secret AS secret
       FROM clients c JOIN tokens t ON t.id = c.token_id
       WHERE c.kind = 'push' AND t.revoked = 0 AND t.secret <> '' ORDER BY c.rowid ASC`,
    );
    const out: Record<string, string> = {};
    for (const r of rows) out[r.cid] = r.secret;
    return out;
  }

  async function urlTokensFor(
    caller: Caller,
    rawToken: string,
  ): Promise<{
    readToken?: string;
    ingestToken?: string;
    ingestTokens?: Record<string, string>;
    adminIngestToken?: string;
  }> {
    if (caller.role === "read") return { readToken: rawToken };
    if (caller.role === "push") {
      return {
        ingestToken: rawToken,
        ingestTokens: caller.id && rawToken ? { [caller.id]: rawToken } : undefined,
      };
    }
    const readToken = rawToken || (await defaultReadToken()) || (await defaultAdminToken());
    const adminIngestToken = rawToken || (await defaultAdminToken());
    const ingestTokens = rawToken ? undefined : await pushTokenSecrets();
    return { readToken, ingestToken: rawToken, ingestTokens, adminIngestToken };
  }

  async function showcaseResponse(c: Context): Promise<Response> {
    const base = site.baseUrl || runtime.origin(c);
    const feeds = (await publicFeeds(db, site, base, null))
      .filter((f) => f.showcase)
      .sort((a, b) => (a.created || "").localeCompare(b.created || ""));
    const page = showcasePageHtml(feeds, prefLang(c));
    return htmlResponse(page, 200, {
      "Content-Security-Policy":
        "default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });
  }

  function entryPageResponse(
    res: { feed: FeedRow; entry: import("./types.ts").Entry },
    lang: string,
  ): Response {
    const recs = [composeEntry(res.entry)];
    const date = res.entry.published.slice(0, 10);
    const page = htmlPage(res.feed.name, `FeedDrop · ${date}`, recs, lang);
    return htmlResponse(page, 200, {
      "Content-Security-Policy":
        "default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });
  }

  async function buildFeedsJson(
    caller: Caller,
    rawToken = "",
  ): Promise<Record<string, unknown>> {
    const own = caller.role === "push" ? caller.id : null;
    const base = site.baseUrl || "";
    const tok = await urlTokensFor(caller, rawToken);
    const rows = (await publicFeeds(db, site, base, own, tok)).map((r) => ({
      ...r,
      client_name: "",
    }));
    const names = new Map((await clientsPublic(db)).map((cl) => [cl.id, cl.name]));
    for (const r of rows) r.client_name = names.get(r.client) || "";
    const clients = caller.role === "admin" ? await clientsPublic(db) : [];
    return {
      feeds: rows,
      clients,
      counts: {
        feeds: rows.length,
        disabled: rows.filter((r) => r.disabled).length,
        clients: clients.length,
      },
      feed_limit: FEED_LIMIT,
      site: { base_url: site.baseUrl, source: site.source },
    };
  }

  async function publicTokens() {
    const byToken = new Map((await clientsPublic(db)).map((c) => [c.token_id, c.kind]));
    return (await authOf().tokens()).map((t) => ({
      id: t.id,
      label: t.label ?? "",
      kind: byToken.get(t.id) ?? t.kind ?? "admin",
      created: t.created ?? null,
      last_used: t.last_used ?? null,
    }));
  }

  async function buildSettingsJson(): Promise<Record<string, unknown>> {
    const auth = authOf();
    const user = await auth.getUser();
    const spool = deps.spool ? await deps.spool.list() : [];
    const daysRow = await db.first<{ n: number }>(
      "SELECT COUNT(DISTINCT fetched_day) AS n FROM entries",
    );
    const fileBytes = db.fileSizeBytes ? db.fileSizeBytes() : null;
    const bodyBytes =
      fileBytes === null
        ? Number(
            (
              await db.first<{ n: number }>(
                "SELECT COALESCE(SUM(LENGTH(body)), 0) AS n FROM latest_entries",
              )
            )?.n ?? 0,
          )
        : fileBytes;
    const clientsCount = Number((await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM clients"))?.n ?? 0);
    const feedsCount = Number((await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM feeds"))?.n ?? 0);
    return {
      user: user ? user.name : null,
      auth_enabled: Boolean(user),
      tokens: await publicTokens(),
      spool,
      data: {
        log_days: Number(daysRow?.n ?? 0),
        log_mb: Math.round(bodyBytes / 1e5) / 10,
        inbox_files: spool.reduce((sum, s) => sum + s.files, 0),
      },
      counts: { clients: clientsCount, feeds: feedsCount },
      site: { base_url: site.baseUrl, source: site.source, problem: site.problem },
    };
  }

  // ---------------------------------------------------------------- middleware
  app.use("*", async (c, next) => {
    const path = pathname(c);
    const start = runtime.logRequests && !deps.quiet ? Date.now() : 0;
    if (deps.bootstrap && !bootstrapPromise) {
      bootstrapPromise = authOf().ensureBootstrap(deps.bootstrap.user, deps.bootstrap.password);
    }
    if (bootstrapPromise) await bootstrapPromise;
    await next();
    if (path.startsWith("/api/ingest")) {
      const res = c.res;
      try {
        res.headers.set("Access-Control-Allow-Origin", "*");
        res.headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.headers.set("Access-Control-Max-Age", "600");
      } catch {
        const headers = new Headers(res.headers);
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
        headers.set("Access-Control-Max-Age", "600");
        c.res = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
      }
    }
    if (start) {
      const ms = Date.now() - start;
      console.error(`[http] ${runtime.clientIp(c)} - ${c.req.method} ${path} ${c.res.status} ${ms}ms`);
    }
  });

  app.onError((err, c) => {
    return json(c, { error: `${err.name}: ${err.message}` }, 500);
  });

  app.notFound((c) => json(c, { error: "not found" }, 404));

  app.options("*", (c) => {
    const headers: Record<string, string> = {};
    if (pathname(c).startsWith("/api/ingest")) {
      headers["Access-Control-Allow-Origin"] = "*";
      headers["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
      headers["Access-Control-Max-Age"] = "600";
    }
    return new Response(null, { status: 204, headers });
  });

  // ---------------------------------------------------------------- public pages/assets
  app.get("/healthz", (c) => json(c, { ok: true }));

  app.get("/login", (c) => serveAsset(c, "/login.html", MIME[".html"]));

  app.get("/logout", (c) => {
    return new Response(null, {
      status: 303,
      headers: {
        "Set-Cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0${cookieFlags(c, runtime)}`,
        Location: "/login",
      },
    });
  });

  for (const p of ["/base.css", "/ui.js", "/i18n.js", "/favicon.svg"]) {
    const ext = p.slice(p.lastIndexOf("."));
    app.get(p, (c) => serveAsset(c, p, MIME[ext]));
  }

  // ---------------------------------------------------------------- public showcase / gated pages
  const serveAdminIndex = async (c: Context) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    return serveAsset(c, "/index.html", MIME[".html"]);
  };
  app.get("/", async (c) => {
    if (demoMode) return showcaseResponse(c);
    return serveAdminIndex(c);
  });
  app.get("/demo", (c) => showcaseResponse(c));
  app.get("/admin", serveAdminIndex);
  app.get("/admin/", serveAdminIndex);
  app.get("/index.html", serveAdminIndex);
  app.get("/settings", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    return serveAsset(c, "/settings.html", MIME[".html"]);
  });
  app.get("/settings.html", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    return serveAsset(c, "/settings.html", MIME[".html"]);
  });

  // ---------------------------------------------------------------- login API
  app.post("/api/login", async (c) => {
    const auth = authOf();
    if (!(await auth.isEnabled())) {
      return json(c, { error: noUserMessage }, 403);
    }
    const ip = runtime.clientIp(c);
    const wait = throttle.blocked(ip);
    if (wait) return json(c, { error: `失败次数过多，请 ${wait} 秒后再试` }, 429);
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const name = pyStr(body.user || body.name || "");
    const pw = pyStr(body.password || "");
    if (!(await auth.verifyPassword(name, pw))) {
      throttle.fail(ip);
      return json(c, { error: "用户名或口令不对" }, 401);
    }
    throttle.clear(ip);
    const sess = await auth.newSession();
    const user = await auth.getUser();
    return json(
      c,
      { ok: true, user: user?.name || "" },
      200,
      { "Set-Cookie": sessionCookie(c, runtime, sess, SESSION_DAYS * 86400) },
    );
  });

  // ---------------------------------------------------------------- settings / clients / auth APIs
  app.get("/api/settings", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    return json(c, await buildSettingsJson());
  });

  app.get("/api/clients", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    return json(c, { clients: await clientsPublic(db) });
  });

  app.post("/api/clients", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    try {
      if (body.delete) {
        const row = await deleteClient(db, pyStr(body.id || body.name || ""));
        if (row.token_id) {
          const deleted = await authOf().deleteToken(row.token_id);
          if (deleted) {
            console.error(`[auth] 随客户端删除令牌 ${deleted.id}（${deleted.label || ""}）`);
          }
        }
        return json(c, { ok: true, ...(await buildFeedsJson(g.caller, g.rawToken)) });
      }
      if (body.id) {
        const row = await renameClient(db, pyStr(body.id), pyStr(body.name ?? ""));
        return json(c, {
          ok: true,
          client: row,
          ...(await buildFeedsJson(g.caller, g.rawToken)),
        });
      }
      const name = pyStr(body.name ?? "").trim();
      if (!name) {
        return json(c, { error: "客户端要有名字（比如「Mac 采集器」）" }, 400);
      }
      const rawKind = pyStr(body.kind || body.type || "push").trim().toLowerCase();
      if (rawKind !== "push" && rawKind !== "read") {
        return json(c, { error: "客户端类型只能是 push（推送）或 read（阅读）" }, 400);
      }
      const clientKind: ClientKind = rawKind === "read" ? "read" : "push";
      const auth = authOf();
      if (!(await auth.isEnabled())) {
        return json(c, { error: "先建一个用户（设置 → 用户），才有令牌可发" }, 400);
      }
      const minted = await auth.addToken(`客户端：${name}`, clientKind);
      let row;
      try {
        row = await registerClient(db, name, minted.id, clientKind);
      } catch (err) {
        await auth.deleteToken(minted.id).catch(() => null);
        throw err;
      }
      return json(c, {
        ok: true,
        client: row,
        token: minted.token,
        token_id: minted.id,
        ...(await buildFeedsJson(g.caller, g.rawToken)),
      });
    } catch (err) {
      if (err instanceof PushError || err instanceof AuthError) {
        return json(c, { error: err.message }, 400);
      }
      throw err;
    }
  });

  app.post("/api/auth/user", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const auth = authOf();
    const name = pyStr(body.name || body.user || "").trim();
    const pw = pyStr(body.password || "");
    try {
      if (!(await auth.isEnabled())) {
        await auth.setUser(name, pw);
      } else {
        await auth.renameUser(name);
      }
    } catch (err) {
      if (err instanceof AuthError) return json(c, { error: err.message }, 400);
      throw err;
    }
    const sess = await auth.newSession();
    const user = await auth.getUser();
    return json(
      c,
      { ok: true, user: user?.name || "" },
      200,
      { "Set-Cookie": sessionCookie(c, runtime, sess, SESSION_DAYS * 86400) },
    );
  });

  app.post("/api/auth/password", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    try {
      await authOf().setPassword(pyStr(body.password || ""));
    } catch (err) {
      if (err instanceof AuthError) return json(c, { error: err.message }, 400);
      throw err;
    }
    return json(c, { ok: true, note: "口令已改（已登录的会话不会掉线）" });
  });

  app.post("/api/auth/tokens", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const auth = authOf();
    try {
      if (body.delete || body.revoke) {
        const tid = pyStr(body.id || body.delete || body.revoke || "");
        const deleted = await auth.deleteToken(tid);
        if (!deleted) return json(c, { error: `没有这个令牌：${tid}` }, 404);
        console.error(`[auth] 删除令牌 ${deleted.id}（${deleted.label || "未命名"}）`);
        return json(c, { ok: true, tokens: await publicTokens() });
      }
      if (body.id) {
        const tok = await auth.renameToken(pyStr(body.id), pyStr(body.label ?? ""));
        return json(c, { ok: true, token: tok, tokens: await publicTokens() });
      }
      const rawKind = pyStr(body.kind ?? "").trim().toLowerCase();
      if (rawKind && rawKind !== "admin" && rawKind !== "read") {
        return json(c, { error: "访问令牌类型只能是 read（阅读）或 admin（管理）" }, 400);
      }
      const tokenKind: TokenKind = rawKind === "admin" ? "admin" : "read";
      const minted = await auth.addToken(pyStr(body.label ?? ""), tokenKind);
      return json(c, {
        ok: true,
        id: minted.id,
        token: minted.token,
        kind: minted.kind,
        tokens: await publicTokens(),
      });
    } catch (err) {
      if (err instanceof AuthError) return json(c, { error: err.message }, 400);
      throw err;
    }
  });

  app.post("/api/drain", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    if (!deps.spool) {
      return json(
        c,
        { error: "本地收件箱（data/inbox）只在 Node 部署可用；Workers 请使用 HTTP /api/ingest" },
        501,
      );
    }
    return json(c, await deps.spool.drainAll());
  });

  // ---------------------------------------------------------------- feeds API
  app.get("/api/feeds", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    return json(c, await buildFeedsJson(g.caller, g.rawToken));
  });

  app.post("/api/feeds", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    if (g.caller.role === "read") {
      return json(c, { error: "阅读令牌只读，不能修改 feed" }, 403);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const kind = g.caller.kind;
    const cid = g.caller.id;
    const ownFeed = (row: FeedRow) => {
      if (kind === "client" && (row.client || "") !== cid) {
        throw new PushError("这个 feed 不归你管");
      }
    };
    try {
      if (body.delete) {
        const row = await resolveFeed(db, pyStr(body.id || body.name || ""));
        ownFeed(row);
        await deleteFeed(db, row.id);
        return json(c, { ok: true, ...(await buildFeedsJson(g.caller, g.rawToken)) });
      }
      if (body.id) {
        const row = await resolveFeed(db, pyStr(body.id));
        ownFeed(row);
        const fields: { name?: string; disabled?: boolean; showcase?: boolean } = {};
        if ("name" in body) fields.name = pyStr(body.name);
        if ("disabled" in body) fields.disabled = Boolean(body.disabled);
        if ("showcase" in body) {
          if (!g.admin) {
            return json(c, { error: "只有管理员可以修改 showcase 标记" }, 403);
          }
          fields.showcase = Boolean(body.showcase);
        }
        const updated = await updateFeed(db, row.id, fields);
        return json(c, { ok: true, feed: updated, ...(await buildFeedsJson(g.caller, g.rawToken)) });
      }
      if (body.showcase && !g.admin) {
        return json(c, { error: "只有管理员可以创建 showcase feed" }, 403);
      }
      const { row, created } = await createFeed(
        db,
        pyStr(body.name ?? ""),
        kind === "client" ? cid : "",
        g.admin && Boolean(body.showcase),
      );
      const tok = await urlTokensFor(g.caller, g.rawToken);
      const ownerIngest = row.client
        ? tok.ingestTokens?.[row.client] || ""
        : tok.adminIngestToken || "";
      const ingestTok = ownerIngest || tok.ingestToken || "";
      return json(c, {
        ok: true,
        created,
        feed: {
          id: row.id,
          name: row.name,
          ingest: withToken(ingestUrl(row, site.baseUrl), ingestTok),
          feed: withToken(feedUrl(row, site.baseUrl, ".atom"), tok.readToken),
          json: withToken(feedUrl(row, site.baseUrl, ".json"), tok.readToken),
        },
        ...(await buildFeedsJson(g.caller, g.rawToken)),
      });
    } catch (err) {
      if (err instanceof PushError) return json(c, { error: err.message }, 400);
      throw err;
    }
  });

  // ---------------------------------------------------------------- ingest
  const ingestHandler = async (c: Context): Promise<Response> => {
    const g = await gate(c, "machine");
    if (!g.ok) return g.response;
    if (g.caller.role === "read") {
      return json(c, { error: "阅读令牌只读，不能推送内容" }, 403);
    }
    const p = pathname(c);
    const raw = await readRawBody(c);
    if (!raw.ok) return raw.response;
    const text = raw.text;
    if (!text.trim()) return json(c, { error: "空的请求体" }, 400);

    let parsedBody: unknown = null;
    let channel: unknown = "";
    try {
      parsedBody = JSON.parse(text);
      if (isPlainObject(parsedBody)) channel = parsedBody.channel;
    } catch {
      parsedBody = null;
      channel = "";
    }
    let payloadText = text;
    if (channel && isPlainObject(parsedBody)) {
      const { channel: _removed, ...rest } = parsedBody;
      void _removed;
      payloadText = JSON.stringify(rest);
    }
    try {
      const kind = g.caller.kind;
      const cid = g.caller.id;
      let row: FeedRow;
      const isBase = p.replace(/\/+$/, "") === "/api/ingest";
      if (!isBase) {
        const rawKey = p.slice("/api/ingest/".length).replace(/^\/+|\/+$/g, "");
        const key = decodeComponent(rawKey);
        row = await resolveFeed(db, key);
        if (kind === "client" && (row.client || "") !== cid) {
          throw new PushError("这个 feed 不归你管");
        }
      } else if (channel) {
        row = await feedByChannel(db, String(channel), kind === "client" ? cid : "");
      } else {
        return json(
          c,
          {
            error:
              "缺 feed：/api/ingest/<feed id>，或者 POST /api/ingest + JSON 里带 channel",
          },
          400,
        );
      }
      if (row.disabled) {
        return json(c, { error: `「${row.name}」已停用（首页可以重新启用）` }, 403);
      }
      const now = new Date();
      const rep = await accept(row.id, payloadText, db, { now });
      await touch(db, row.id, { last_push: isoSeconds(now) });
      if (rep.accepted + rep.updated > 0) {
        try {
          await refreshFeedCaches(db, site, row.id, site.baseUrl || runtime.origin(c));
        } catch (err) {
          console.warn(`[cache] refresh failed: ${(err as Error).message}`);
        }
      }
      return json(
        c,
        { ...rep, source: row.name, source_id: row.id },
        rep.rejected.length ? 207 : 200,
      );
    } catch (err) {
      if (err instanceof IngestError || err instanceof PushError) {
        return json(c, { error: err.message }, 400);
      }
      return json(
        c,
        { error: `${(err as Error).name}: ${(err as Error).message}` },
        500,
      );
    }
  };

  app.post("/api/ingest", ingestHandler);
  app.post("/api/ingest/*", ingestHandler);

  app.get("/api/ingest/*", async (c) => {
    const g = await gate(c, "machine");
    if (!g.ok) return g.response;
    if (g.caller.role === "read") {
      return json(c, { error: "阅读令牌只读，不能访问推送状态" }, 403);
    }
    const p = pathname(c);
    const sid = decodeComponent(p.slice("/api/ingest/".length).replace(/^\/+|\/+$/g, ""));
    if (!sid) return json(c, { error: "缺 source_id" }, 400);
    let row: FeedRow;
    try {
      row = await resolveFeed(db, sid);
    } catch (err) {
      if (err instanceof PushError) return json(c, { error: err.message }, 404);
      throw err;
    }
    if (g.caller.role === "push" && (row.client || "") !== (g.caller.id || "")) {
      return json(c, { error: "这个 feed 不归你管" }, 403);
    }
    return json(c, await ingestStatus(row.id, db));
  });

  // ---------------------------------------------------------------- client page / feed page / feeds output
  app.get("/client/*", async (c) => {
    const g = await gate(c, "console");
    if (!g.ok) return g.response;
    const denied = ensureAdmin(c, g);
    if (denied) return denied;
    const p = pathname(c);
    const cid = decodeComponent(p.slice("/client/".length).replace(/^\/+|\/+$/g, ""));
    const cl = (await clientsPublic(db)).find((x) => x.id === cid);
    if (!cl) return json(c, { error: `没有这个客户端 ${cid}` }, 404);
    const base = site.baseUrl || runtime.origin(c);
    const secret = cl.token_id ? await authOf().tokenSecret(cl.token_id) : "";
    let feeds;
    if (cl.kind === "read") {
      // Read clients can read every feed; URLs embed that client's own token.
      feeds = await publicFeeds(db, site, base, null, { readToken: secret });
    } else {
      const fallbackRead = await defaultReadToken();
      feeds = await publicFeeds(db, site, base, cid, {
        readToken: fallbackRead,
        ingestToken: secret,
      });
    }
    return htmlResponse(clientPageHtml(cl, feeds));
  });

  app.get("/feed/*", async (c) => {
    const p = pathname(c);
    const rawRest = p.slice("/feed/".length);
    const entryMatch = /^([^/]+)\/entry\/(.+?)\/?$/.exec(rawRest);
    if (entryMatch) {
      const fid = decodeComponent(entryMatch[1] ?? "");
      const key = decodeComponent(entryMatch[2] ?? "");
      let showcaseFeed = false;
      try {
        const row = await resolveFeed(db, fid);
        showcaseFeed = Number(row.showcase) === 1;
      } catch (err) {
        if (!(err instanceof PushError)) throw err;
      }
      if (!showcaseFeed) {
        const g = await gate(c, "console");
        if (!g.ok) return g.response;
        const denied = denyPushRead(c, g);
        if (denied) return denied;
      }
      try {
        const res = await feedEntryByKey(db, fid, key);
        return entryPageResponse(res, prefLang(c));
      } catch (err) {
        if (err instanceof PushError) return json(c, { error: err.message }, 404);
        throw err;
      }
    }
    const fid = decodeComponent(p.slice("/feed/".length).replace(/^\/+|\/+$/g, ""));
    let showcaseFeed = false;
    let feedRow: FeedRow | null = null;
    try {
      feedRow = await resolveFeed(db, fid);
      showcaseFeed = Number(feedRow.showcase) === 1;
    } catch (err) {
      if (!(err instanceof PushError)) throw err;
    }
    if (!showcaseFeed) {
      const g = await gate(c, "console");
      if (!g.ok) return g.response;
      const denied = denyPushRead(c, g);
      if (denied) return denied;
    }
    const dateParam = new URL(c.req.url).searchParams.get("date")?.trim();
    if (dateParam && feedRow) {
      const hit = await db.first<{ guid: string }>(
        `SELECT guid FROM latest_entries
         WHERE source = ? AND (guid = ? OR guid LIKE ? OR guid LIKE ?)
         ORDER BY fetched DESC LIMIT 1`,
        [feedRow.id, dateParam, `%-${dateParam}`, `%_${dateParam}`],
      );
      if (hit) {
        try {
          const res = await feedEntryByKey(db, feedRow.id, hit.guid);
          return entryPageResponse(res, prefLang(c));
        } catch (err) {
          if (!(err instanceof PushError)) throw err;
        }
      }
    }
    let title: string;
    let entries;
    try {
      const res = await feedEntries(db, fid, PUSH_PAGE_LIMIT);
      title = res.title;
      entries = res.entries;
    } catch (err) {
      if (err instanceof PushError) return json(c, { error: err.message }, 404);
      throw err;
    }
    const recs = entries.map(composeEntry);
    recs.sort((a, b) => (a.published < b.published ? 1 : a.published > b.published ? -1 : 0));
    const lang = prefLang(c);
    const sub =
      lang.startsWith("en")
        ? `FeedDrop · Latest ${recs.length} entries · Published verbatim`
        : `FeedDrop · 最近 ${recs.length} 条 · 原样发布，不做加工`;
    const page = htmlPage(title, sub, recs, lang);
    return htmlResponse(page, 200, {
      "Content-Security-Policy":
        "default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });
  });

  app.get("/u/*", async (c) => {
    const p = pathname(c);
    let format: "atom" | "json" | null = null;
    let suffix = "";
    if (p.endsWith(".atom")) {
      format = "atom";
      suffix = ".atom";
    } else if (p.endsWith(".json")) {
      format = "json";
      suffix = ".json";
    }
    if (!format) {
      const g = await gate(c, "machine");
      if (!g.ok) return g.response;
      return json(c, { error: "not found" }, 404);
    }
    const fid = decodeComponent(p.slice("/u/".length, p.length - suffix.length).replace(/^\/+|\/+$/g, ""));
    let showcaseFeed = false;
    if (fid !== "all") {
      try {
        const row = await resolveFeed(db, fid);
        showcaseFeed = Number(row.showcase) === 1;
      } catch (err) {
        if (!(err instanceof PushError)) throw err;
      }
    }
    let g: GateResult | null = null;
    if (!showcaseFeed) {
      g = await gate(c, "machine");
      if (!g.ok) return g.response;
      const denied = denyPushRead(c, g);
      if (denied) return denied;
    }
    const base = site.baseUrl || runtime.origin(c);
    let payload;
    try {
      payload = await getFeedPayload(db, site, fid, format, base);
    } catch (err) {
      if (err instanceof PushError) return json(c, { error: err.message }, 404);
      throw err;
    }
    const ifNoneMatch = c.req.header("if-none-match") || "";
    const matched =
      ifNoneMatch === "*" ||
      ifNoneMatch
        .split(",")
        .map((x) => x.trim())
        .includes(payload.etag);
    const extraHeaders: Record<string, string> = showcaseFeed
      ? { "X-Robots-Tag": "noindex, nofollow" }
      : {};
    if (matched) {
      return new Response(null, {
        status: 304,
        headers: { ETag: payload.etag, "Cache-Control": "private, max-age=60", ...extraHeaders },
      });
    }
    void g;
    return new Response(payload.body, {
      status: 200,
      headers: {
        "Content-Type": payload.contentType,
        ETag: payload.etag,
        "Cache-Control": "private, max-age=60",
        ...extraHeaders,
      },
    });
  });

  return app;
}
