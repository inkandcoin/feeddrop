import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalUrl,
  cjkCount,
  entryId,
  parseTime,
  wordCount,
} from "../src/contract.ts";
import { detectLang, normalizeLang } from "../src/lang.ts";
import { escapeHtml, lengthLabel, plain, textToHtml } from "../src/emit.ts";

test("canonical url strips tracking params and fragment", () => {
  assert.equal(
    canonicalUrl("https://EXAMPLE.com/post?utm_source=x&a=1&fbclid=2&a=2#frag"),
    "https://example.com/post?a=1&a=2",
  );
  assert.equal(canonicalUrl("https://e.com/p?ref=abc&share_x=1&keep="), "https://e.com/p?keep=");
});

test("entry id is stable sha1 prefix", async () => {
  const a = await entryId("abc123def456", "https://e.com/a");
  const b = await entryId("abc123def456", "https://e.com/a");
  assert.equal(a, b);
  assert.match(a, /^push:[0-9a-f]{16}$/);
});

test("lang normalize and detect", () => {
  assert.equal(normalizeLang("zh_CN"), "zh");
  assert.equal(normalizeLang("EN-us"), "en");
  assert.equal(normalizeLang("chs"), "zh");
  assert.equal(detectLang("这是一段比较长的中文标题内容"), "zh");
  assert.equal(detectLang("Hello world this is English"), "en");
  assert.equal(detectLang("短"), "");
});

test("text helpers", () => {
  const html = textToHtml("a <b>\n\n第二段");
  assert.equal(html, "<p>a &lt;b&gt;</p><p>第二段</p>");
  assert.equal(plain("<p>a &amp; b</p>"), " a & b ");
  assert.equal(escapeHtml(`<&>"'`), "&lt;&amp;&gt;&quot;&#x27;");
  assert.equal(wordCount("hello world don't 42"), 3);
  assert.equal(cjkCount("你好 abc 世界"), 4);
  assert.equal(lengthLabel({ cjk: 12000, words: 10 }, "zh-CN"), "1.2 万字");
  assert.equal(lengthLabel({ cjk: 5, words: 100 }, "en"), "100 words");
});

test("parse time accepts epoch, naive ISO, and invalid", () => {
  const now = Date.parse("2026-11-08T12:00:00Z");
  assert.equal(parseTime(1700000000, now).toISOString(), "2023-11-14T22:13:20.000Z");
  assert.equal(parseTime("2019-03-02T00:00:00", now).toISOString(), "2019-03-02T00:00:00.000Z");
  assert.equal(parseTime("not-a-date", now).toISOString(), new Date(now).toISOString());
  assert.equal(parseTime(0, now).toISOString(), new Date(now).toISOString());
});
