/**
 * Single user + tokens: one password for the console, tokens for machines.
 * Password hashing uses PBKDF2-HMAC-SHA256 via Web Crypto (works on Node and Workers);
 * tokens are verified via sha256 hash and also keep their secret so subscription URLs
 * can embed ?token=; session cookies are HMAC-signed.
 */

import { bytesToHex, hexToBytes, base64UrlDecode, base64UrlEncode, newTokenIdHex, randomHex, randomToken } from "./ids.ts";
import { sha256Hex } from "./contract.ts";
import type { ClientKind, Db, TokenKind, TokenRow } from "./types.ts";

// Cloudflare Workers Web Crypto caps PBKDF2 at 100,000 iterations (Python used 210,000).
export const ITER = 100_000;
export const TOKEN_BYTES = 24;
export const SESSION_DAYS = 30;
export const SESSION_COOKIE = "fd_session";
export const NOUSER_MSG = "还没有用户。在这台机器的终端里跑 `feeddrop user set <名字>`。";

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export function nowIsoSeconds(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

export async function pbkdf2Hex(password: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: hexToBytes(saltHex), iterations: ITER, hash: "SHA-256" },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function secretBytes(secret: string): Uint8Array {
  if (secret.length > 0 && secret.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(secret)) {
    return hexToBytes(secret);
  }
  return new TextEncoder().encode(secret);
}

export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return bytesToHex(new Uint8Array(sig));
}

export interface UserRow {
  name: string;
  salt: string;
  hash: string;
  created: string;
}

export class Auth {
  private readonly db: Db;
  private readonly secretOverride: string;

  constructor(db: Db, secretOverride = "") {
    this.db = db;
    this.secretOverride = secretOverride.trim();
  }

  async isEnabled(): Promise<boolean> {
    return (await this.getUser()) !== null;
  }

  async getUser(): Promise<UserRow | null> {
    const row = await this.db.first<UserRow>(
      "SELECT name, salt, hash, created FROM users WHERE id = 1",
    );
    return row ? { name: row.name, salt: row.salt, hash: row.hash, created: row.created } : null;
  }

  private async ensureSessionSecret(): Promise<string> {
    if (this.secretOverride) return this.secretOverride;
    const existing = await this.db.first<{ value: string }>(
      "SELECT value FROM meta WHERE key = 'session_secret'",
    );
    if (existing?.value) return existing.value;
    const secret = randomHex(32);
    await this.db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('session_secret', ?)", [secret]);
    const again = await this.db.first<{ value: string }>(
      "SELECT value FROM meta WHERE key = 'session_secret'",
    );
    return again?.value || secret;
  }

  private async readSessionSecret(): Promise<string | null> {
    if (this.secretOverride) return this.secretOverride;
    const row = await this.db.first<{ value: string }>(
      "SELECT value FROM meta WHERE key = 'session_secret'",
    );
    return row?.value || null;
  }

  // ---------------------------------------------------------------- user
  async setUser(name: string, password: string): Promise<void> {
    const clean = (name || "").trim();
    if (!clean) throw new AuthError("用户名不能为空");
    Auth.checkPassword(password);
    const salt = randomHex(16);
    const hash = await pbkdf2Hex(password, salt);
    const created = nowIsoSeconds();
    await this.db.run(
      `INSERT INTO users (id, name, salt, hash, created) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, salt = excluded.salt,
         hash = excluded.hash, created = excluded.created`,
      [clean, salt, hash, created],
    );
    await this.ensureSessionSecret();
  }

  async renameUser(name: string): Promise<void> {
    const clean = (name || "").trim();
    if (!clean) throw new AuthError("用户名不能为空");
    if (!(await this.isEnabled())) throw new AuthError("还没有用户：先 `feeddrop user set <名字>`");
    await this.db.run("UPDATE users SET name = ? WHERE id = 1", [clean]);
  }

  async setPassword(password: string): Promise<void> {
    if (!(await this.isEnabled())) throw new AuthError("还没有用户：先 `feeddrop user set <名字>`");
    Auth.checkPassword(password);
    const salt = randomHex(16);
    const hash = await pbkdf2Hex(password, salt);
    await this.db.run("UPDATE users SET salt = ?, hash = ? WHERE id = 1", [salt, hash]);
  }

  static checkPassword(password: string): void {
    if ((password || "").length < 8) throw new AuthError("口令至少 8 位");
  }

  async verifyPassword(name: string, password: string): Promise<boolean> {
    const u = await this.getUser();
    if (!u || u.name !== (name || "").trim()) {
      // Do some work even for unknown users to reduce timing differences.
      await pbkdf2Hex(password || "", "78".repeat(16));
      return false;
    }
    const hash = await pbkdf2Hex(password || "", u.salt);
    return timingSafeEqual(hash, u.hash);
  }

  // ---------------------------------------------------------------- tokens
  async addToken(
    label: string,
    kind: TokenKind | ClientKind = "admin",
  ): Promise<{ id: string; token: string; kind: TokenKind }> {
    if (!(await this.isEnabled())) throw new AuthError("还没有用户：先 `feeddrop user set <名字>`");
    const cleanKind: TokenKind = kind === "read" || kind === "push" ? kind : "admin";
    const token = randomToken();
    const tid = newTokenIdHex();
    const hash = await sha256Hex(token);
    const cleanLabel = (label || "").trim() || "未命名";
    await this.db.run(
      `INSERT INTO tokens (id, label, hash, secret, kind, created, last_used, revoked)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 0)`,
      [tid, cleanLabel, hash, token, cleanKind, nowIsoSeconds()],
    );
    return { id: tid, token, kind: cleanKind };
  }

