import { test } from "node:test";
import assert from "node:assert/strict";
import { Auth, AuthError, Throttle } from "../src/auth.ts";
import { withDb } from "./helpers.ts";

test("user and session", async () => {
  await withDb(async (db) => {
    const a = new Auth(db);
    assert.equal(await a.isEnabled(), false);

    await assert.rejects(() => a.setUser("admin", "short"), AuthError);
    await a.setUser("admin", "correct-horse");
    assert.equal(await a.isEnabled(), true);
    assert.equal((await a.getUser())?.name, "admin");
    assert.equal(await a.verifyPassword("admin", "correct-horse"), true);
    assert.equal(await a.verifyPassword("admin", "wrong"), false);

    const sess = await a.newSession();
    assert.equal(await a.checkSession(sess), "admin");
    assert.equal(await a.checkSession(sess + "tamper"), null);

    await a.renameUser("root");
    assert.equal((await a.getUser())?.name, "root");
    assert.equal(await a.checkSession(sess), null); // user name changed
    const sess2 = await a.newSession();
    assert.equal(await a.checkSession(sess2), "root");

    await a.setPassword("new-password-1");
    assert.equal(await a.verifyPassword("root", "new-password-1"), true);
    assert.equal(await a.verifyPassword("root", "correct-horse"), false);
    // Existing session survives password change (same signing secret).
    assert.equal(await a.checkSession(sess2), "root");
  });
});

test("tokens crud", async () => {
  await withDb(async (db) => {
    const a = new Auth(db);
    await assert.rejects(() => a.addToken("x"), AuthError);
    await a.setUser("admin", "password123");
    const minted = await a.addToken("Reeder");
    assert.equal((await a.checkToken(minted.token))?.id, minted.id);
    assert.equal((await a.checkToken(minted.token))?.kind, "admin");
    assert.equal(await a.tokenSecret(minted.id), minted.token);
    const readTok = await a.addToken("Reader", "read");
    assert.equal((await a.checkToken(readTok.token))?.kind, "read");
    assert.equal((await a.tokens()).find((t) => t.id === readTok.id)?.kind, "read");
    assert.equal(await a.tokenSecret("missing"), "");

    await a.renameToken(minted.id, "NetNewsWire");
    assert.equal((await a.tokens())[0]?.label, "NetNewsWire");

    await a.addToken("Another");
    await assert.rejects(() => a.renameToken(minted.id, "Another"), AuthError);

    const deleted = await a.deleteToken(minted.id);
    assert.ok(deleted && deleted.id === minted.id);
    assert.equal(await a.checkToken(minted.token), null);

    await assert.rejects(() => a.renameToken("missing", "x"), /没有这个令牌/);
    const dup = await a.addToken("Another");
    await assert.rejects(() => a.renameToken(dup.id, "Another"), AuthError);
  });
});

test("token last_used updates on use", async () => {
  await withDb(async (db) => {
    const a = new Auth(db);
    await a.setUser("admin", "password123");
    const minted = await a.addToken("Reader");
    assert.equal((await a.tokens())[0]?.last_used, null);
    await a.checkToken(minted.token);
    const used = (await a.tokens())[0]?.last_used;
    assert.ok(used && used.endsWith("Z"));
  });
});

test("throttle", () => {
  const th = new Throttle(3, 60);
  assert.equal(th.blocked("1.2.3.4"), 0);
  for (let i = 0; i < 3; i++) th.fail("1.2.3.4");
  assert.ok(th.blocked("1.2.3.4") > 0);
  th.clear("1.2.3.4");
  assert.equal(th.blocked("1.2.3.4"), 0);
});

test("verify password timing dummy path works for unknown user", async () => {
  await withDb(async (db) => {
    const a = new Auth(db);
    assert.equal(await a.verifyPassword("nobody", "whatever"), false);
  });
});
