/** Ingest: validate an external pushed item into an Entry and append it to SQLite. */

import {
  ALLOWED_FIELDS,
  KINDS,
  MAX_BODY,
  MAX_ROWS,
  canonicalUrl,
  contentHash,
  entryId,
  iso,
  outStamp,
  parseTime,
} from "./contract.ts";
import { textToHtml } from "./emit.ts";
import { detectLang, normalizeLang } from "./lang.ts";
import type { Db, DbStatement, EntryWithHash, SqlValue } from "./types.ts";

export class IngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IngestError";
  }
}

export interface IngestReport {
  source_id: string;
  accepted: number;
  updated: number;
  duplicated: number;
  rejected: Array<{ index?: number; file?: string; error: string }>;
}

function pyList(values: readonly string[]): string {
  return `[${[...values].map((v) => `'${v}'`).join(", ")}]`;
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

export async function normalize(
  sourceId: string,
  raw: unknown,
  now: Date,
): Promise<EntryWithHash> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new IngestError("每条必须是一个 JSON 对象");
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(ALLOWED_FIELDS);
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k));
  if (unknown.includes("derived")) {
    throw new IngestError("不接受 derived：入站仅接收原始内容");
  }
  if (unknown.length) {
    const sortedUnknown = unknown.sort();
    const sortedAllowed = [...ALLOWED_FIELDS].sort();
    throw new IngestError(`未知字段 ${pyList(sortedUnknown)}（可用: ${pyList(sortedAllowed)}）`);
  }

  const rawUrl = pyStr(obj.url).trim();
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new IngestError("需要 http(s) 的 url");
  }
  let url: string;
  let canonical: string;
  try {
    canonical = canonicalUrl(rawUrl);
    const raw = new URL(rawUrl);
    url = canonical + raw.hash;
  } catch {
    throw new IngestError("需要 http(s) 的 url");
  }

  let body = pyStr(obj.body_html || obj.body).trim();
  if (!body) body = textToHtml(pyStr(obj.text));
  if (!body.trim()) {
    throw new IngestError("没有正文：body_html / body / text 里至少给一个");
  }
  if (body.length > MAX_BODY) {
    throw new IngestError(`正文太大（${body.length} 字符 > ${MAX_BODY}）`);
  }

  const title = pyStr(obj.title).split(/\s+/).filter(Boolean).join(" ") || url;
  const kind = pyStr(obj.kind).trim().toLowerCase();
  if (kind && !(KINDS as readonly string[]).includes(kind)) {
    throw new IngestError(`kind 只能是 ${pyList([...KINDS].sort())}`);
  }
  const lang = normalizeLang(pyStr(obj.lang)) || detectLang(`${title} ${body.slice(0, 400)}`) || "";
  const guid = pyStr(obj.guid).trim() || canonical;

  const nowMs = now.getTime();
  const publishedDate = parseTime(obj.published, nowMs);
  const published = iso(new Date(Math.min(publishedDate.getTime(), nowMs)));
  const nowIso = iso(now);
  const entry: EntryWithHash = {
    id: await entryId(sourceId, guid, "push"),
    source: sourceId,
    url,
    title,
    body,
    lang,
    published,
    fetched: nowIso,
    author: pyStr(obj.author).trim(),
    guid,
    kind: kind || "article",
    updated: nowIso,
    contentHash: "",
  };
  entry.contentHash = await contentHash(entry);
  return entry;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonText(text: string): unknown {
  return JSON.parse(text);
}

/** Accept JSON array, single object, {"entries": [...]} and JSONL text. */
export function parseRows(payload: unknown): unknown[] {
  let parsed: unknown;
  if (typeof payload === "string") {
    const text = payload.trim();
    if (!text) return [];
    if (text.startsWith("[") || text.startsWith("{")) {
      try {
        parsed = parseJsonText(text);
      } catch {
        try {
          parsed = text
            .split(/\r?\n/)
            .filter((x) => x.trim())
            .map((x) => parseJsonText(x));
        } catch (err) {
          throw new IngestError(`不是合法的 JSON / JSONL：${(err as Error).message}`);
        }
      }
    } else {
      try {
        parsed = text
          .split(/\r?\n/)
          .filter((x) => x.trim())
          .map((x) => parseJsonText(x));
      } catch (err) {
        throw new IngestError(`不是合法的 JSON / JSONL：${(err as Error).message}`);
      }
    }
    if (isPlainObject(parsed) && Array.isArray(parsed.entries)) return parsed.entries;
    return Array.isArray(parsed) ? parsed : [parsed];
  }
  if (Array.isArray(payload)) return payload;
  if (isPlainObject(payload) && Array.isArray(payload.entries)) return payload.entries;
  return [payload];
}

