/** Clients, feeds, feed rendering (Atom / JSON Feed), and response cache. */

import { newSourceId } from "./ids.ts";
import { nowIsoSeconds } from "./auth.ts";
import { outStamp, sha256Hex } from "./contract.ts";
import { composeEntry, jsonFeed, plain } from "./emit.ts";
import type { ClientKind, ClientRow, Db, Entry, FeedRow, SiteConfig, SqlValue } from "./types.ts";

export const FEEDS_MAX = 500;
export const CLIENTS_MAX = 50;
export const FEED_LIMIT = 2000;
export const ALL_LIMIT = 300; // reasonable cap for /u/all.atom and /u/all.json
export const NAME_MAX = 60;
export const INGEST_PREFIX = "/api/ingest";
export const FEED_PREFIX = "/u/";
export const PAGE_PREFIX = "/feed/";
export const CACHE_MAX_CHARS = 600_000;
export const PRERENDER_BYTES = 250_000;

export class PushError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PushError";
  }
}

function pyList(values: readonly string[]): string {
  return `[${[...values].map((v) => `'${v}'`).join(", ")}]`;
}

function cleanName(name: unknown): string {
  return String(name ?? "").split(/\s+/).filter(Boolean).join(" ");
}

function checkName(name: string, rows: Array<{ id: string; name: string }>, ownId = "", what = "名字"): string {
  const clean = cleanName(name);
  if (!clean) throw new PushError(`${what}不能为空`);
  if (clean.length > NAME_MAX) throw new PushError(`${what}太长（${clean.length} > ${NAME_MAX}）`);
  if (rows.some((r) => r.name.toLowerCase() === clean.toLowerCase() && r.id !== ownId)) {
    throw new PushError(`已经有一个叫「${clean}」的了`);
  }
  return clean;
}

// ---------------------------------------------------------------- clients
export async function clients(db: Db): Promise<ClientRow[]> {
  return db.all<ClientRow>("SELECT id, name, token_id, created, kind FROM clients ORDER BY rowid ASC");
}

export async function client(db: Db, cid: string): Promise<ClientRow | null> {
  return db.first<ClientRow>("SELECT id, name, token_id, created, kind FROM clients WHERE id = ?", [cid]);
}

export async function clientByToken(db: Db, tokenId: string): Promise<ClientRow | null> {
  return db.first<ClientRow>(
    "SELECT id, name, token_id, created, kind FROM clients WHERE token_id = ? ORDER BY rowid ASC LIMIT 1",
    [tokenId],
  );
}

export async function resolveClient(db: Db, key: string): Promise<ClientRow> {
  const k = String(key ?? "").trim();
  const row =
    (await client(db, k)) ??
    (await db.first<ClientRow>(
      "SELECT id, name, token_id, created, kind FROM clients WHERE lower(name) = lower(?) ORDER BY rowid ASC LIMIT 1",
      [k],
    ));
  if (!row) throw new PushError(`没有这个客户端：${k}`);
  return row;
}

export async function registerClient(
  db: Db,
  name: string,
  tokenId: string,
  kind: ClientKind = "push",
): Promise<ClientRow> {
  const rows = await clients(db);
  if (rows.length >= CLIENTS_MAX) throw new PushError(`客户端最多 ${CLIENTS_MAX} 个`);
  const clean = checkName(name, rows);
  const clientKind: ClientKind = kind === "read" ? "read" : "push";
  const row: ClientRow = {
    id: newSourceId(),
    name: clean,
    token_id: tokenId,
    created: nowIsoSeconds(),
    kind: clientKind,
  };
  try {
    await db.run("INSERT INTO clients (id, name, token_id, created, kind) VALUES (?, ?, ?, ?, ?)", [
      row.id,
      row.name,
      row.token_id,
      row.created,
      clientKind,
    ]);
  } catch (err) {
    if (/UNIQUE|constraint/i.test(String((err as Error).message))) {
      throw new PushError(`已经有一个叫「${clean}」的了`);
    }
    throw err;
  }
  return row;
}

