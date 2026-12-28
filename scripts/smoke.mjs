#!/usr/bin/env node
/**
 * End-to-end HTTP smoke test for FeedDrop (works against Node or wrangler dev).
 *
 *   node scripts/smoke.mjs --base http://127.0.0.1:8790 --user admin --password '...'
 *
 * Requires an existing admin user (Node: feeddrop user set; Workers: bootstrap env/secret).
 */
const args = process.argv.slice(2);
function flag(name, fallback = "") {
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0 && args[idx + 1] !== undefined) return args[idx + 1];
  const pref = args.find((a) => a.startsWith(`--${name}=`));
  if (pref) return pref.slice(name.length + 3);
  return fallback;
}
const BASE = (flag("base", process.env.SMOKE_BASE || "http://127.0.0.1:8790")).replace(/\/+$/, "");
const USER = flag("user", process.env.SMOKE_USER || "admin");
const PASSWORD = flag("password", process.env.SMOKE_PASSWORD || "");
const TAG = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

if (!PASSWORD) {
  console.error("usage: node scripts/smoke.mjs --base <url> --user <name> --password <pw>");
  process.exit(2);
}

let passed = 0;
function ok(cond, label, extra = "") {
  if (!cond) {
    console.error(`FAIL: ${label}${extra ? ` :: ${extra}` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`ok ${passed} - ${label}`);
}

function cookieOf(res) {
  const sc = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()[0]
    : res.headers.get("set-cookie");
  if (!sc) return "";
  return sc.split(";", 1)[0];
}

async function req(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.raw !== undefined) {
    body = opts.raw;
  }
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || (body !== undefined ? "POST" : "GET"),
    headers,
    body,
    redirect: "manual",
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { res, text, data, status: res.status, headers: res.headers };
}

// 1. public health/login
let r = await req("/healthz");
ok(r.status === 200 && r.data?.ok === true, "GET /healthz");
r = await req("/login");
ok(r.status === 200 && r.text.includes("login-form"), "GET /login page");
r = await req("/base.css");
ok(r.status === 200 && (r.headers.get("content-type") || "").includes("text/css"), "static /base.css");
r = await req("/");
ok(
  (r.status === 303 && (r.headers.get("location") || "").startsWith("/login")) ||
    (r.status === 200 && r.text.includes("FeedDrop")),
  "unauthenticated / is login redirect or public showcase",
);
r = await req("/admin");
ok(r.status === 303 && (r.headers.get("location") || "").startsWith("/login"), "unauthenticated /admin redirects to login");
r = await req("/api/feeds");
ok(r.status === 401 && r.data?.login === "/login", "unauthenticated /api/feeds is 401 JSON");

// 2. login
r = await req("/api/login", { json: { user: USER, password: PASSWORD } });
ok(r.status === 200 && r.data?.ok === true && r.data?.user === USER, "POST /api/login");
const session = cookieOf(r.res);
ok(session.startsWith("fd_session="), "login sets fd_session cookie");
const S = { Cookie: session };

// 3. register client -> token -> client creates feed
r = await req("/api/clients", { headers: S, json: { name: `Smoke Mac ${TAG}` } });
ok(r.status === 200 && r.data?.token && r.data?.client?.id, "POST /api/clients issues token");
const clientId = r.data.client.id;
const clientName = r.data.client.name;
const token = r.data.token;
const T = { Authorization: `Bearer ${token}` };

r = await req("/api/feeds", { headers: T, json: { name: `Smoke Feed ${TAG}` } });
ok(r.status === 200 && r.data?.feed?.id, "POST /api/feeds with client token");
const feedId = r.data.feed.id;

// 4. CORS preflight + ingest (create + update same id + duplicate)
r = await req(`/api/ingest/${feedId}`, { method: "OPTIONS" });
ok(r.status === 204 && r.headers.get("access-control-allow-origin") === "*", "OPTIONS /api/ingest CORS");
r = await req(`/api/ingest/${feedId}`, {
  headers: T,
  json: {
    url: "https://example.com/smoke-1?utm_source=smoke",
    title: "Smoke 第一篇",
    body_html: "<p>v1 你好 FeedDrop</p>",
    published: "2026-11-08T10:00:00Z",
  },
});
ok(r.status === 200 && r.data?.accepted === 1, "ingest creates entry");
ok(r.headers.get("access-control-allow-origin") === "*", "ingest response has CORS header");
r = await req(`/api/ingest/${feedId}`, {
  headers: T,
  json: {
    url: "https://example.com/smoke-1",
    title: "Smoke 第一篇",
    body_html: "<p>v2 更新版本</p>",
    published: "2026-11-08T10:00:00Z",
  },
});
ok(r.status === 200 && r.data?.updated === 1, "ingest updates same (source,guid)");
r = await req(`/api/ingest/${feedId}`, {
  headers: T,
  json: {
    url: "https://example.com/smoke-1",
    title: "Smoke 第一篇",
    body_html: "<p>v2 更新版本</p>",
    published: "2026-11-08T10:00:00Z",
  },
});
ok(r.status === 200 && r.data?.duplicated === 1, "duplicate ingest counted");
r = await req(`/api/ingest/${feedId}`, {
  headers: T,
  json: { url: "not-a-url", text: "x" },
});
ok(r.status === 207 && r.data?.rejected?.length === 1, "partial rejection returns 207");

// channel idempotent create
r = await req("/api/ingest", {
  headers: T,
  json: { channel: `Smoke Channel ${TAG}`, url: "https://example.com/smoke-ch-1", text: "channel body" },
});
ok(r.status === 200 && r.data?.accepted === 1 && r.data?.source_id, "ingest by channel creates feed");
const channelFeedId = r.data.source_id;
r = await req("/api/ingest", {
  headers: T,
  json: { channel: `Smoke Channel ${TAG}`, url: "https://example.com/smoke-ch-2", text: "channel body 2" },
});
ok(r.status === 200 && r.data?.source_id === channelFeedId, "channel feed is idempotent");

// 5. feed outputs (token via query/header) + ETag 304
r = await req(`/u/${feedId}.atom?token=${encodeURIComponent(token)}`);
ok(r.status === 200 && (r.headers.get("content-type") || "").includes("application/atom+xml"), "GET atom feed");
ok(r.text.includes("Smoke 第一篇") && r.text.includes("v2 更新版本"), "atom contains updated content");
const etag = r.headers.get("etag");
ok(Boolean(etag), "atom has ETag");
r = await req(`/u/${feedId}.atom`, { headers: { ...T, "If-None-Match": etag } });
ok(r.status === 304, "atom conditional GET returns 304");

r = await req(`/u/${feedId}.json?token=${encodeURIComponent(token)}`);
ok(r.status === 200 && (r.headers.get("content-type") || "").includes("application/feed+json"), "GET json feed");
ok(r.data?.version === "https://jsonfeed.org/version/1.1" && r.data?.items?.length === 1, "json feed contract");
ok(r.data.items[0].url === "https://example.com/smoke-1", "json feed canonical URL");
ok(r.data.items[0].authors === undefined, "no author when omitted");

r = await req(`/u/all.atom?token=${encodeURIComponent(token)}`);
ok(r.status === 200 && r.text.includes("全部推送"), "GET /u/all.atom");

// 6. pages
r = await req(`/feed/${feedId}/`, { headers: S });
ok(r.status === 200 && r.text.includes("v2 更新版本"), "web preview /feed/<id>/");
ok(r.text.includes(`<h1>Smoke Feed ${TAG}</h1>`) && !r.text.includes("{title}"), "preview title populated");
ok((r.headers.get("content-security-policy") || "").includes("script-src 'none'"), "preview CSP header");
ok(r.headers.get("x-content-type-options") === "nosniff", "preview nosniff header");
r = await req(`/client/${clientId}/`, { headers: S });
ok(r.status === 200 && r.text.includes(clientName), "client page /client/<id>/");
r = await req(`/feed/${feedId}/`);
ok(r.status === 303, "preview without session redirects to login");

// 7. APIs scoping/admin
r = await req("/api/feeds", { headers: T });
ok(r.status === 200 && r.data?.feeds?.length === 2, "client sees own 2 feeds");
r = await req("/api/clients", { headers: T });
ok(r.status === 403, "client token cannot administer console APIs");
r = await req("/api/settings", { headers: S });
ok(r.status === 200 && r.data?.user === USER && r.data?.auth_enabled === true, "GET /api/settings");
r = await req(`/api/ingest/${feedId}`, { headers: T });
ok(r.status === 200 && r.data?.count === 1, "GET /api/ingest/<feed> status");

// 8. rename / disable / enable
r = await req("/api/feeds", { headers: S, json: { id: feedId, name: `Smoke Feed Renamed ${TAG}` } });
ok(r.status === 200 && r.data?.feed?.name === `Smoke Feed Renamed ${TAG}`, "rename feed");
r = await req(`/u/${feedId}.atom?token=${encodeURIComponent(token)}`);
ok(r.text.includes(`Smoke Feed Renamed ${TAG}`), "atom reflects renamed title");
r = await req("/api/feeds", { headers: S, json: { id: feedId, disabled: true } });
ok(r.status === 200, "disable feed");
r = await req(`/api/ingest/${feedId}`, {
  headers: T,
  json: { url: "https://example.com/smoke-disabled", text: "x" },
});
ok(r.status === 403, "disabled feed rejects ingest");
r = await req("/api/feeds", { headers: S, json: { id: feedId, disabled: false } });
ok(r.status === 200, "enable feed");

// 9. token management
r = await req("/api/auth/tokens", { headers: S, json: { label: `Smoke Reader ${TAG}` } });
ok(r.status === 200 && r.data?.token, "mint token");
const mintedId = r.data.id;
r = await req("/api/auth/tokens", { headers: S, json: { id: mintedId, label: `Smoke Reader 2 ${TAG}` } });
ok(r.status === 200, "rename token");
r = await req("/api/auth/tokens", { headers: S, json: { id: mintedId, delete: true } });
ok(r.status === 200, "delete token");

// 10. logout
r = await req("/logout");
ok(r.status === 303 && (r.headers.get("set-cookie") || "").includes("Max-Age=0"), "logout clears cookie");

console.log(`\nSMOKE PASS (${passed} checks) against ${BASE}`);