  async tokens(): Promise<TokenRow[]> {
    const rows = await this.db.all<TokenRow>(
      `SELECT id, label, kind, created, last_used, revoked FROM tokens
       WHERE revoked = 0 ORDER BY rowid ASC`,
    );
    return rows.map((r) => ({
      id: r.id,
      label: r.label ?? "",
      kind: (r.kind || "admin") as TokenKind,
      created: r.created ?? null,
      last_used: r.last_used ?? null,
    }));
  }

  async tokenSecret(tid: string): Promise<string> {
    const row = await this.db.first<{ secret: string }>(
      "SELECT secret FROM tokens WHERE id = ? LIMIT 1",
      [tid],
    );
    return row?.secret || "";
  }

  async deleteToken(tid: string): Promise<TokenRow | null> {
    const row = await this.db.first<TokenRow>(
      `SELECT id, label, kind, created, last_used, revoked FROM tokens
       WHERE id = ? OR label = ? ORDER BY rowid ASC LIMIT 1`,
      [tid, tid],
    );
    if (!row) return null;
    await this.db.run("DELETE FROM tokens WHERE id = ?", [row.id]);
    return {
      id: row.id,
      label: row.label ?? "",
      kind: (row.kind || "admin") as TokenKind,
      created: row.created,
      last_used: row.last_used,
    };
  }

  async renameToken(tid: string, label: string): Promise<TokenRow> {
    const name = (label || "").trim();
    if (!name) throw new AuthError("名字不能为空");
    const target = await this.db.first<TokenRow>(
      `SELECT id, label, kind, created, last_used, revoked FROM tokens
       WHERE id = ? OR label = ? ORDER BY rowid ASC LIMIT 1`,
      [tid, tid],
    );
    if (!target) throw new AuthError(`没有这个令牌：${tid}`);
    const dup = await this.db.first<{ id: string }>(
      "SELECT id FROM tokens WHERE label = ? AND id <> ? LIMIT 1",
      [name, target.id],
    );
    if (dup) throw new AuthError(`已经有叫「${name}」的令牌了，换个名字`);
    await this.db.run("UPDATE tokens SET label = ? WHERE id = ?", [name, target.id]);
    return {
      id: target.id,
      label: name,
      kind: (target.kind || "admin") as TokenKind,
      created: target.created,
      last_used: target.last_used,
    };
  }

  async checkToken(token: string): Promise<TokenRow | null> {
    if (!token) return null;
    const hash = await sha256Hex(token);
    const row = await this.db.first<TokenRow>(
      `SELECT id, label, kind, created, last_used, revoked FROM tokens
       WHERE hash = ? AND revoked = 0 LIMIT 1`,
      [hash],
    );
    if (!row) return null;
    const now = nowIsoSeconds();
    const last = row.last_used || "";
    if (last.slice(0, 16) !== now.slice(0, 16)) {
      try {
        await this.db.run("UPDATE tokens SET last_used = ? WHERE id = ?", [now, row.id]);
        row.last_used = now;
      } catch {
        // best effort, like the Python implementation
      }
    }
    return {
      id: row.id,
      label: row.label ?? "",
      kind: (row.kind || "admin") as TokenKind,
      created: row.created,
      last_used: row.last_used ?? null,
    };
  }

  // ---------------------------------------------------------------- sessions
  async newSession(): Promise<string> {
    const u = await this.getUser();
    if (!u) throw new AuthError("还没有用户");
    const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
    const body = `${u.name}.${exp}`;
    const secret = await this.ensureSessionSecret();
    const sig = (await hmacSha256Hex(secret, body)).slice(0, 32);
    return base64UrlEncode(new TextEncoder().encode(`${body}.${sig}`));
  }

  async checkSession(value: string): Promise<string | null> {
    if (!value) return null;
    const u = await this.getUser();
    if (!u) return null;
    let raw: string;
    try {
      raw = new TextDecoder().decode(base64UrlDecode(value));
    } catch {
      return null;
    }
    const last = raw.lastIndexOf(".");
    const prev = raw.lastIndexOf(".", last - 1);
    if (last < 0 || prev < 0) return null;
    const user = raw.slice(0, prev);
    const exp = raw.slice(prev + 1, last);
    const sig = raw.slice(last + 1);
    const secret = await this.readSessionSecret();
    if (!secret) return null;
    const want = (await hmacSha256Hex(secret, `${user}.${exp}`)).slice(0, 32);
    if (!timingSafeEqual(sig, want) || user !== u.name) return null;
    const expNum = Number.parseInt(exp, 10);
    if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) return null;
    return user;
  }

  async ensureBootstrap(user: string | undefined, password: string | undefined): Promise<void> {
    const u = (user || "").trim();
    if (!u || !password) return;
    if (await this.isEnabled()) return;
    try {
      await this.setUser(u, password);
    } catch (err) {
      console.warn(`[bootstrap] ignoring invalid admin credentials: ${(err as Error).message}`);
    }
  }
}

export class Throttle {
  private readonly limit: number;
  private readonly wait: number;
  private readonly fails = new Map<string, number[]>();

  constructor(limit = 5, wait = 30) {
    this.limit = limit;
    this.wait = wait;
  }

  blocked(key: string): number {
    const now = Date.now() / 1000;
    const hits = (this.fails.get(key) ?? []).filter((t) => now - t < this.wait);
    this.fails.set(key, hits);
    if (hits.length >= this.limit) {
      const last = hits[hits.length - 1] ?? now;
      return Math.max(0, Math.trunc(this.wait - (now - last)));
    }
    return 0;
  }

  fail(key: string): void {
    const arr = this.fails.get(key) ?? [];
    arr.push(Date.now() / 1000);
    this.fails.set(key, arr);
  }

  clear(key: string): void {
    this.fails.delete(key);
  }
}