export async function renameClient(db: Db, key: string, name: string): Promise<ClientRow> {
  const rows = await clients(db);
  const row = await resolveClient(db, key);
  const clean = checkName(name, rows, row.id);
  try {
    await db.run("UPDATE clients SET name = ? WHERE id = ?", [clean, row.id]);
  } catch (err) {
    if (/UNIQUE|constraint/i.test(String((err as Error).message))) {
      throw new PushError(`已经有一个叫「${clean}」的了`);
    }
    throw err;
  }
  return { ...row, name: clean };
}

export async function deleteClient(db: Db, key: string): Promise<ClientRow> {
  const row = await resolveClient(db, key);
  await db.batch([
    { sql: "DELETE FROM clients WHERE id = ?", params: [row.id] },
    { sql: "UPDATE feeds SET client = '' WHERE client = ?", params: [row.id] },
  ]);
  return row;
}

export async function clientsPublic(db: Db): Promise<
  Array<{
    id: string;
    name: string;
    created: string;
    token_id: string;
    kind: ClientKind;
    feeds: number;
    last_push: string;
  }>
> {
  const allFeeds = await feeds(db);
  const out: Array<{
    id: string;
    name: string;
    created: string;
    token_id: string;
    kind: ClientKind;
    feeds: number;
    last_push: string;
  }> = [];
  for (const c of await clients(db)) {
    const mine = allFeeds.filter((f) => (f.client || "") === c.id);
    let last = "";
    for (const f of mine) if ((f.last_push || "") > last) last = f.last_push || "";
    out.push({
      id: c.id,
      name: c.name,
      created: c.created || "",
      token_id: c.token_id || "",
      kind: c.kind === "read" ? "read" : "push",
      feeds: mine.length,
      last_push: last,
    });
  }
  out.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
  return out;
}

// ---------------------------------------------------------------- feeds
export async function feeds(db: Db, clientId?: string | null): Promise<FeedRow[]> {
  if (clientId === undefined || clientId === null) {
    return db.all<FeedRow>(
      "SELECT id, name, client, created, disabled, last_push, showcase FROM feeds ORDER BY rowid ASC",
    );
  }
  return db.all<FeedRow>(
    "SELECT id, name, client, created, disabled, last_push, showcase FROM feeds WHERE client = ? ORDER BY rowid ASC",
    [clientId],
  );
}

export async function feed(db: Db, fid: string): Promise<FeedRow | null> {
  return db.first<FeedRow>(
    "SELECT id, name, client, created, disabled, last_push, showcase FROM feeds WHERE id = ?",
    [fid],
  );
}

export async function resolveFeed(db: Db, key: string): Promise<FeedRow> {
  const k = String(key ?? "").trim();
  let row = await feed(db, k);
  if (!row) {
    row = await db.first<FeedRow>(
      "SELECT id, name, client, created, disabled, last_push, showcase FROM feeds WHERE lower(name) = lower(?) ORDER BY rowid ASC LIMIT 1",
      [k],
    );
  }
  if (!row) {
    const allNames = (await feeds(db)).map((r) => r.name);
    throw new PushError(`没有这个 feed：${k}（现有: ${allNames.join(", ") || "无"}）`);
  }
  return row;
}

