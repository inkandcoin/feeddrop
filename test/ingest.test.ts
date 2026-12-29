import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IngestError, accept, loadEntries, normalize, status } from "../src/ingest.ts";
import { NodeSpool } from "../src/spool.ts";
import { countRows, NOW, SID, withDb } from "./helpers.ts";

test("rejects derived with a reason", async () => {
  await withDb(async (db) => {
    void db;
    await assert.rejects(
      () =>
        normalize(
          SID,
          {
            url: "https://e.com/a",
            body_html: "<p>x</p>",
            derived: { zh: { title: "伪造" } },
          },
          NOW,
        ),
      (err: unknown) => err instanceof IngestError && /derived/.test(err.message),
    );
  });
});

test("unknown field is an error not a silent drop", async () => {
  await withDb(async () => {
    await assert.rejects(
      () => normalize(SID, { url: "https://e.com/a", body_html: "<p>x</p>", titel: "typo" }, NOW),
      IngestError,
    );
  });
});

test("plain text is escaped not trusted", async () => {
  await withDb(async () => {
    const e = await normalize(
      SID,
      { url: "https://e.com/a", text: "第一段 <script>alert(1)</script>\n\n第二段" },
      NOW,
    );
    assert.ok(!e.body.includes("<script>") && e.body.includes("&lt;script&gt;"));
    assert.equal(e.body.split("<p>").length - 1, 2);
  });
});

test("same version twice writes nothing", async () => {
  await withDb(async (db) => {
    const row = { url: "https://e.com/a", title: "A", body_html: "<p>hello world</p>" };
    const first = await accept(SID, row, db, { now: NOW });
    const second = await accept(SID, row, db, { now: NOW });
    assert.deepEqual([first.accepted, first.duplicated], [1, 0]);
    assert.deepEqual([second.accepted, second.duplicated], [0, 1]);
    const rows = await loadEntries(db, { days: null, source: SID });
    assert.equal(rows.length, 1);
    assert.equal(await countRows(db, "SELECT COUNT(*) AS n FROM entries"), 1);
  });
});

test("changed body updates the same id and keeps history", async () => {
  await withDb(async (db) => {
    await accept(SID, { url: "https://e.com/a", title: "A", body_html: "<p>v1</p>" }, db, {
      now: NOW,
    });
    const later = new Date("2026-11-08T13:00:00.000Z");
    const rep = await accept(
      SID,
      { url: "https://e.com/a", title: "A", body_html: "<p>v2</p>" },
      db,
      { now: later },
    );
    assert.deepEqual([rep.accepted, rep.updated], [0, 1]);

    const rows = await loadEntries(db, { days: null, source: SID });
    assert.equal(rows.length, 1);
    assert.ok(rows[0]?.body.includes("v2"));
    assert.ok(rows[0]?.updated && rows[0].updated >= rows[0].published);
    // Append-only history has two rows with the same id; latest_entries has one.
    assert.equal(await countRows(db, "SELECT COUNT(*) AS n FROM entries WHERE id = ?", [rows[0]!.id]), 2);
    const latest = await db.first<{ id: string; body: string }>(
      "SELECT id, body FROM latest_entries WHERE source = ?",
      [SID],
    );
    assert.equal(latest?.id, rows[0]?.id);
    assert.ok(latest?.body.includes("v2"));
  });
});

test("old article lands in todays bucket and window query works", async () => {
  await withDb(async (db) => {
    const e = await normalize(
      SID,
      {
        url: "https://e.com/old",
        title: "Old",
        body_html: "<p>2019 年的旧文</p>",
        published: "2019-03-02T00:00:00Z",
      },
      NOW,
    );
    assert.equal(new Date(e.published).getUTCFullYear(), 2019);

    await accept(
      SID,
      {
        url: "https://e.com/old",
        title: "Old",
        body_html: "<p>2019 年的旧文</p>",
        published: "2019-03-02T00:00:00Z",
      },
      db,
      { now: NOW },
    );
    const days = await db.all<{ fetched_day: string }>(
      "SELECT DISTINCT fetched_day FROM entries ORDER BY fetched_day",
    );
    assert.deepEqual(
      days.map((d) => d.fetched_day),
      ["2026-11-08"],
    );
    assert.equal((await loadEntries(db, { days: 30, now: NOW, source: SID })).length, 1);

    // A later fetch day outside a 1-day window is excluded.
    const later = new Date("2026-11-10T12:00:00.000Z");
    await accept(
      SID,
      { url: "https://e.com/new", title: "New", body_html: "<p>new</p>" },
      db,
      { now: later },
    );
    assert.equal((await loadEntries(db, { days: 1, now: later, source: SID })).length, 1);
    assert.equal((await loadEntries(db, { days: 30, now: later, source: SID })).length, 2);
  });
});

test("future time is clamped not trusted", async () => {
  await withDb(async () => {
    const e = await normalize(
      SID,
      { url: "https://e.com/f", body_html: "<p>x</p>", published: "2030-01-01T00:00:00Z" },
      NOW,
    );
    assert.equal(e.published, NOW.toISOString());
  });
});

test("jsonl and entries object", async () => {
  await withDb(async (db) => {
    const lines = [0, 1, 2]
      .map((i) => JSON.stringify({ url: `https://e.com/${i}`, body_html: `<p>${i}</p>` }))
      .join("\n");
    const rep = await accept(SID, lines, db, { now: NOW });
    assert.equal(rep.accepted, 3);
    assert.equal((await status(SID, db)).count, 3);

    const rep2 = await accept(
      SID,
      { entries: [{ url: "https://e.com/9", body_html: "<p>9</p>" }] },
      db,
      { now: NOW },
    );
    assert.equal(rep2.accepted, 1);
    assert.equal((await status(SID, db)).count, 4);
  });
});

