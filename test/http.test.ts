import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createApp } from "../src/app.ts";
import { Auth } from "../src/auth.ts";
import { nodeAssets, nodeRuntime } from "../src/node.ts";
import { packageRoot } from "../src/node-config.ts";
import { NodeSpool } from "../src/spool.ts";
import { validateSite } from "../src/site.ts";
import { cleanupRoot, makeDb, tempRoot } from "./helpers.ts";

interface TestServer {
  base: string;
  db: ReturnType<typeof makeDb>["db"];
  root: string;
  close: () => Promise<void>;
}

async function startServer(opts: {
  bootstrap?: { user?: string; password?: string };
  baseUrl?: string;
  demoMode?: boolean;
} = {}): Promise<TestServer> {
  const root = tempRoot("feeddrop-http-");
  const { db } = makeDb(root);
  const spool = new NodeSpool(db, join(root, "data", "inbox"));
  const app = createApp({
    db,
    site: validateSite(opts.baseUrl || "", opts.baseUrl ? "env" : "", ""),
    runtime: nodeRuntime(true),
    assets: nodeAssets(join(packageRoot(), "web")),
    spool,
    quiet: true,
    bootstrap: opts.bootstrap,
    demoMode: opts.demoMode,
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    db,
    root,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanupRoot(root);
    },
  };
}

async function req(
  url: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string>; raw?: string; redirect?: "manual" | "follow" | "error" } = {},
): Promise<{ status: number; headers: Headers; text: string; json: () => unknown }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  let body: string | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
  }
  const res = await fetch(url, {
    method: opts.method || "GET",
    headers,
    body,
    redirect: opts.redirect || "manual",
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: () => JSON.parse(text),
  };
}

async function login(base: string, user = "admin", password = "passphrase-for-test"): Promise<{ Cookie: string }> {
  const res = await req(`${base}/api/login`, { method: "POST", body: { user, password } });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";", 1)[0] || "";
  assert.ok(cookie.startsWith("fd_session="));
  return { Cookie: cookie };
}

async function createClient(
  base: string,
  session: { Cookie: string },
  name: string,
  kind: "push" | "read" = "push",
): Promise<{ id: string; name: string; token: string; token_id: string; kind: string }> {
  const res = await req(`${base}/api/clients`, {
    method: "POST",
    body: { name, kind },
    headers: session,
  });
  assert.equal(res.status, 200, res.text);
  const j = res.json() as {
    client: { id: string; name: string; kind: string };
    token: string;
    token_id: string;
  };
  return {
    id: j.client.id,
    name: j.client.name,
    kind: j.client.kind,
    token: j.token,
    token_id: j.token_id,
  };
}