export async function createFeed(
  db: Db,
  name: string,
  clientId = "",
  showcase = false,
): Promise<{ row: FeedRow; created: boolean }> {
  const rows = await feeds(db);
  const want = cleanName(name);
  const same = rows.find((r) => r.name.toLowerCase() === want.toLowerCase());
  if (same) {
    if ((same.client || "") !== (clientId || "")) {
      const owner = same.client ? await client(db, same.client) : null;
      throw new PushError(
        `「${same.name}」已经被${owner ? `客户端「${owner.name}」` : "无归属"}建过了，换个名字`,
      );
    }
    return { row: same, created: false };
  }
  if (rows.length >= FEEDS_MAX) throw new PushError(`feed 最多 ${FEEDS_MAX} 条`);
  const clean = checkName(want, rows);
  const row: FeedRow = {
    id: newSourceId(),
    name: clean,
    client: clientId || "",
    created: nowIsoSeconds(),
    disabled: 0,
    last_push: "",
    showcase: showcase ? 1 : 0,
  };
  try {
    await db.run(
      "INSERT INTO feeds (id, name, client, created, disabled, last_push, showcase) VALUES (?, ?, ?, ?, 0, '', ?)",
      [row.id, row.name, row.client, row.created, row.showcase],
    );
  } catch (err) {
    if (/UNIQUE|constraint/i.test(String((err as Error).message))) {
      throw new PushError(`已经有一个叫「${clean}」的了`);
    }
    throw err;
  }
  return { row, created: true };
}

export async function updateFeed(
  db: Db,
  key: string,
  fields: { name?: string; disabled?: boolean; showcase?: boolean },
): Promise<FeedRow> {
  const unknown = Object.keys(fields).filter(
    (k) => k !== "name" && k !== "disabled" && k !== "showcase",
  );
  if (unknown.length) throw new PushError(`feed 改不了这些：${pyList(unknown.sort())}`);
  const rows = await feeds(db);
  const row = await resolveFeed(db, key);
  let name = row.name;
  let disabled = Number(row.disabled) ? 1 : 0;
  let showcase = Number(row.showcase) ? 1 : 0;
  if ("name" in fields) name = checkName(fields.name ?? "", rows, row.id);
  if ("disabled" in fields) disabled = fields.disabled ? 1 : 0;
  if ("showcase" in fields) showcase = fields.showcase ? 1 : 0;
  try {
    await db.run("UPDATE feeds SET name = ?, disabled = ?, showcase = ? WHERE id = ?", [
      name,
      disabled,
      showcase,
      row.id,
    ]);
  } catch (err) {
    if (/UNIQUE|constraint/i.test(String((err as Error).message))) {
      throw new PushError(`已经有一个叫「${name}」的了`);
    }
    throw err;
  }
  await db.run("DELETE FROM feed_cache WHERE feed_key = ?", [row.id]);
  return { ...row, name, disabled, showcase };
}

export async function deleteFeed(db: Db, key: string): Promise<boolean> {
  const row = await resolveFeed(db, key);
  await db.batch([
    { sql: "DELETE FROM feeds WHERE id = ?", params: [row.id] },
    { sql: "DELETE FROM feed_cache WHERE feed_key = ?", params: [row.id] },
  ]);
  return true;
}

export async function touch(
  db: Db,
  fid: string,
  fields: { last_push?: string },
): Promise<FeedRow> {
  const unknown = Object.keys(fields).filter((k) => k !== "last_push");
  if (unknown.length) throw new PushError(`feed 内部字段只有 last_push，收到 ${pyList(unknown.sort())}`);
  const row = await resolveFeed(db, fid);
  const lastPush = fields.last_push ?? row.last_push;
  await db.run("UPDATE feeds SET last_push = ? WHERE id = ?", [lastPush, row.id]);
  return { ...row, last_push: lastPush };
}

export async function feedByChannel(db: Db, name: string, clientId = ""): Promise<FeedRow> {
  const want = cleanName(name);
  if (clientId) {
    const { row } = await createFeed(db, want, clientId);
    return row;
  }
  const same = (await feeds(db)).find((r) => r.name.toLowerCase() === want.toLowerCase());
  if (same) return same;
  const { row } = await createFeed(db, want);
  return row;
}

// ---------------------------------------------------------------- URLs
export function ingestUrl(row: FeedRow, base = ""): string {
  return `${base ? base.replace(/\/+$/, "") : ""}${INGEST_PREFIX}/${row.id}`;
}