test("bad row does not kill the batch", async () => {
  await withDb(async (db) => {
    const rep = await accept(
      SID,
      [
        { url: "https://e.com/ok", body_html: "<p>ok</p>" },
        { url: "not-a-url", body_html: "<p>x</p>" },
      ],
      db,
      { now: NOW },
    );
    assert.equal(rep.accepted, 1);
    assert.equal(rep.rejected.length, 1);
  });
});

test("max rows and invalid JSON are rejected", async () => {
  await withDb(async (db) => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      url: `https://e.com/${i}`,
      body_html: "<p>x</p>",
    }));
    await assert.rejects(() => accept(SID, rows, db, { now: NOW }), /一次最多 200 条/);
    await assert.rejects(() => accept(SID, "{broken", db, { now: NOW }), /不是合法的 JSON/);
    await assert.rejects(() => accept(SID, "", db, { now: NOW }), /请求体里没有条目/);
  });
});

test("drain spool marks done", async () => {
  await withDb(async (db, root) => {
    const inbox = join(root, "data", "inbox");
    const dir = join(inbox, SID);
    mkdirSync(dir, { recursive: true });
    const f = join(dir, "batch1.jsonl");
    writeFileSync(
      f,
      JSON.stringify({ url: "https://e.com/s1", body_html: "<p>spool</p>" }) + "\n",
      "utf8",
    );
    const spool = new NodeSpool(db, inbox);
    const rep = await spool.drainSource(SID, NOW);
    assert.equal(rep.accepted, 1);
    assert.equal(existsSync(f), false);
    assert.equal(existsSync(`${f}.done`), true);
    assert.equal((await spool.list())[0]?.files, undefined);
  });
});

test("cli-style canonical url and update id stability", async () => {
  await withDb(async (db) => {
    const r1 = await accept(
      SID,
      { url: "https://EXAMPLE.com/a?utm_source=x&keep=1#frag", title: "T", text: "v1" },
      db,
      { now: NOW },
    );
    assert.equal(r1.accepted, 1);
    const row = await db.first<{ url: string; id: string }>(
      "SELECT url, id FROM latest_entries WHERE source = ?",
      [SID],
    );
    assert.equal(row?.url, "https://example.com/a?keep=1#frag");
    const r2 = await accept(
      SID,
      { url: "https://example.com/a?keep=1", title: "T", text: "v2" },
      db,
      { now: NOW },
    );
    assert.equal(r2.updated, 1);
    const after = await db.first<{ id: string }>("SELECT id FROM latest_entries WHERE source = ?", [SID]);
    assert.equal(after?.id, row?.id);
  });
});


test("url change updates the same id even when title and body are unchanged", async () => {
  await withDb(async (db) => {
    await accept(
      SID,
      {
        guid: "stable-1",
        url: "https://e.com/old-url",
        title: "Same",
        body_html: "<p>same body</p>",
      },
      db,
      { now: NOW },
    );
    const first = await db.first<{ id: string }>("SELECT id FROM latest_entries WHERE source = ?", [SID]);
    const rep = await accept(
      SID,
      {
        guid: "stable-1",
        url: "https://e.com/new-url",
        title: "Same",
        body_html: "<p>same body</p>",
      },
      db,
      { now: NOW },
    );
    assert.deepEqual([rep.accepted, rep.updated, rep.duplicated], [0, 1, 0]);
    const row = await db.first<{ id: string; url: string }>(
      "SELECT id, url FROM latest_entries WHERE source = ?",
      [SID],
    );
    assert.equal(row?.id, first?.id);
    assert.equal(row?.url, "https://e.com/new-url");
    // Same url now deduplicates.
    const again = await accept(
      SID,
      {
        guid: "stable-1",
        url: "https://e.com/new-url",
        title: "Same",
        body_html: "<p>same body</p>",
      },
      db,
      { now: NOW },
    );
    assert.equal(again.duplicated, 1);
  });
});


test("url fragment is preserved while guid fallback stays canonical", async () => {
  await withDb(async (db) => {
    const e = await normalize(
      SID,
      {
        url: "https://example.com/article?utm_source=x#section-1",
        title: "Fragment",
        body_html: "<p>x</p>",
      },
      NOW,
    );
    assert.equal(e.url, "https://example.com/article#section-1");
    assert.equal(e.guid, "https://example.com/article");
    await accept(
      SID,
      {
        url: "https://example.com/article?utm_source=x#section-1",
        title: "Fragment",
        body_html: "<p>x</p>",
      },
      db,
      { now: NOW },
    );
    const rep = await accept(
      SID,
      {
        url: "https://example.com/article#section-2",
        title: "Fragment",
        body_html: "<p>x</p>",
      },
      db,
      { now: NOW },
    );
    assert.deepEqual([rep.accepted, rep.updated, rep.duplicated], [0, 1, 0]);
    const row = await db.first<{ id: string; url: string }>(
      "SELECT id, url FROM latest_entries WHERE source = ?",
      [SID],
    );
    assert.equal(row?.url, "https://example.com/article#section-2");
    assert.ok(row?.id.startsWith("push:"));
  });
});
