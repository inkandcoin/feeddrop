/** Server-rendered pages shared by Node and Workers (client dashboard + uninitialized page). */

import { escapeHtml as esc } from "./emit.ts";
import type { PublicFeed } from "./pushfeed.ts";

export interface ClientPublic {
  id: string;
  name: string;
  created: string;
  token_id: string;
  feeds: number;
  last_push: string;
}

function ago(iso: string): string {
  if (!iso) return "";
  let t = new Date(iso);
  if (Number.isNaN(t.getTime())) {
    t = new Date(String(iso).replace(" ", "T"));
  }
  if (Number.isNaN(t.getTime())) return iso.slice(0, 16);
  const sec = (Date.now() - t.getTime()) / 1000;
  if (sec < 60) return "刚刚";
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  return `${Math.floor(sec / 86400)} 天前`;
}

export function noUserPageHtml(message: string): string {
  return (
    "<!doctype html><html lang=zh-CN><meta charset=utf-8>" +
    "<title>FeedDrop · 未初始化</title>" +
    "<body style='font:14px/1.6 system-ui;max-width:520px;margin:80px auto;padding:0 20px'>" +
    "<h2>还没有设置用户</h2>" +
    `<p>${esc(message)}</p>` +
    "</body></html>"
  );
}

const CLIENT_PAGE_CSS = `.cf-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
.cf-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cf-nm{font-weight:650;font-size:16px;color:var(--fg);text-decoration:none}
.cf-nm:hover{color:var(--accent);text-decoration:none}
.cf-nm::after{content:" ↗";font-size:.8em;color:var(--dim)}
.cf-meta{color:var(--fg-2);font-size:12.5px;margin-top:4px;word-break:break-all}
.cf-acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.pv{list-style:none;margin:12px 0 0;padding:0;border-top:1px solid var(--line)}
.pv li{padding:8px 0;font-size:13px;border-bottom:1px solid var(--line)}
.pv li:last-child{border-bottom:0;padding-bottom:0}
.pv .t{color:var(--fg);font-weight:500;text-decoration:none}
.pv .t:hover{color:var(--accent)}
.pv .d{color:var(--dim);font-size:11.5px;margin-left:6px;font-family:var(--font-mono)}
.pv .x{color:var(--fg-2);font-size:12px;margin-top:3px;line-height:1.5}`;

const CLIENT_PAGE_SCRIPT = `(function () {
  const { t, when, copy, toast, esc } = window.FD;
  const st = document.getElementById('client-stats');
  if (st) {
    const tok = st.dataset.token || t('common.none');
    st.innerHTML = \`<span><b>\${st.dataset.feeds}</b> \${esc(t('home.stat_feeds_unit'))}</span>\`
      + \`<span>\${esc(t('home.total_entries', { n: st.dataset.total }))}</span>\`
      + \`<span>\${esc(t('home.last_push', { when: when(st.dataset.last) }))}</span>\`
      + \`<span>\${esc(t('home.token_label'))} <code class="fd-code">\${esc(tok)}</code></span>\`;
  }
  document.querySelectorAll('[data-feed-meta]').forEach(el => {
    const n = el.dataset.entries || '0';
    const oldest = el.dataset.oldest ? t('home.feed_oldest', { date: el.dataset.oldest }) : '';
    const last = t('home.feed_last', { when: when(el.dataset.last) });
    el.textContent = t('home.feed_meta', { n }) + oldest + last;
  });
  document.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    const ok = await copy(b.dataset.copy);
    toast(ok ? t('common.copied', { val: b.dataset.copy }) : t('common.copy_fail'), !ok);
  });
})();`;

