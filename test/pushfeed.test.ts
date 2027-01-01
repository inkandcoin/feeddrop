import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_LIMIT,
  PushError,
  client,
  clientsPublic,
  createFeed,
  deleteClient,
  deleteFeed,
  feed,
  feedEntries,
  feedsPublic,
  getFeedPayload,
  registerClient,
  renderAtom,
  renderJson,
  updateFeed,
} from "../src/pushfeed.ts";
import { accept } from "../src/ingest.ts";
import { NOW, blankSite, countRows, withDb } from "./helpers.ts";

test("client and feed lifecycle", async () => {
  await withDb(async (db) => {
    const cl = await registerClient(db, "Mac 采集器", "tok1");
    assert.equal(cl.name, "Mac 采集器");
    assert.equal(cl.kind, "push");
    const reader = await registerClient(db, "Reader", "tok3", "read");
    assert.equal(reader.kind, "read");
    assert.equal((await clientsPublic(db)).find((c) => c.id === reader.id)?.kind, "read");

    const f1 = await createFeed(db, "少数派", cl.id);
    assert.equal(f1.created, true);
    const f1Again = await createFeed(db, "少数派", cl.id);
    assert.equal(f1Again.created, false);
    assert.equal(f1Again.row.id, f1.row.id);

    const cl2 = await registerClient(db, "Linux 采集器", "tok2");
    await assert.rejects(() => createFeed(db, "少数派", cl2.id), PushError);

    await deleteClient(db, cl.id);
    const after = await feed(db, f1.row.id);
    assert.ok(after && after.client === "");
    assert.equal(await client(db, cl.id), null);

    const renamed = await updateFeed(db, f1.row.id, { name: "少数派 2", disabled: true });
    assert.equal(renamed.name, "少数派 2");
    assert.equal(renamed.disabled, 1);
  });
});

test("client public aggregates last push and feed counts", async () => {
  await withDb(async (db) => {
    const cl = await registerClient(db, "Mac 采集器", "tok1");
    const f1 = await createFeed(db, "FeedA", cl.id);
    const f2 = await createFeed(db, "FeedB", cl.id);
    await db.run("UPDATE feeds SET last_push = ? WHERE id = ?", ["2026-11-08T12:00:00Z", f1.row.id]);
    const rows = await clientsPublic(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.feeds, 2);
    assert.equal(rows[0]?.last_push, "2026-11-08T12:00:00Z");
    assert.ok(f2.row.id);
  });
});

test("feed delete preserves log", async () => {
  await withDb(async (db) => {
    const f = await createFeed(db, "测试源");
    await accept(
      f.row.id,
      { url: "https://e.com/1", title: "One", body_html: "<p>hi</p>" },
      db,
      { now: NOW },
    );
    await deleteFeed(db, f.row.id);
    assert.equal(await feed(db, f.row.id), null);

    const f2 = await createFeed(db, "测试源");
    assert.equal(f2.created, true);
    assert.notEqual(f2.row.id, f.row.id);
    const { entries } = await feedEntries(db, f2.row.id);
    assert.deepEqual(entries, []);
    // History remains in the append-only table.
    assert.equal(await countRows(db, "SELECT COUNT(*) AS n FROM entries WHERE source = ?", [f.row.id]), 1);
    // all feed still includes historical entries (like the original log).
    const all = await feedEntries(db, "all");
    assert.equal(all.entries.length, 1);
  });
});

test("atom and json feed output", async () => {
  await withDb(async (db) => {
    const site = blankSite("https://drop.example.com");
    const f = await createFeed(db, "我的订阅");
    await accept(
      f.row.id,
      {
        url: "https://e.com/post?utm_source=x",
        title: "Hello & World",
        body_html: "<p>正文内容</p>",
        author: "Alice",
        kind: "thread",
        published: "2026-11-08T10:00:00Z",
      },
      db,
      { now: NOW },
    );

    const atom = await renderAtom(db, site, f.row.id, "https://drop.example.com");
    assert.match(atom, /<title>我的订阅<\/title>/);
    assert.match(atom, /<title>Hello &amp; World<\/title>/);
    assert.match(atom, /<category term="thread"\/>/);
    assert.match(atom, /<author><name>Alice<\/name><\/author>/);
    assert.match(atom, /<link rel="alternate" type="text\/html" href="https:\/\/e\.com\/post"\/>/);
    assert.match(atom, /<link rel="self" type="application\/atom\+xml" href="https:\/\/drop\.example\.com\/u\/[a-f0-9]+\.atom"\/>/);
    assert.match(atom, /<content type="html">&lt;p&gt;正文内容&lt;\/p&gt;<\/content>/);
    assert.ok(atom.endsWith("</feed>\n"));

    const jsonText = await renderJson(db, site, f.row.id, "https://drop.example.com");
    const doc = JSON.parse(jsonText);
    assert.equal(doc.version, "https://jsonfeed.org/version/1.1");
    assert.equal(doc.title, "我的订阅");
    assert.equal(doc.items.length, 1);
    assert.equal(doc.items[0].url, "https://e.com/post");
    assert.equal(doc.items[0].title, "Hello & World");
    assert.deepEqual(doc.items[0].authors, [{ name: "Alice" }]);
    assert.ok("date_modified" in doc.items[0]); // updated (fetched now) differs from published
    assert.ok(jsonText.endsWith("\n"));
  });
});