function appendStatements(fresh: EntryWithHash[]): DbStatement[] {
  const statements: DbStatement[] = [];
  for (const e of fresh) {
    const common: SqlValue[] = [
      e.url,
      e.title,
      e.body,
      e.lang,
      e.published,
      e.fetched,
      e.fetched.slice(0, 10),
      e.author,
      e.guid,
      e.kind,
      e.updated,
      e.contentHash,
    ];
    statements.push({
      sql: `INSERT INTO entries
        (id, source, url, title, body, lang, published, fetched, fetched_day,
         author, guid, kind, updated, content_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [e.id, e.source, ...common],
    });
    statements.push({
      sql: `INSERT INTO latest_entries
        (source, id, url, title, body, lang, published, fetched, fetched_day,
         author, guid, kind, updated, content_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, id) DO UPDATE SET
          url = excluded.url, title = excluded.title, body = excluded.body,
          lang = excluded.lang, published = excluded.published, fetched = excluded.fetched,
          fetched_day = excluded.fetched_day, author = excluded.author, guid = excluded.guid,
          kind = excluded.kind, updated = excluded.updated, content_hash = excluded.content_hash`,
      params: [e.source, e.id, ...common],
    });
  }
  return statements;
}

export async function accept(
  sourceId: string,
  payload: unknown,
  db: Db,
  opts: { now?: Date; logDir?: string } = {},
): Promise<IngestReport> {
  const now = opts.now ?? new Date();
  let rows: unknown[];
  try {
    rows = parseRows(payload);
  } catch (err) {
    if (err instanceof IngestError) throw err;
    throw new IngestError(`不是合法的 JSON / JSONL：${(err as Error).message}`);
  }
  if (!rows.length) throw new IngestError("请求体里没有条目");
  if (rows.length > MAX_ROWS) {
    throw new IngestError(`一次最多 ${MAX_ROWS} 条，收到 ${rows.length}`);
  }

  const oldRows = await db.all<{ id: string; content_hash: string; url: string }>(
    "SELECT id, content_hash, url FROM latest_entries WHERE source = ?",
    [sourceId],
  );
  const existing = new Map<string, { contentHash: string; url: string }>();
  for (const row of oldRows) {
    existing.set(row.id, { contentHash: row.content_hash, url: row.url });
  }

  const fresh: EntryWithHash[] = [];
  const rejected: IngestReport["rejected"] = [];
  let created = 0;
  let updated = 0;
  let duplicated = 0;

  for (let i = 0; i < rows.length; i++) {
    let e: EntryWithHash;
    try {
      e = await normalize(sourceId, rows[i], now);
    } catch (err) {
      if (err instanceof IngestError) {
        rejected.push({ index: i, error: err.message });
        continue;
      }
      throw err;
    }
    const old = existing.get(e.id);
    if (old && old.contentHash === e.contentHash && old.url === e.url) {
      duplicated++;
      continue;
    }
    fresh.push(e);
    existing.set(e.id, { contentHash: e.contentHash, url: e.url });
    if (!old) created++;
    else updated++;
  }

  if (fresh.length) await db.batch(appendStatements(fresh));

  return {
    source_id: sourceId,
    accepted: created,
    updated,
    duplicated,
    rejected,
  };
}

export async function status(
  sourceId: string,
  db: Db,
  limit = 8,
): Promise<{
  source_id: string;
  count: number;
  latest: Array<{
    id: string;
    title: string;
    url: string;
    kind: string;
    published: string;
    fetched: string;
    updated: string | null;
    words: number;
  }>;
}> {
  const countRow = await db.first<{ n: number }>(
    "SELECT COUNT(*) AS n FROM latest_entries WHERE source = ?",
    [sourceId],
  );
  const rows = await db.all<{
    id: string;
    title: string;
    url: string;
    kind: string;
    published: string;
    fetched: string;
    updated: string | null;
    body: string;
  }>(
    `SELECT id, title, url, kind, published, fetched, updated, body
     FROM latest_entries WHERE source = ?
     ORDER BY fetched DESC, id ASC LIMIT ?`,
    [sourceId, limit],
  );
  return {
    source_id: sourceId,
    count: Number(countRow?.n ?? 0),
    latest: rows.map((e) => ({
      id: e.id,
      title: e.title,
      url: e.url,
      kind: e.kind,
      published: outStamp(e.published),
      fetched: outStamp(e.fetched),
      updated: e.updated ? outStamp(e.updated) : null,
      words: e.body.length,
    })),
  };
}

export interface EntryRow {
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
}

/** Load window entries from the append-only history table, latest fetched per id. */
export async function loadEntries(
  db: Db,
  opts: { days?: number | null; now?: Date; source?: string | null } = {},
): Promise<EntryRow[]> {
  const days = opts.days === undefined ? 30 : opts.days;
  const now = opts.now ?? new Date();
  const params: SqlValue[] = [];
  const where: string[] = [];
  if (opts.source) {
    where.push("source = ?");
    params.push(opts.source);
  }
  if (days !== null) {
    const cutoff = new Date(now.getTime() - days * 86400_000).toISOString().slice(0, 10);
    where.push("fetched_day >= ?");
    params.push(cutoff);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = await db.all<EntryRow & { rn: number }>(
    `WITH ranked AS (
       SELECT id, source, url, title, body, lang, published, fetched, author, guid, kind, updated,
              ROW_NUMBER() OVER (PARTITION BY id ORDER BY fetched DESC, seq DESC) AS rn
       FROM entries ${whereSql}
     )
     SELECT id, source, url, title, body, lang, published, fetched, author, guid, kind, updated
     FROM ranked WHERE rn = 1`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    source: r.source,
    url: r.url,
    title: r.title,
    body: r.body,
    lang: r.lang,
    published: r.published,
    fetched: r.fetched,
    author: r.author,
    guid: r.guid,
    kind: r.kind,
    updated: r.updated ?? null,
  }));
}