export function clientPageHtml(cl: ClientPublic, feeds: PublicFeed[]): string {
  const total = feeds.reduce((sum, f) => sum + Number(f.entries || 0), 0);
  const stats =
    `<span><b>${feeds.length}</b> 条 feed</span>` +
    `<span>共 <b>${total}</b> 条内容</span>` +
    `<span>最近推送 <b>${esc(ago(cl.last_push) || "从未")}</b></span>` +
    `<span>令牌 <code class="fd-code">${esc(cl.token_id || "无")}</code></span>`;
  const cards: string[] = [];
  for (const f of feeds) {
    const untitled = '<span data-i18n="common.untitled">（无标题）</span>';
    const sample = (f.sample || [])
      .map(
        (e) =>
          `<li><a class="t" href="${esc(e.url || "")}" target="_blank" ` +
          `rel="noreferrer">${esc(e.title || "") || untitled}</a>` +
          `<span class="d">${esc(e.published || "")}</span>` +
          (e.excerpt ? `<div class="x">${esc(e.excerpt || "")}</div>` : "") +
          "</li>",
      )
      .join("");
    cards.push(
      `<div class="fd-card${f.disabled ? " off" : ""}">` +
        `<div class="cf-head"><div>` +
        `<div class="cf-top"><a class="cf-nm" href="/feed/${esc(f.id)}/">${esc(f.name)}</a>` +
        `<span class="fd-badge fd-mono">${esc(f.id)}</span>` +
        (f.disabled ? '<span class="fd-badge bad" data-i18n="home.disabled_badge">已停用</span>' : "") +
        "</div>" +
        `<div class="cf-meta" data-feed-meta data-entries="${f.entries || 0}" ` +
        `data-oldest="${esc(f.oldest || "")}" ` +
        `data-last="${esc(f.last_push || "")}">` +
        `<b>${f.entries || 0}</b> 条` +
        (f.oldest ? ` · 最早 ${esc(f.oldest)}` : "") +
        ` · 最近推送 ${esc(ago(f.last_push) || "从未")}</div>` +
        `<div class="cf-meta">Atom: <code class="fd-code">${esc(f.feed)}</code></div>` +
        "</div>" +
        `<div class="cf-acts">` +
        `<a class="btn sm" href="/feed/${esc(f.id)}/" target="_blank" rel="noreferrer" data-i18n="home.preview">预览</a>` +
        `<button type="button" class="btn sm" data-copy="${esc(f.feed)}" data-i18n="home.copy_atom">复制 Atom</button>` +
        `<button type="button" class="btn sm ghost" data-copy="${esc(f.json)}" data-i18n="home.copy_json">复制 JSON</button>` +
        "</div></div>" +
        (sample ? `<ul class="pv">${sample}</ul>` : "") +
        "</div>",
    );
  }
  const body =
    cards.join("") ||
    '<div class="fd-empty" data-i18n="home.client_empty">这个客户端还没有创建 feed。</div>';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f6f3ec">
<title>FeedDrop · ${esc(cl.name || cl.id || "")}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/base.css">
<script src="/i18n.js"></script>
<script src="/ui.js"></script>
<style>
${CLIENT_PAGE_CSS}
</style></head><body data-nav="feeds">
<header id="fd-nav"></header>
<main class="fd-main">
<div class="fd-head">
  <div><h1>${esc(cl.name || cl.id || "")}</h1><p class="sub"><span data-i18n="home.client_sub">采集客户端</span> · <code class="fd-code">${esc(cl.id || "")}</code></p></div>
  <div class="fd-head-acts"><a class="btn sm" href="/" data-i18n="home.back">← 返回托管列表</a></div>
</div>
<div class="fd-metrics" id="client-stats" data-feeds="${feeds.length}" data-total="${total}" data-last="${esc(cl.last_push || "")}" data-token="${esc(cl.token_id || "")}">${stats}</div>
<div class="fd-sec"><h2 data-i18n="home.client_feeds">托管的 feed</h2></div>${body}
</main>
<script>
${CLIENT_PAGE_SCRIPT}
</script>
</body></html>`;
}

function showcaseTime(iso: string): string {
  if (!iso) return "";
  return iso.slice(0, 16).replace("T", " ") + " UTC";
}

export function showcasePageHtml(feeds: PublicFeed[], lang = "zh-CN"): string {
  const isEn = lang.startsWith("en");
  const labels = isEn
    ? {
        heading: "Showcase",
        sub: "Read-only sample feeds published by FeedDrop · Subscribe with any Atom / JSON Feed reader",
        emptyTitle: "Showcase is being prepared",
        emptyBody:
          "Our showcase collector client will publish sample entries here soon. Check back shortly.",
        preview: "Read preview",
        atom: "Atom",
        json: "JSON",
        entries: (n: number) => `${n} entries`,
        lastPush: (v: string) => (v ? `last push ${v}` : "waiting for first push"),
        samples: "Latest",
        admin: "Admin",
        powered: "Published verbatim · FeedDrop",
      }
    : {
        heading: "示例展示",
        sub: "FeedDrop 公开只读示例源 · 可使用任意 Atom / JSON Feed 阅读器订阅",
        emptyTitle: "示例内容准备中",
        emptyBody: "展示客户端即将推送示例内容，稍后刷新即可查看。",
        preview: "阅读预览",
        atom: "Atom",
        json: "JSON",
        entries: (n: number) => `${n} 条`,
        lastPush: (v: string) => (v ? `最近推送 ${v}` : "等待首次推送"),
        samples: "最新条目",
        admin: "管理",
        powered: "原样发布 · FeedDrop",
      };
  const cards = feeds
    .map((f) => {
      const sample = f.sample.length
        ? `<ul class="sc-sample">${f.sample
            .map(
              (e) =>
                `<li><a href="${esc(e.url || "#")}" target="_blank" rel="noreferrer">${esc(e.title || (isEn ? "(Untitled)" : "（无标题）"))}</a>` +
                `<span class="sc-date">${esc(e.published || "")}</span>` +
                (e.excerpt ? `<div class="sc-excerpt">${esc(e.excerpt)}</div>` : "") +
                "</li>",
            )
            .join("")}</ul>`
        : "";
      return `<section class="sc-card">
  <div class="sc-top">
    <h2>${esc(f.name)}</h2>
    <span class="sc-badge">${esc(f.id)}</span>
  </div>
  <div class="sc-meta">${esc(labels.entries(f.entries))} · ${esc(labels.lastPush(showcaseTime(f.last_push)))}</div>
  <div class="sc-actions">
    <a class="sc-btn primary" href="${esc(f.page)}">${esc(labels.preview)}</a>
    <a class="sc-btn" href="${esc(f.feed)}">${esc(labels.atom)}</a>
    <a class="sc-btn" href="${esc(f.json)}">${esc(labels.json)}</a>
  </div>
  ${sample ? `<div class="sc-samples-title">${esc(labels.samples)}</div>${sample}` : ""}
</section>`;
    })
    .join("\n");
  const body = cards
    ? `<div class="sc-grid">${cards}</div>`
    : `<div class="sc-empty"><h2>${esc(labels.emptyTitle)}</h2><p>${esc(labels.emptyBody)}</p></div>`;
  return `<!doctype html>
<html lang="${esc(lang)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>FeedDrop · ${esc(labels.heading)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{--bg:#f6f3ec;--surface:#fcfaf6;--surface-2:#ece7dc;--fg:#1a1b1e;--fg-2:#43464e;--dim:#595d66;--line:#d8d2c5;--accent:#1c3b57;--coin:#a87424}
@media(prefers-color-scheme:dark){:root{--bg:#1a1b1e;--surface:#23252a;--surface-2:#2c2f36;--fg:#f6f3ec;--fg-2:#c8cdd4;--dim:#989fa9;--line:#343840;--accent:#9bb6cc;--coin:#d9a443}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15.5px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:62rem;margin:0 auto;padding:34px 20px 72px}
header.sc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:26px}
.sc-brand{font-size:13px;font-weight:650;letter-spacing:.04em;color:var(--dim);text-transform:uppercase}
h1{font-size:24px;line-height:1.35;margin:6px 0 4px;letter-spacing:-.015em}
.sc-sub{color:var(--dim);font-size:13px;margin:0}
.sc-grid{display:grid;gap:16px}
.sc-card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:20px 22px}
.sc-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sc-top h2{font-size:18px;margin:0;letter-spacing:-.01em}
.sc-badge{font-family:ui-monospace,Menlo,monospace;font-size:11px;color:var(--dim);background:var(--surface-2);border:1px solid var(--line);border-radius:4px;padding:1px 6px}
.sc-meta{color:var(--fg-2);font-size:12.5px;margin-top:5px}
.sc-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.sc-btn{display:inline-block;font-size:13px;padding:5px 12px;border-radius:6px;border:1px solid var(--line);color:var(--fg);text-decoration:none;background:var(--surface)}
.sc-btn:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.sc-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--surface)}
.sc-btn.primary:hover{opacity:.9;color:var(--surface)}
.sc-samples-title{font-size:12px;color:var(--dim);margin:16px 0 4px;text-transform:uppercase;letter-spacing:.04em}
.sc-sample{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.sc-sample li{padding:8px 0;border-bottom:1px solid var(--line);font-size:13px}
.sc-sample li:last-child{border-bottom:0;padding-bottom:0}
.sc-sample a{color:var(--fg);font-weight:500;text-decoration:none}
.sc-sample a:hover{color:var(--accent)}
.sc-date{color:var(--dim);font-size:11.5px;margin-left:6px;font-family:ui-monospace,Menlo,monospace}
.sc-excerpt{color:var(--fg-2);font-size:12px;margin-top:3px;line-height:1.55}
.sc-empty{border:1px dashed var(--line);border-radius:10px;padding:34px 24px;text-align:center;color:var(--fg-2);background:var(--surface)}
.sc-empty h2{font-size:17px;margin:0 0 8px;color:var(--fg)}
.sc-empty p{margin:0;font-size:13.5px}
footer.sc-foot{margin-top:36px;padding-top:16px;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--dim)}
footer.sc-foot a{color:var(--dim)}
footer.sc-foot a:hover{color:var(--accent)}
</style></head><body><main class="wrap">
<header class="sc-head">
  <div>
    <div class="sc-brand">FeedDrop</div>
    <h1>${esc(labels.heading)}</h1>
    <p class="sc-sub">${esc(labels.sub)}</p>
  </div>
</header>
${body}
<footer class="sc-foot"><span>${esc(labels.powered)}</span><span><a href="/admin">${esc(labels.admin)}</a> · <a href="https://inkandcoin.com/" target="_blank" rel="noopener">Ink &amp; Coin Studio</a></span></footer>
</main></body></html>`;
}