test("feed output cache and etag", async () => {
  await withDb(async (db) => {
    const site = blankSite("https://drop.example.com");
    const f = await createFeed(db, "缓存测试");
    await accept(
      f.row.id,
      { url: "https://e.com/1", title: "One", body_html: "<p>hello</p>" },
      db,
      { now: NOW },
    );
    const p1 = await getFeedPayload(db, site, f.row.id, "atom", "https://drop.example.com");
    const p2 = await getFeedPayload(db, site, f.row.id, "atom", "https://drop.example.com");
    assert.equal(p1.etag, p2.etag);
    assert.equal(p1.body, p2.body);
    assert.equal(p1.contentType, "application/atom+xml; charset=utf-8");

    const cached = await db.first<{ etag: string }>(
      "SELECT etag FROM feed_cache WHERE feed_key = ? AND format = 'atom'",
      [f.row.id],
    );
    assert.equal(cached?.etag, p1.etag);

    // Different base URL invalidates cached body links.
    const p3 = await getFeedPayload(db, site, f.row.id, "atom", "https://other.example.com");
    assert.ok(p3.body.includes("https://other.example.com/u/"));
    assert.notEqual(p3.etag, p1.etag);
  });
});

test("feeds public reports stats, sample, and URLs", async () => {
  await withDb(async (db) => {
    const site = blankSite();
    const f = await createFeed(db, "Public Feed");
    await accept(
      f.row.id,
      [
        {
          url: "https://e.com/1",
          title: "One",
          body_html: "<p>hello world</p>",
          published: "2026-11-08T10:00:00Z",
        },
        {
          url: "https://e.com/2",
          title: "Two",
          body_html: "<p>second</p>",
          published: "2026-11-08T11:00:00Z",
        },
      ],
      db,
      { now: NOW },
    );
    const rows = await feedsPublic(db, site, "https://drop.example.com");
    assert.equal(rows.length, 1);
    const r = rows[0]!;
    assert.equal(r.entries, 2);
    assert.equal(r.oldest, "2026-11-08");
    assert.match(r.newest, /^2026-11-08T12:00:00Z$/);
    assert.equal(r.ingest, `https://drop.example.com/api/ingest/${f.row.id}`);
    assert.equal(r.feed, `https://drop.example.com/u/${f.row.id}.atom`);
    assert.equal(r.json, `https://drop.example.com/u/${f.row.id}.json`);
    assert.equal(r.sample.length, 2);
    assert.equal(r.sample[0]?.title, "Two");
    assert.equal(r.sample[0]?.excerpt, "second");

    const empty = await createFeed(db, "Empty");
    const rows2 = await feedsPublic(db, site, "");
    const e = rows2.find((x) => x.id === empty.row.id);
    assert.equal(e?.entries, 0);
    assert.equal(e?.oldest, "");
    assert.equal(e?.ingest, `/api/ingest/${empty.row.id}`);

    const tokRows = await feedsPublic(db, site, "https://drop.example.com", null, {
      readToken: "rtok",
      ingestToken: "ptok",
    });
    const tr = tokRows.find((x) => x.id === f.row.id)!;
    assert.equal(tr.feed, `https://drop.example.com/u/${f.row.id}.atom?token=rtok`);
    assert.equal(tr.json, `https://drop.example.com/u/${f.row.id}.json?token=rtok`);
    assert.equal(tr.ingest, `https://drop.example.com/api/ingest/${f.row.id}?token=ptok`);
  });
});

test("all feed has a cap", async () => {
  await withDb(async (db) => {
    const site = blankSite();
    const f = await createFeed(db, "Many");
    for (let i = 0; i < ALL_LIMIT + 5; i++) {
      await accept(
        f.row.id,
        { url: `https://e.com/${i}`, body_html: `<p>${i}</p>` },
        db,
        { now: NOW },
      );
    }
    const all = await feedEntries(db, "all", ALL_LIMIT);
    assert.equal(all.entries.length, ALL_LIMIT);
    assert.equal(all.title, "全部推送");
    const atom = await renderAtom(db, site, f.row.id, "");
    assert.ok(atom.includes("<entry>"));
  });
});
