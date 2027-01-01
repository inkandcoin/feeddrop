import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "../src/node-config.ts";
import { cleanupRoot, tempRoot } from "./helpers.ts";

const CLI = join(packageRoot(), "dist", "src", "cli.js");

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, FD_QUIET: "1" },
  });
  return { status: res.status ?? -1, stdout: res.stdout, stderr: res.stderr };
}

test("cli user/client/feed/ingest/status flow", () => {
  const root = tempRoot("feeddrop-cli-");
  try {
    let r = runCli(["--root", root, "user", "set", "admin", "--password", "password123"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("admin"));

    r = runCli(["--root", root, "user", "status"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("admin"));

    r = runCli(["--root", root, "client", "add", "Mac"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("Mac"));
    assert.ok(r.stdout.includes("令牌"));

    r = runCli(["--root", root, "client", "add", "Phone", "--read"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("阅读客户端"));
    assert.ok(r.stdout.includes("令牌"));

    r = runCli(["--root", root, "client", "list"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("Mac"));
    assert.ok(r.stdout.includes("[push]"));
    assert.ok(r.stdout.includes("[read]"));

    r = runCli(["--root", root, "feed", "add", "TestFeed", "--client", "Mac"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("TestFeed"));

    r = runCli(["--root", root, "feed", "list"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("TestFeed"));

    const items = join(root, "items.jsonl");
    writeFileSync(
      items,
      JSON.stringify({ url: "https://e.com/cli1", text: "hello cli" }) + "\n",
      "utf8",
    );
    r = runCli(["--root", root, "ingest", "TestFeed", "--file", items, "--now", "2026-11-08T12:00:00Z"]);
    assert.equal(r.status, 0, r.stderr);
    const rep = JSON.parse(r.stdout);
    assert.equal(rep.accepted, 1);

    r = runCli(["--root", root, "feed", "status", "TestFeed"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("https://e.com/cli1"));
    assert.ok(r.stdout.includes('"count": 1'));

    // spool drain via CLI
    const dbFile = join(root, "data", "feeddrop.db");
    assert.ok(readFileSync(dbFile).length > 0);
    // Find feed id from feed list output.
    const list = runCli(["--root", root, "feed", "list"]);
    const m = /^([a-f0-9]{12})\s+TestFeed/m.exec(list.stdout);
    assert.ok(m, list.stdout);
    const fid = m![1]!;
    const inbox = join(root, "data", "inbox", fid);
    mkdirSync(inbox, { recursive: true });
    writeFileSync(
      join(inbox, "batch2.jsonl"),
      JSON.stringify({ url: "https://e.com/cli2", text: "drained cli" }) + "\n",
      "utf8",
    );
    r = runCli(["--root", root, "ingest", "TestFeed", "--drain", "--now", "2026-11-08T12:00:00Z"]);
    assert.equal(r.status, 0, r.stderr);
    const drained = JSON.parse(r.stdout);
    assert.equal(drained.accepted, 1);

    const backup = join(root, "backup.sqlite");
    r = runCli(["--root", root, "db", "backup", backup]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(backup).length > 0);
  } finally {
    cleanupRoot(root);
  }
});

test("cli bootstrap-sql emits initialization SQL", () => {
  const r = runCli(["bootstrap-sql", "--user", "admin", "--password", "password123"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /INSERT INTO users/);
  assert.match(r.stdout, /session_secret/);
  assert.ok(r.stdout.includes("'admin'"));
});


test("cli showcase marking and demo cleanup", () => {
  const root = tempRoot("feeddrop-cli-demo-");
  try {
    let r = runCli(["--root", root, "user", "set", "admin", "--password", "password123"]);
    assert.equal(r.status, 0, r.stderr);
    r = runCli(["--root", root, "client", "add", "Showcase Client"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("Showcase Client"));

    r = runCli(["--root", root, "feed", "add", "Showcase", "--client", "Showcase Client", "--showcase"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("[showcase]"));

    r = runCli(["--root", root, "feed", "add", "Temporary"]);
    assert.equal(r.status, 0, r.stderr);

    const items = join(root, "items.jsonl");
    writeFileSync(items, JSON.stringify({ url: "https://e.com/showcase", text: "keep" }), "utf8");
    r = runCli(["--root", root, "ingest", "Showcase", "--file", items]);
    assert.equal(r.status, 0, r.stderr);
    writeFileSync(items, JSON.stringify({ url: "https://e.com/temp", text: "drop" }), "utf8");
    r = runCli(["--root", root, "ingest", "Temporary", "--file", items]);
    assert.equal(r.status, 0, r.stderr);

    r = runCli(["--root", root, "demo", "cleanup"]);
    assert.equal(r.status, 2);
    r = runCli(["--root", root, "demo", "cleanup", "--yes"]);
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.preserved_showcase_feeds, 1);
    assert.equal(report.preserved_showcase_entries, 1);
    assert.equal(report.deleted_feeds, 1);

    r = runCli(["--root", root, "feed", "list"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("Showcase"));
    assert.ok(!r.stdout.includes("Temporary"));
    assert.ok(r.stdout.includes("[showcase]"));
  } finally {
    cleanupRoot(root);
  }
});