export function feedPath(fid: string, ext = ".atom"): string {
  return `${FEED_PREFIX}${fid}${ext}`;
}

export function feedUrl(row: FeedRow, base = "", ext = ".atom"): string {
  return `${base ? base.replace(/\/+$/, "") : ""}${feedPath(row.id, ext)}`;
}

export function pagePath(fid: string): string {
  return `${PAGE_PREFIX}${fid}/`;
}

function excerpt(html: string, n = 90): string {
  const text = plain(html || "").split(/\s+/).filter(Boolean).join(" ");
  return text.slice(0, n) + (text.length > n ? "…" : "");
}

function stripMs(value: string): string {
  return value.replace(/\.\d{3}Z$/, "Z");
}

export interface PublicFeed {
  id: string;
  name: string;
  client: string;
  disabled: boolean;
  showcase: boolean;
  created: string;
  last_push: string;
  ingest: string;
  feed: string;
  json: string;
  page: string;
  sample: Array<{ title: string; url: string; published: string; excerpt: string }>;
  entries: number;
  oldest: string;
  newest: string;
}

export interface FeedUrlTokens {
  readToken?: string;
  ingestToken?: string;
  ingestTokens?: Record<string, string>;
  adminIngestToken?: string;
}

export function withToken(url: string, token?: string): string {
  if (!token) return url;
  return `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

export async function feedsPublic(
  db: Db,
  _site: SiteConfig,
  base = "",
  clientId?: string | null,
  tokens: FeedUrlTokens = {},
): Promise<PublicFeed[]> {
  const rows = await feeds(db, clientId);
  if (!rows.length) return [];
  const subWhere = clientId === undefined || clientId === null ? "" : "WHERE client = ?";
  const aggParams: SqlValue[] = clientId === undefined || clientId === null ? [] : [clientId];
  const aggs = await db.all<{
    source: string;
    entries: number;
    oldest: string | null;
    newest: string | null;
  }>(
    `SELECT source, COUNT(*) AS entries, MIN(published) AS oldest, MAX(fetched) AS newest
     FROM latest_entries
     WHERE source IN (SELECT id FROM feeds ${subWhere})
     GROUP BY source`,
    aggParams,
  );
  const aggMap = new Map(aggs.map((a) => [a.source, a]));
  const sampleRows = await db.all<{
    source: string;
    title: string;
    url: string;
    published: string;
    body: string;
  }>(
    `SELECT source, title, url, published, body FROM (
       SELECT source, title, url, published, body,
              ROW_NUMBER() OVER (PARTITION BY source ORDER BY published DESC, id ASC) AS rn
       FROM latest_entries
       WHERE source IN (SELECT id FROM feeds ${subWhere})
     ) WHERE rn <= 3 ORDER BY source, rn`,
    aggParams,
  );
  const sampleMap = new Map<string, PublicFeed["sample"]>();
  for (const e of sampleRows) {
    const list = sampleMap.get(e.source) ?? [];
    list.push({
      title: e.title,
      url: e.url,
      published: e.published.slice(0, 10),
      excerpt: excerpt(e.body),
    });
    sampleMap.set(e.source, list);
  }
  const out: PublicFeed[] = rows.map((r) => {
    const agg = aggMap.get(r.id);
    const newest = agg?.newest ?? null;
    const ownerIngest = r.client
      ? tokens.ingestTokens?.[r.client] || ""
      : tokens.adminIngestToken || "";
    const ingestTok = ownerIngest || tokens.ingestToken || "";
    return {
      id: r.id,
      name: r.name,
      client: r.client || "",
      disabled: Boolean(r.disabled),
      showcase: Boolean(r.showcase),
      created: r.created || "",
      last_push: r.last_push || "",
      ingest: withToken(ingestUrl(r, base), ingestTok),
      feed: withToken(feedUrl(r, base, ".atom"), tokens.readToken),
      json: withToken(feedUrl(r, base, ".json"), tokens.readToken),
      page: pagePath(r.id),
      sample: sampleMap.get(r.id) ?? [],
      entries: Number(agg?.entries ?? 0),
      oldest: agg?.oldest ? agg.oldest.slice(0, 10) : "",
      newest: newest ? stripMs(outStamp(newest)) : "",
    };
  });
  out.sort((a, b) => (b.last_push || "").localeCompare(a.last_push || ""));
  return out;
}

// ---------------------------------------------------------------- feed rendering
function rowToEntry(row: {
  id: string;
  source: string;
  url: string;
  title: string;
  body: string;
  lang: string;
  published: string;
  fetched: string;
  author: string;
  guid: string;
  kind: string;
  updated: string | null;
}): Entry {
  return {
    id: row.id,
    source: row.source,
    url: row.url,
    title: row.title,
    body: row.body,
    lang: row.lang,
    published: row.published,
    fetched: row.fetched,
    author: row.author,
    guid: row.guid,
    kind: row.kind,
    updated: row.updated ?? null,
  };
}

export async function feedEntryByKey(
  db: Db,
  fid: string,
  key: string,
): Promise<{ feed: FeedRow; entry: Entry }> {
  const feedRow = await resolveFeed(db, fid);
  const row = await db.first<{
    id: string;
    source: string;
    url: string;
    title: string;
    body: string;
    lang: string;
    published: string;
    fetched: string;
    author: string;
    guid: string;
    kind: string;
    updated: string | null;
  }>(
    `SELECT id, source, url, title, body, lang, published, fetched, author, guid, kind, updated
     FROM latest_entries
     WHERE source = ? AND (id = ? OR guid = ?)
     ORDER BY fetched DESC LIMIT 1`,
    [feedRow.id, key, key],
  );
  if (!row) throw new PushError(`没有这个条目：${key}`);
  return { feed: feedRow, entry: rowToEntry(row) };
}

export async function feedEntries(
  db: Db,
  fid: string,
  limit: number | null = null,
): Promise<{ title: string; entries: Entry[]; feed: FeedRow | null }> {
  let title: string;
  let row: FeedRow | null = null;
  let where = "";
  const params: SqlValue[] = [];
  if (fid === "all") {
    title = "全部推送";
  } else {
    row = await resolveFeed(db, fid);
    title = row.name;
    where = "WHERE source = ?";
    params.push(row.id);
  }
  const lim = limit === null ? -1 : limit;
  params.push(lim);
  const rows = await db.all<{
    id: string;
    source: string;
    url: string;
    title: string;
    body: string;
    lang: string;
    published: string;
    fetched: string;
    author: string;
    guid: string;
    kind: string;
    updated: string | null;
  }>(
    `SELECT id, source, url, title, body, lang, published, fetched, author, guid, kind, updated
     FROM latest_entries ${where}
     ORDER BY published DESC, fetched DESC, id ASC LIMIT ?`,
    params,
  );
  return { title, entries: rows.map(rowToEntry), feed: row };
}

function xmlEscape(value: string): string {
  return String(value ?? "").replace(/[&<>]/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return ch;
    }
  });
}

function xmlAttr(value: string): string {
  return String(value ?? "").replace(/[&<>"\t\n\r]/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "\t":
        return "&#9;";
      case "\n":
        return "&#10;";
      case "\r":
        return "&#13;";
      default:
        return ch;
    }
  });
}

function atomEntry(e: Entry, channelName: string): string {
  const ts = outStamp(e.published);
  const upd = outStamp(e.updated || e.published);
  const kind = xmlEscape(e.kind || "article");
  return (
    "  <entry>\n" +
    `    <id>${xmlEscape(e.id)}</id>\n` +
    `    <title>${xmlEscape(e.title)}</title>\n` +
    `    <link rel="alternate" type="text/html" href="${xmlAttr(e.url)}"/>\n` +
    `    <published>${ts}</published>\n` +
    `    <updated>${upd}</updated>\n` +
    `    <author><name>${xmlEscape(e.author || channelName)}</name></author>\n` +
    `    <category term="${kind}"/>\n` +
    `    <content type="html">${xmlEscape(e.body)}</content>\n` +
    "  </entry>\n"
  );
}

function feedUpdated(entries: Entry[], fallback: string): string {
  let best = "";
  for (const e of entries) {
    const cand = e.updated || e.published;
    if (cand > best) best = cand;
  }
  return outStamp(best || fallback || new Date().toISOString());
}

export function renderAtomHtml(
  title: string,
  fid: string,
  entries: Entry[],
  site: SiteConfig,
  base: string,
  fallbackUpdated = "",
): string {
  const selfPath = feedPath(fid, ".atom");
  const altPath = pagePath(fid);
  const baseClean = base ? base.replace(/\/+$/, "") : "";
  const selfLink = baseClean + selfPath;
  const altLink = baseClean + altPath;
  const icon = site.icon;
  const head =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">\n' +
    `  <title>${xmlEscape(title)}</title>\n` +
    (icon ? `  <icon>${xmlEscape(icon)}</icon>\n` : "") +
    "  <subtitle>FeedDrop：原样发布外部推送的内容</subtitle>\n" +
    `  <id>urn:feeddrop:feed:${xmlEscape(selfPath)}</id>\n` +
    `  <link rel="self" type="application/atom+xml" href="${xmlAttr(selfLink)}"/>\n` +
    `  <link rel="alternate" type="text/html" href="${xmlAttr(altLink)}"/>\n` +
    `  <updated>${feedUpdated(entries, fallbackUpdated)}</updated>\n` +
    "  <generator>feeddrop</generator>\n";
  const body = entries.map((e) => atomEntry(e, title)).join("");
  return head + body + "</feed>\n";
}

export function renderJsonText(
  title: string,
  fid: string,
  entries: Entry[],
  site: SiteConfig,
  base: string,
): string {
  const baseClean = base ? base.replace(/\/+$/, "") : "";
  const meta = {
    title,
    self_link: baseClean + feedPath(fid, ".atom"),
    json_link: baseClean + feedPath(fid, ".json"),
    page_link: baseClean + pagePath(fid),
    icon: site.icon,
  };
  const recs = entries.map(composeEntry);
  return jsonFeed(meta, recs, "FeedDrop：原样发布外部推送的内容");
}

export async function renderAtom(
  db: Db,
  site: SiteConfig,
  fid: string,
  base = "",
  limit?: number,
): Promise<string> {
  const lim = limit ?? (fid === "all" ? ALL_LIMIT : FEED_LIMIT);
  const { title, entries, feed: row } = await feedEntries(db, fid, lim);
  const canonical = fid === "all" ? "all" : row?.id ?? fid;
  return renderAtomHtml(title, canonical, entries, site, base, row?.last_push || row?.created || "");
}

export async function renderJson(
  db: Db,
  site: SiteConfig,
  fid: string,
  base = "",
  limit?: number,
): Promise<string> {
  const lim = limit ?? (fid === "all" ? ALL_LIMIT : FEED_LIMIT);
  const { title, entries, feed: row } = await feedEntries(db, fid, lim);
  const canonical = fid === "all" ? "all" : row?.id ?? fid;
  return renderJsonText(title, canonical, entries, site, base);
}

// ---------------------------------------------------------------- feed response cache
export interface FeedPayload {
  body: string;
  etag: string;
  contentType: string;
}

export async function etagFor(body: string): Promise<string> {
  return `"${(await sha256Hex(body)).slice(0, 32)}"`;
}

async function renderAndCache(
  db: Db,
  site: SiteConfig,
  fid: string,
  format: "atom" | "json",
  base: string,
  store: boolean,
): Promise<FeedPayload> {
  const lim = fid === "all" ? ALL_LIMIT : FEED_LIMIT;
  const { title, entries, feed: row } = await feedEntries(db, fid, lim);
  const canonical = fid === "all" ? "all" : row?.id ?? fid;
  const body =
    format === "atom"
      ? renderAtomHtml(title, canonical, entries, site, base, row?.last_push || row?.created || "")
      : renderJsonText(title, canonical, entries, site, base);
  const etag = await etagFor(body);
  if (store && body.length <= CACHE_MAX_CHARS) {
    try {
      await db.run(
        `INSERT INTO feed_cache (feed_key, format, body, etag, base_url, icon, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(feed_key, format) DO UPDATE SET
           body = excluded.body, etag = excluded.etag, base_url = excluded.base_url,
           icon = excluded.icon, updated_at = excluded.updated_at`,
        [canonical, format, body, etag, base, site.icon, new Date().toISOString()],
      );
    } catch {
      // Cache is an optimization; never fail feed output because of it.
      try {
        await db.run("DELETE FROM feed_cache WHERE feed_key = ? AND format = ?", [canonical, format]);
      } catch {
        // ignore
      }
    }
  } else if (!store) {
    // leave whatever was there
  } else {
    await db.run("DELETE FROM feed_cache WHERE feed_key = ? AND format = ?", [canonical, format]);
  }
  const contentType =
    format === "atom"
      ? "application/atom+xml; charset=utf-8"
      : "application/feed+json; charset=utf-8";
  return { body, etag, contentType };
}

export async function getFeedPayload(
  db: Db,
  site: SiteConfig,
  fid: string,
  format: "atom" | "json",
  base: string,
): Promise<FeedPayload> {
  let canonical: string;
  if (fid === "all") {
    canonical = "all";
  } else {
    const row = await resolveFeed(db, fid);
    canonical = row.id;
  }
  const cached = await db.first<{ body: string; etag: string; base_url: string; icon: string }>(
    `SELECT body, etag, base_url, icon FROM feed_cache
     WHERE feed_key = ? AND format = ? LIMIT 1`,
    [canonical, format],
  );
  const contentType =
    format === "atom"
      ? "application/atom+xml; charset=utf-8"
      : "application/feed+json; charset=utf-8";
  if (cached && cached.base_url === base && cached.icon === site.icon) {
    return { body: cached.body, etag: cached.etag, contentType };
  }
  return renderAndCache(db, site, canonical, format, base, true);
}

/** Called after a successful ingest: update cache for the feed and all.feed. */
export async function refreshFeedCaches(
  db: Db,
  site: SiteConfig,
  feedId: string,
  base: string,
): Promise<void> {
  for (const fid of [feedId, "all"]) {
    for (const format of ["atom", "json"] as const) {
      const lim = fid === "all" ? ALL_LIMIT : FEED_LIMIT;
      try {
        const statParams: SqlValue[] = [];
        let where = "";
        if (fid !== "all") {
          where = "WHERE source = ?";
          statParams.push(fid);
        }
        statParams.push(lim);
        const stat = await db.first<{ n: number; bytes: number }>(
          `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(body)), 0) AS bytes FROM (
             SELECT body FROM latest_entries ${where}
             ORDER BY published DESC, fetched DESC, id ASC LIMIT ?
           )`,
          statParams,
        );
        if (Number(stat?.bytes ?? 0) > PRERENDER_BYTES) {
          await db.run("DELETE FROM feed_cache WHERE feed_key = ? AND format = ?", [fid, format]);
          continue;
        }
        await renderAndCache(db, site, fid, format, base, true);
      } catch {
        try {
          await db.run("DELETE FROM feed_cache WHERE feed_key = ? AND format = ?", [fid, format]);
        } catch {
          // ignore
        }
      }
    }
  }
}

export async function invalidateFeedCache(db: Db, feedId: string): Promise<void> {
  await db.run("DELETE FROM feed_cache WHERE feed_key = ?", [feedId]);
}

