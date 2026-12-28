import { test } from "node:test";
import assert from "node:assert/strict";
import { Auth } from "../src/auth.ts";
import { cleanupDemoData } from "../src/demo.ts";
import { accept } from "../src/ingest.ts";
import {
  createFeed,
  feeds,
  feedsPublic,
  getFeedPayload,
  registerClient,
  updateFeed,
} from "../src/pushfeed.ts";
import { NOW, blankSite, withDb } from "./helpers.ts";

test("showcase flag is persisted and exposed by feedsPublic", async () => {
  await withDb(async (db) => {
    const site = blankSite("https://demo.example.com");
    const cl = await registerClient(db, "showcase-client", "tok-showcase");
    const created = await createFeed(db, "Showcase Feed", cl.id, true);
    assert.equal(created.row.showcase, 1);
    const list = await feeds(db);
    assert.equal(list[0]?.showcase, 1);
    const pub = await feedsPublic(db, site, "https://demo.example.com");
    assert.equal(pub[0]?.showcase, true);

    const off = await updateFeed(db, created.row.id, { showcase: false });
    assert.equal(off.showcase, 0);
    const pub2 = await feedsPublic(db, site, "https://demo.example.com");
    assert.equal(pub2[0]?.showcase, false);
  });
});

test("cleanupDemoData preserves showcase feeds/entries/client/token/admin tokens", async () => {
  await withDb(async (db) => {
    const site = blankSite("https://demo.example.com");
    const auth = new Auth(db);
    await auth.setUser("admin", "password123");
    const adminToken = await auth.addToken("Admin CLI");

    // Showcase client + feed + entry.
    const showToken = await auth.addToken("客户端：showcase-collector");
    const showClient = await registerClient(db, "showcase-collector", showToken.id);
    const showFeed = await createFeed(db, "Showcase Feed", showClient.id, true);
    await accept(
      showFeed.row.id,
      { url: "https://example.com/showcase-1", title: "Showcase One", body_html: "<p>keep me</p>" },
      db,
      { now: NOW },
    );
    await getFeedPayload(db, site, showFeed.row.id, "atom", "https://demo.example.com");
    await getFeedPayload(db, site, "all", "atom", "https://demo.example.com");

    // Visitor client + feed + entry (should be deleted).
    const visitToken = await auth.addToken("客户端：visitor");
    const visitClient = await registerClient(db, "visitor", visitToken.id);
    const visitFeed = await createFeed(db, "Visitor Feed", visitClient.id, false);
    await accept(
      visitFeed.row.id,
      { url: "https://example.com/visitor-1", title: "Visitor One", body_html: "<p>delete me</p>" },
      db,
      { now: NOW },
    );
    await getFeedPayload(db, site, visitFeed.row.id, "atom", "https://demo.example.com");

    const report = await cleanupDemoData(db);
    assert.equal(report.preserved_showcase_feeds, 1);
    assert.equal(report.preserved_showcase_entries, 1);
    assert.equal(report.deleted_clients, 1);
    assert.equal(report.deleted_tokens, 1);
    assert.equal(report.deleted_feeds, 1);
    assert.equal(report.deleted_entries, 1);

    // Showcase survives.
    assert.ok((await feeds(db)).some((f) => f.id === showFeed.row.id && f.showcase === 1));
    assert.ok(await auth.checkToken(showToken.token));
    assert.ok(await auth.checkToken(adminToken.token));
    const kept = await db.first<{ id: string }>(
      "SELECT id FROM latest_entries WHERE source = ?",
      [showFeed.row.id],
    );
    assert.ok(kept);

    // Visitor data and its token are gone.
    const visitor = await db.first<{ id: string }>("SELECT id FROM clients WHERE id = ?", [
      visitClient.id,
    ]);
    assert.equal(visitor, null);
    assert.equal(await auth.checkToken(visitToken.token), null);
    const vfeed = await db.first<{ id: string }>("SELECT id FROM feeds WHERE id = ?", [
      visitFeed.row.id,
    ]);
    assert.equal(vfeed, null);
    const ventry = await db.first<{ id: string }>("SELECT id FROM latest_entries WHERE source = ?", [
      visitFeed.row.id,
    ]);
    assert.equal(ventry, null);

    // Cache keeps showcase feed's cache, removes visitor + all cache.
    const caches = await db.all<{ feed_key: string }>("SELECT feed_key FROM feed_cache ORDER BY feed_key");
    assert.deepEqual(
      caches.map((r) => r.feed_key),
      [showFeed.row.id],
    );

    // Admin user/session secret unchanged and admin still works.
    assert.equal(await auth.verifyPassword("admin", "password123"), true);
    assert.equal((await auth.getUser())?.name, "admin");
  });
});

test("cleanup is idempotent with no showcase feeds", async () => {
  await withDb(async (db) => {
    const cl = await registerClient(db, "visitor", "tok");
    const f = await createFeed(db, "Tmp", cl.id);
    await accept(f.row.id, { url: "https://e.com/x", body_html: "<p>x</p>" }, db, { now: NOW });
    const r1 = await cleanupDemoData(db);
    assert.equal(r1.deleted_feeds, 1);
    const r2 = await cleanupDemoData(db);
    assert.equal(r2.deleted_feeds, 0);
    assert.equal(r2.deleted_entries, 0);
    assert.equal(await db.first("SELECT id FROM feeds LIMIT 1"), null);
  });
});
