/** Text helpers and reading page / JSON Feed rendering (Ink & Coin design language). */

import { cjkCount, outStamp, wordCount } from "./contract.ts";
import type { Entry } from "./types.ts";

export const JSON_FEED_VERSION = "https://jsonfeed.org/version/1.1";

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#x27;";
      default:
        return ch;
    }
  });
}

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (m, ent: string) => {
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const cp = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? safeCodePoint(cp) : m;
    }
    if (ent.startsWith("#")) {
      const cp = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) ? safeCodePoint(cp) : m;
    }
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return "\u00a0";
      default:
        return m;
    }
  });
}

function safeCodePoint(cp: number): string {
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}

export function plain(html: string): string {
  return decodeEntities((html || "").replace(/<[^>]+>/g, " "));
}

export function textToHtml(text: string): string {
  const paras = (text || "")
    .replace(/\r\n/g, "\n")
    .split("\n\n")
    .map((p) => p.trim())
    .filter(Boolean);
  return paras.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
}

export interface ComposedEntry {
  id: string;
  url: string;
  title: string;
  body_html: string;
  lang: string;
  published: string;
  updated: string | null;
  author: string;
  kind: string;
  cjk: number;
  words: number;
  anchors: string[];
}

export function composeEntry(entry: Entry): ComposedEntry {
  const text = plain(entry.body);
  const anchors: string[] = [];
  if (entry.guid) {
    anchors.push(entry.guid);
    const dateMatch = /(\d{4}-\d{2}-\d{2})$/.exec(entry.guid);
    if (dateMatch?.[1]) anchors.push(dateMatch[1]);
  }
  return {
    id: entry.id,
    url: entry.url,
    title: entry.title,
    body_html: entry.body,
    lang: entry.lang,
    published: entry.published,
    updated: entry.updated,
    author: entry.author,
    kind: entry.kind,
    cjk: cjkCount(text),
    words: wordCount(text),
    anchors,
  };
}

export function lengthLabel(e: Pick<ComposedEntry, "cjk" | "words">, lang = "zh-CN"): string {
  const cjk = Number(e.cjk || 0);
  const words = Number(e.words || 0);
  if (lang.startsWith("en")) {
    return cjk && cjk >= words ? `${cjk} chars` : `${words} words`;
  }
  if (cjk && cjk >= words) {
    return cjk >= 10000 ? `${(cjk / 10000).toFixed(1)} 万字` : `${cjk} 字`;
  }
  return `${words} 词`;
}

const PAGE = `<!doctype html><html lang="{html_lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{--bg:#f6f3ec;--surface:#fcfaf6;--surface-2:#ece7dc;--fg:#1a1b1e;--fg-2:#43464e;--dim:#595d66;--line:#d8d2c5;--accent:#1c3b57;--coin:#a87424}
@media(prefers-color-scheme:dark){:root{--bg:#1a1b1e;--surface:#23252a;--surface-2:#2c2f36;--fg:#f6f3ec;--fg-2:#c8cdd4;--dim:#989fa9;--line:#343840;--accent:#9bb6cc;--coin:#d9a443}}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);
font:16.5px/1.8 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:40rem;margin:0 auto;padding:28px 20px 88px}
.top-bar{margin-bottom:26px}
h1{font-size:22px;line-height:1.35;margin:0 0 6px;letter-spacing:-0.015em}
.sub{color:var(--dim);font-size:13px}
article{border-top:1px solid var(--line);padding:28px 0}
article h2{font-size:19.5px;line-height:1.45;margin:0 0 8px;letter-spacing:-0.01em}
.meta{color:var(--dim);font-size:12.5px;margin-bottom:18px}
.meta a{color:var(--dim)}
.meta a:hover{color:var(--accent)}
h3{font-size:16.5px;margin:26px 0 8px}
h4{font-size:15px;margin:20px 0 6px}
p{margin:0 0 15px}
ul,ol{margin:0 0 15px;padding-left:22px}
li{margin:4px 0}
blockquote{margin:0 0 16px;padding:4px 0 4px 15px;border-left:3px solid var(--line);color:var(--fg-2)}
blockquote p:last-child{margin:0}
figure{margin:16px 0}
figcaption{color:var(--dim);font-size:12.5px;margin-top:5px}
table{width:100%;border-collapse:collapse;font-size:14px;margin:0 0 16px;display:block;overflow-x:auto}
th,td{border:1px solid var(--line);padding:7px 9px;text-align:left}
code{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:.88em;background:var(--surface-2);
padding:1.5px 5px;border-radius:4px}
pre{overflow:auto;background:var(--surface-2);border:1px solid var(--line);color:var(--fg);padding:13px 14px;border-radius:8px;font-size:13px;line-height:1.6}
pre code{background:none;padding:0;font-size:13px}
hr{border:0;border-top:1px solid var(--line);margin:24px 0}
img{max-width:100%;height:auto;border-radius:6px;margin:10px 0;vertical-align:middle}
img[width="24"]{margin:0 2px 0 0;border-radius:3px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.fd-empty{padding:28px 0;border-top:1px solid var(--line);color:var(--dim);font-size:14px}
.fd-foot{margin-top:40px;padding-top:18px;border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--dim)}
.fd-foot a{color:var(--dim)}
.fd-foot a:hover{color:var(--accent)}
</style></head><body><main>
<div class="top-bar">
  <h1>{title}</h1><div class="sub">{sub}</div>
</div>
{articles}
<footer class="fd-foot"><a href="/">← FeedDrop</a><a href="https://inkandcoin.com/" target="_blank" rel="noopener">Ink &amp; Coin Studio</a></footer>
</main>
</body></html>`;

function formatPageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16) + " UTC";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

export function htmlPage(title: string, sub: string, recs: ComposedEntry[], htmlLang = "zh-CN"): string {
  const isEn = htmlLang.startsWith("en");
  const origLabel = isEn ? "Original ↗" : "原文 ↗";
  const emptyLabel = isEn ? "No entries yet." : "暂无条目。";
  const usedAnchors = new Set<string>();
  const blocks = recs.map((e) => {
    usedAnchors.add(e.id);
    const aliases: string[] = [];
    for (const anchor of e.anchors || []) {
      if (!anchor || usedAnchors.has(anchor)) continue;
      usedAnchors.add(anchor);
      aliases.push(`<span id="${escapeHtml(anchor)}"></span>`);
    }
    const meta: string[] = [formatPageTime(e.published), lengthLabel(e, htmlLang)];
    if (e.author) meta.push(escapeHtml(e.author));
    if (e.url) {
      meta.push(
        `<a href="${escapeHtml(e.url)}" target="_blank" rel="noreferrer">${origLabel}</a>`,
      );
    }
    return `<article id="${escapeHtml(e.id)}">${aliases.join("")}<h2>${escapeHtml(e.title)}</h2><div class="meta">${meta.join(" · ")}</div>${e.body_html}</article>`;
  });
  const articles = blocks.length ? blocks.join("\n") : `<div class="fd-empty">${emptyLabel}</div>`;
  return PAGE.replace("{html_lang}", () => escapeHtml(htmlLang))
    .replace(/\{title\}/g, () => escapeHtml(title))
    .replace("{sub}", () => escapeHtml(sub))
    .replace("{articles}", () => articles);
}

export function jsonFeed(
  meta: {
    title: string;
    page_link: string;
    json_link?: string;
    self_link?: string;
    icon?: string;
  },
  entries: ComposedEntry[],
  subtitle = "",
): string {
  const items = entries.map((e) => {
    const summary = plain(e.body_html).split(/\s+/).filter(Boolean).join(" ").slice(0, 180);
    const item: Record<string, unknown> = {
      id: e.id,
      url: e.url || meta.page_link,
      title: e.title,
      content_html: e.body_html,
      summary,
      date_published: outStamp(e.published),
      language: e.lang || "",
    };
    if (e.updated && e.updated !== e.published) item.date_modified = outStamp(e.updated);
    if (e.author) item.authors = [{ name: e.author }];
    return item;
  });
  const doc: Record<string, unknown> = {
    version: JSON_FEED_VERSION,
    title: meta.title,
    home_page_url: meta.page_link,
    feed_url: meta.json_link || "",
    description: subtitle,
    items,
  };
  if (meta.icon) doc.icon = meta.icon;
  return JSON.stringify(doc, null, 2) + "\n";
}