test("full push and subscribe flow over real HTTP", async () => {
  const srv = await startServer({ baseUrl: "https://drop.example.com" });
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const sess = await login(srv.base);

    // 1. Register client and receive a one-time token.
    const cl = await createClient(srv.base, sess, "Mac 采集器");
    const authHdr = { Authorization: `Bearer ${cl.token}` };

    // 2. Client creates its own feed.
    const feedRes = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "晚点" },
      headers: authHdr,
    });
    assert.equal(feedRes.status, 200, feedRes.text);
    const fid = (feedRes.json() as { feed: { id: string } }).feed.id;
    assert.ok(fid);

    // 3. Ingest with CORS preflight and response headers.
    const opt = await req(`${srv.base}/api/ingest/${fid}`, { method: "OPTIONS" });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get("access-control-allow-origin"), "*");
    assert.equal(opt.headers.get("access-control-allow-headers"), "Content-Type, Authorization");

    const ing = await req(`${srv.base}/api/ingest/${fid}`, {
      method: "POST",
      body: {
        url: "https://example.com/a1",
        title: "第一篇",
        body_html: "<p>你好 FeedDrop</p>",
      },
      headers: authHdr,
    });
    assert.equal(ing.status, 200, ing.text);
    const ingJson = ing.json() as { accepted: number; source: string; source_id: string };
    assert.equal(ingJson.accepted, 1);
    assert.equal(ingJson.source, "晚点");
    assert.equal(ingJson.source_id, fid);
    assert.equal(ing.headers.get("access-control-allow-origin"), "*");

    // 207 when a batch has a rejected row.
    const partial = await req(`${srv.base}/api/ingest/${fid}`, {
      method: "POST",
      body: [
        { url: "https://example.com/ok", body_html: "<p>ok</p>" },
        { url: "not-a-url", body_html: "<p>bad</p>" },
      ],
      headers: authHdr,
    });
    assert.equal(partial.status, 207, partial.text);
    const partialJson = partial.json() as { accepted: number; rejected: unknown[] };
    assert.equal(partialJson.accepted, 1);
    assert.equal(partialJson.rejected.length, 1);

    // 4. Loopback machine reads are exempt (Node runtime), with ETag/304.
    const atom = await req(`${srv.base}/u/${fid}.atom`);
    assert.equal(atom.status, 200);
    assert.ok((atom.headers.get("content-type") || "").includes("application/atom+xml"));
    assert.ok(atom.text.includes("第一篇"));
    const etag = atom.headers.get("etag");
    assert.ok(etag);
    const atom304 = await req(`${srv.base}/u/${fid}.atom`, {
      headers: { "If-None-Match": etag! },
    });
    assert.equal(atom304.status, 304);

    const jsonFeed = await req(`${srv.base}/u/${fid}.json`);
    assert.equal(jsonFeed.status, 200);
    assert.ok((jsonFeed.headers.get("content-type") || "").includes("application/feed+json"));
    const jd = jsonFeed.json() as { items: Array<{ title: string }> };
    assert.ok(jd.items.some((e) => e.title === "第一篇"));

    // 5. Console pages require a session/token even on loopback when auth is enabled.
    const feedPageNoAuth = await req(`${srv.base}/feed/${fid}/`);
    assert.equal(feedPageNoAuth.status, 303);
    assert.ok((feedPageNoAuth.headers.get("location") || "").startsWith("/login?next="));

    const feedPage = await req(`${srv.base}/feed/${fid}/`, { headers: sess });
    assert.equal(feedPage.status, 200);
    assert.ok(feedPage.text.includes("你好 FeedDrop"));
    assert.ok(feedPage.text.includes("<h1>晚点</h1>"));
    assert.ok(!feedPage.text.includes("{title}"));
    assert.ok((feedPage.headers.get("content-security-policy") || "").includes("script-src 'none'"));
    assert.equal(feedPage.headers.get("x-content-type-options"), "nosniff");

    const clientPage = await req(`${srv.base}/client/${cl.id}/`, { headers: sess });
    assert.equal(clientPage.status, 200);
    assert.ok(clientPage.text.includes("Mac 采集器"));

    // 6. Client-scoped feeds API and settings.
    const feedsAsClient = await req(`${srv.base}/api/feeds`, { headers: authHdr });
    assert.equal(feedsAsClient.status, 200);
    const fjson = feedsAsClient.json() as { feeds: unknown[]; clients: unknown[]; counts: { feeds: number } };
    assert.equal(fjson.feeds.length, 1);
    assert.deepEqual(fjson.clients, []);
    assert.equal(fjson.counts.feeds, 1);

    const settings = await req(`${srv.base}/api/settings`, { headers: sess });
    assert.equal(settings.status, 200);
    const sj = settings.json() as {
      user: string;
      auth_enabled: boolean;
      tokens: Array<{ id: string; label: string }>;
      data: { log_days: number };
      counts: { clients: number; feeds: number };
      site: { base_url: string };
    };
    assert.equal(sj.user, "admin");
    assert.equal(sj.auth_enabled, true);
    assert.equal(sj.counts.clients, 1);
    assert.equal(sj.counts.feeds, 1);
    assert.equal(sj.site.base_url, "https://drop.example.com");
    assert.ok(sj.tokens.some((t) => t.id === cl.token_id));

    // 7. channel idempotently creates a feed owned by the client.
    const ch1 = await req(`${srv.base}/api/ingest`, {
      method: "POST",
      body: { channel: "第二订阅", url: "https://example.com/b1", text: "hello channel" },
      headers: authHdr,
    });
    assert.equal(ch1.status, 200, ch1.text);
    const chJson = ch1.json() as { accepted: number; source_id: string };
    assert.equal(chJson.accepted, 1);
    const ch2 = await req(`${srv.base}/api/ingest`, {
      method: "POST",
      body: { channel: "第二订阅", url: "https://example.com/b2", text: "hello again" },
      headers: authHdr,
    });
    assert.equal(ch2.status, 200, ch2.text);
    const feeds2 = await req(`${srv.base}/api/feeds`, { headers: authHdr });
    const f2 = feeds2.json() as { feeds: Array<{ id: string; name: string; client: string }> };
    assert.equal(f2.feeds.length, 2);
    const second = f2.feeds.find((f) => f.name === "第二订阅");
    assert.ok(second && second.client === cl.id);
    assert.equal(chJson.source_id, second.id);

    // 8. Status endpoint via machine gate.
    const st = await req(`${srv.base}/api/ingest/${fid}`, { headers: authHdr });
    assert.equal(st.status, 200);
    const stj = st.json() as { count: number; latest: Array<{ title: string }> };
    assert.equal(stj.count, 2);
    assert.ok(stj.latest.some((e) => e.title === "第一篇"));

    // 9. Rename / disable / ingest blocked / enable.
    const ren = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: fid, name: "晚点 updated" },
      headers: sess,
    });
    assert.equal(ren.status, 200, ren.text);
    const atom2 = await req(`${srv.base}/u/${fid}.atom`);
    assert.ok(atom2.text.includes("<title>晚点 updated</title>"));

    const dis = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: fid, disabled: true },
      headers: sess,
    });
    assert.equal(dis.status, 200, dis.text);
    const blocked = await req(`${srv.base}/api/ingest/${fid}`, {
      method: "POST",
      body: { url: "https://example.com/nope", body_html: "<p>x</p>" },
      headers: authHdr,
    });
    assert.equal(blocked.status, 403);
    const ena = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: fid, disabled: false },
      headers: sess,
    });
    assert.equal(ena.status, 200);

    // 10. Token management API.
    const mint = await req(`${srv.base}/api/auth/tokens`, {
      method: "POST",
      body: { label: "Reader" },
      headers: sess,
    });
    assert.equal(mint.status, 200);
    const mintJson = mint.json() as { id: string; token: string; kind: string; tokens: unknown[] };
    assert.ok(mintJson.token.length > 20);
    assert.equal(mintJson.kind, "read");
    const rename = await req(`${srv.base}/api/auth/tokens`, {
      method: "POST",
      body: { id: mintJson.id, label: "Phone Reader" },
      headers: sess,
    });
    assert.equal(rename.status, 200);
    const del = await req(`${srv.base}/api/auth/tokens`, {
      method: "POST",
      body: { delete: mintJson.id },
      headers: sess,
    });
    assert.equal(del.status, 200);

    // 11. Misc pages.
    const home = await req(`${srv.base}/`, { headers: sess });
    assert.equal(home.status, 200);
    assert.ok(home.text.includes("FeedDrop"));
    const settingsPage = await req(`${srv.base}/settings`, { headers: sess });
    assert.equal(settingsPage.status, 200);
    assert.ok(settingsPage.text.includes("set-user") || settingsPage.text.includes("settings.user_title"));
    const loginPage = await req(`${srv.base}/login`);
    assert.equal(loginPage.status, 200);
    assert.ok(loginPage.text.includes("login-form"));
    const health = await req(`${srv.base}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(health.json(), { ok: true });
    const css = await req(`${srv.base}/base.css`);
    assert.equal(css.status, 200);
    assert.ok((css.headers.get("content-type") || "").includes("text/css"));
  } finally {
    await srv.close();
  }
});

test("external requires token and client isolation", async () => {
  const srv = await startServer();
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const sess = await login(srv.base);
    const ext = { "X-Forwarded-For": "203.0.113.5" };

    const unauthAtom = await req(`${srv.base}/u/all.atom`, { headers: ext });
    assert.equal(unauthAtom.status, 401);
    assert.equal((unauthAtom.json() as { login: string }).login, "/login");

    const unauthApi = await req(`${srv.base}/api/feeds`, { headers: ext });
    assert.equal(unauthApi.status, 401);

    const unauthClientPage = await req(`${srv.base}/client/x/`, { headers: ext });
    assert.equal(unauthClientPage.status, 303);

    const a = await createClient(srv.base, sess, "A");
    const b = await createClient(srv.base, sess, "B");

    const f1 = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "FeedA" },
      headers: { Authorization: `Bearer ${a.token}` },
    });
    assert.equal(f1.status, 200);
    const fid1 = (f1.json() as { feed: { id: string } }).feed.id;

    // B cannot push into A's feed by id or by channel name.
    const byId = await req(`${srv.base}/api/ingest/${fid1}`, {
      method: "POST",
      body: { url: "https://e.com/x", text: "x" },
      headers: { Authorization: `Bearer ${b.token}`, ...ext },
    });
    assert.equal(byId.status, 400);
    const byChannel = await req(`${srv.base}/api/ingest`, {
      method: "POST",
      body: { channel: "FeedA", url: "https://e.com/x", text: "x" },
      headers: { Authorization: `Bearer ${b.token}`, ...ext },
    });
    assert.equal(byChannel.status, 400);

    // A's token can push to its own feed externally; B sees no feeds.
    const own = await req(`${srv.base}/api/ingest/${fid1}`, {
      method: "POST",
      body: { url: "https://e.com/y", text: "y" },
      headers: { Authorization: `Bearer ${a.token}`, ...ext },
    });
    assert.equal(own.status, 200, own.text);

    const bFeeds = await req(`${srv.base}/api/feeds`, {
      headers: { Authorization: `Bearer ${b.token}`, ...ext },
    });
    assert.equal(bFeeds.status, 200);
    assert.equal((bFeeds.json() as { feeds: unknown[] }).feeds.length, 0);

    const aFeeds = await req(`${srv.base}/api/feeds`, {
      headers: { Authorization: `Bearer ${a.token}`, ...ext },
    });
    assert.equal((aFeeds.json() as { feeds: unknown[] }).feeds.length, 1);

    // Client tokens cannot administer console APIs.
    const clientsAsClient = await req(`${srv.base}/api/clients`, {
      headers: { Authorization: `Bearer ${a.token}`, ...ext },
    });
    assert.equal(clientsAsClient.status, 403);

    // Push tokens cannot read any feed output or preview pages.
    const pushRead = await req(`${srv.base}/u/${fid1}.atom`, {
      headers: { Authorization: `Bearer ${a.token}`, ...ext },
    });
    assert.equal(pushRead.status, 403);
    const pushPreview = await req(`${srv.base}/feed/${fid1}/?token=${a.token}`, { headers: ext });
    assert.equal(pushPreview.status, 403);
    const pushClientPage = await req(`${srv.base}/client/${a.id}/?token=${a.token}`, {
      headers: ext,
    });
    assert.equal(pushClientPage.status, 403);
    // Push token cannot check another client's feed status.
    const pushStatusOther = await req(`${srv.base}/api/ingest/${fid1}`, {
      headers: { Authorization: `Bearer ${b.token}`, ...ext },
    });
    assert.equal(pushStatusOther.status, 403);

    // Read client tokens can read every feed, but cannot push or modify feeds.
    const reader = await createClient(srv.base, sess, "Reader", "read");
    assert.equal(reader.kind, "read");
    const queryToken = await req(`${srv.base}/u/all.atom?token=${reader.token}`, { headers: ext });
    assert.equal(queryToken.status, 200);
    const readerAtom = await req(`${srv.base}/u/${fid1}.atom?token=${reader.token}`, { headers: ext });
    assert.equal(readerAtom.status, 200);
    assert.ok(readerAtom.text.includes("y"));
    const readerPreview = await req(`${srv.base}/feed/${fid1}/?token=${reader.token}`, { headers: ext });
    assert.equal(readerPreview.status, 200);
    const readerFeeds = await req(`${srv.base}/api/feeds`, {
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerFeeds.status, 200);
    const readerFeedsJson = readerFeeds.json() as {
      feeds: Array<{ id: string; feed: string; json: string; ingest: string }>;
      clients: unknown[];
    };
    assert.equal(readerFeedsJson.feeds.length, 1);
    assert.ok(readerFeedsJson.feeds[0]!.feed.includes(`token=${encodeURIComponent(reader.token)}`));
    assert.ok(readerFeedsJson.feeds[0]!.json.includes(`token=${encodeURIComponent(reader.token)}`));
    assert.deepEqual(readerFeedsJson.clients, []);
    const readerIngest = await req(`${srv.base}/api/ingest/${fid1}`, {
      method: "POST",
      body: { url: "https://e.com/r", text: "r" },
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerIngest.status, 403);
    const readerCreate = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "ReaderFeed" },
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerCreate.status, 403);
    const readerDelete = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: fid1, delete: true },
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerDelete.status, 403);
    const readerStatus = await req(`${srv.base}/api/ingest/${fid1}`, {
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerStatus.status, 403);
    const readerSettings = await req(`${srv.base}/api/settings`, {
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerSettings.status, 403);
    const readerHome = await req(`${srv.base}/`, {
      headers: { Authorization: `Bearer ${reader.token}`, ...ext },
    });
    assert.equal(readerHome.status, 403);

    // Admin feeds API embeds an available read token into copied URLs.
    const adminFeeds = await req(`${srv.base}/api/feeds`, { headers: sess });
    assert.equal(adminFeeds.status, 200);
    const adminFeedsJson = adminFeeds.json() as { feeds: Array<{ id: string; feed: string }> };
    const adminRow = adminFeedsJson.feeds.find((f) => f.id === fid1);
    assert.ok(adminRow && adminRow.feed.includes("?token="));

    const loopback = await req(`${srv.base}/u/${fid1}.atom`);
    assert.equal(loopback.status, 200);
    const externalNoToken = await req(`${srv.base}/u/${fid1}.atom`, { headers: ext });
    assert.equal(externalNoToken.status, 401);

    // External ingest without token is unauthorized.
    const ingestUnauthorized = await req(`${srv.base}/api/ingest/${fid1}`, {
      method: "POST",
      body: { url: "https://e.com/z", text: "z" },
      headers: ext,
    });
    assert.equal(ingestUnauthorized.status, 401);
  } finally {
    await srv.close();
  }
});

test("no user state and bootstrap admin", async () => {
  const srv = await startServer();
  try {
    const ext = { "X-Forwarded-For": "203.0.113.5" };
    const localHome = await req(`${srv.base}/`);
    assert.equal(localHome.status, 200);
    const localSettings = await req(`${srv.base}/api/settings`);
    assert.equal(localSettings.status, 200);
    assert.equal((localSettings.json() as { auth_enabled: boolean }).auth_enabled, false);

    const extSettings = await req(`${srv.base}/api/settings`, { headers: ext });
    assert.equal(extSettings.status, 403);
    assert.equal((extSettings.json() as { reason: string }).reason, "no-user");
    const extAtom = await req(`${srv.base}/u/all.atom`, { headers: ext });
    assert.equal(extAtom.status, 403);
    assert.equal((extAtom.json() as { reason: string }).reason, "no-user");
    const loginNoUser = await req(`${srv.base}/api/login`, {
      method: "POST",
      body: { user: "admin", password: "whatever-long" },
    });
    assert.equal(loginNoUser.status, 403);
  } finally {
    await srv.close();
  }

  const boot = await startServer({ bootstrap: { user: "admin", password: "bootstrap-pass" } });
  try {
    const ext = { "X-Forwarded-For": "203.0.113.5" };
    const settings = await req(`${boot.base}/api/settings`, { headers: ext });
    assert.equal(settings.status, 401);
    const sess = await login(boot.base, "admin", "bootstrap-pass");
    const after = await req(`${boot.base}/api/settings`, { headers: sess });
    assert.equal(after.status, 200);
    assert.equal((after.json() as { user: string }).user, "admin");
  } finally {
    await boot.close();
  }
});

test("inbox spool and /api/drain on Node", async () => {
  const srv = await startServer();
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const sess = await login(srv.base);
    const feedRes = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "DrainFeed" },
      headers: sess,
    });
    const fid = (feedRes.json() as { feed: { id: string } }).feed.id;
    const dir = join(srv.root, "data", "inbox", fid);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "batch.jsonl"),
      JSON.stringify({ url: "https://e.com/drain", body_html: "<p>drained</p>" }) + "\n",
      "utf8",
    );
    const before = await req(`${srv.base}/api/settings`, { headers: sess });
    assert.deepEqual((before.json() as { spool: unknown[] }).spool, [{ source_id: fid, files: 1 }]);
    const drain = await req(`${srv.base}/api/drain`, { method: "POST", body: {}, headers: sess });
    assert.equal(drain.status, 200, drain.text);
    const dj = drain.json() as { accepted: number; sources: string[] };
    assert.equal(dj.accepted, 1);
    assert.deepEqual(dj.sources, [fid]);
    const after = await req(`${srv.base}/api/settings`, { headers: sess });
    assert.deepEqual((after.json() as { spool: unknown[] }).spool, []);
    const atom = await req(`${srv.base}/u/${fid}.atom`);
    assert.ok(atom.text.includes("drained"));
  } finally {
    await srv.close();
  }
});

test("logout clears the session cookie", async () => {
  const srv = await startServer();
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const res = await req(`${srv.base}/logout`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/login");
    assert.match(res.headers.get("set-cookie") || "", /^fd_session=; Path=\/; Max-Age=0/);
  } finally {
    await srv.close();
  }
});


test("demo showcase: public read-only feeds and admin protection", async () => {
  const srv = await startServer({ demoMode: true, baseUrl: "https://demo.example.com" });
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const sess = await login(srv.base);

    // Demo root and /demo are public; /admin still requires login.
    const root = await req(`${srv.base}/`);
    assert.equal(root.status, 200);
    assert.ok(root.text.includes("示例展示") || root.text.includes("Showcase"));
    assert.ok(root.text.includes("示例内容准备中") || root.text.includes("Showcase is being prepared"));
    assert.equal(root.headers.get("x-robots-tag"), "noindex, nofollow");
    const demo = await req(`${srv.base}/demo`);
    assert.equal(demo.status, 200);
    const admin = await req(`${srv.base}/admin`);
    assert.equal(admin.status, 303);
    assert.ok((admin.headers.get("location") || "").startsWith("/login?next="));
    const adminAuthed = await req(`${srv.base}/admin`, { headers: sess });
    assert.equal(adminAuthed.status, 200);
    assert.ok(adminAuthed.text.includes("FeedDrop"));

    // Create a showcase feed and a normal feed via admin session.
    const sf = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "Showcase Feed", showcase: true },
      headers: sess,
    });
    assert.equal(sf.status, 200, sf.text);
    const showId = (sf.json() as { feed: { id: string } }).feed.id;
    const nf = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "Private Feed" },
      headers: sess,
    });
    assert.equal(nf.status, 200);
    const privId = (nf.json() as { feed: { id: string } }).feed.id;

    for (const fid of [showId, privId]) {
      const ing = await req(`${srv.base}/api/ingest/${fid}`, {
        method: "POST",
        body: {
          url: `https://example.com/${fid}`,
          title: `Entry ${fid}`,
          body_html: "<p>body</p>",
        },
        headers: sess,
      });
      assert.equal(ing.status, 200, ing.text);
    }

    // Showcase feed is public read-only without auth, even from external clients.
    const ext = { "X-Forwarded-For": "203.0.113.5" };
    const atom = await req(`${srv.base}/u/${showId}.atom`, { headers: ext });
    assert.equal(atom.status, 200);
    assert.ok(atom.text.includes("Entry " + showId));
    assert.equal(atom.headers.get("x-robots-tag"), "noindex, nofollow");
    const jsonFeed = await req(`${srv.base}/u/${showId}.json`, { headers: ext });
    assert.equal(jsonFeed.status, 200);
    const page = await req(`${srv.base}/feed/${showId}/`, { headers: ext });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`Entry ${showId}`));
    assert.ok((page.headers.get("content-security-policy") || "").includes("script-src 'none'"));
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
    const entryPage = await req(
      `${srv.base}/feed/${showId}/entry/${encodeURIComponent(`https://example.com/${showId}`)}/`,
      { headers: ext },
    );
    assert.equal(entryPage.status, 200);
    assert.ok(entryPage.text.includes(`Entry ${showId}`));
    assert.equal(entryPage.headers.get("referrer-policy"), "no-referrer");
    const missingEntry = await req(`${srv.base}/feed/${showId}/entry/nope/`, { headers: ext });
    assert.equal(missingEntry.status, 404);

    // Preview ?date= redirects to the matching per-entry permalink (guid suffix).
    const daily = await req(`${srv.base}/api/ingest/${showId}`, {
      method: "POST",
      body: {
        guid: "daily-2026-12-29",
        url: "https://example.com/daily",
        title: "Daily 12-29",
        text: "daily body",
      },
      headers: sess,
    });
    assert.equal(daily.status, 200);
    const datePage = await req(`${srv.base}/feed/${showId}/?date=2026-12-29`, {
      headers: ext,
    });
    assert.equal(datePage.status, 200);
    assert.ok(datePage.text.includes("Daily 12-29"));

    // Fragment URLs are preserved and preview page has matching anchors.
    const anchored = await req(`${srv.base}/api/ingest/${showId}`, {
      method: "POST",
      body: {
        guid: "daily-2026-12-30",
        url: `${srv.base}/feed/${showId}/#2026-12-30`,
        title: "Anchored Daily 12-30",
        body_html: "<p>anchor body</p>",
      },
      headers: sess,
    });
    assert.equal(anchored.status, 200);
    const pageWithAnchor = await req(`${srv.base}/feed/${showId}/`, { headers: ext });
    assert.equal(pageWithAnchor.status, 200);
    assert.ok(pageWithAnchor.text.includes('id="2026-12-30"'));
    assert.ok(pageWithAnchor.text.includes("Anchored Daily 12-30"));
    const atomWithAnchor = await req(`${srv.base}/u/${showId}.atom`, { headers: ext });
    assert.ok(atomWithAnchor.text.includes(`href="${srv.base}/feed/${showId}/#2026-12-30"`));

    // Landing now lists the showcase feed; normal feed remains protected.
    const demo2 = await req(`${srv.base}/demo`);
    assert.ok(demo2.text.includes("Showcase Feed"));
    assert.ok(!demo2.text.includes("Private Feed"));
    const privAtom = await req(`${srv.base}/u/${privId}.atom`, { headers: ext });
    assert.equal(privAtom.status, 401);
    const privPage = await req(`${srv.base}/feed/${privId}/`, { headers: ext });
    assert.equal(privPage.status, 303);
    const privEntryPage = await req(
      `${srv.base}/feed/${privId}/entry/${encodeURIComponent(`https://example.com/${privId}`)}/`,
      { headers: ext },
    );
    assert.equal(privEntryPage.status, 303);
    const allAtom = await req(`${srv.base}/u/all.atom`, { headers: ext });
    assert.equal(allAtom.status, 401);

    // Client tokens cannot mark feeds as showcase.
    const cl = await createClient(srv.base, sess, "Collector");
    const authHdr = { Authorization: `Bearer ${cl.token}` };
    const ownFeed = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "Collector Feed" },
      headers: authHdr,
    });
    assert.equal(ownFeed.status, 200);
    const ownId = (ownFeed.json() as { feed: { id: string } }).feed.id;
    const tryMark = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: ownId, showcase: true },
      headers: authHdr,
    });
    assert.equal(tryMark.status, 403);
    const tryCreate = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { name: "Bad Showcase", showcase: true },
      headers: authHdr,
    });
    assert.equal(tryCreate.status, 403);

    // Admin can toggle showcase off; feed becomes protected again.
    const off = await req(`${srv.base}/api/feeds`, {
      method: "POST",
      body: { id: showId, showcase: false },
      headers: sess,
    });
    assert.equal(off.status, 200);
    const atomAfter = await req(`${srv.base}/u/${showId}.atom`, { headers: ext });
    assert.equal(atomAfter.status, 401);
  } finally {
    await srv.close();
  }
});

test("non-demo mode keeps root admin-gated", async () => {
  const srv = await startServer();
  try {
    await new Auth(srv.db).setUser("admin", "passphrase-for-test");
    const root = await req(`${srv.base}/`);
    assert.equal(root.status, 303);
    const demo = await req(`${srv.base}/demo`);
    assert.equal(demo.status, 200);
  } finally {
    await srv.close();
  }
});
