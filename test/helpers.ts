import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeDb, type NodeDb } from "../src/adapter/node.ts";
import { packageRoot } from "../src/node-config.ts";
import { validateSite } from "../src/site.ts";
import type { Db, SiteConfig } from "../src/types.ts";

export const NOW = new Date("2026-11-08T12:00:00.000Z");
export const SID = "abc123def456";

export function tempRoot(prefix = "feeddrop-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupRoot(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

export function makeDb(root = tempRoot()): { db: NodeDb; root: string } {
  const db = openNodeDb({
    dbPath: join(root, "data", "feeddrop.db"),
    migrationsDir: join(packageRoot(), "migrations"),
  });
  return { db, root };
}

export async function withDb<T>(
  fn: (db: NodeDb, root: string) => Promise<T>,
): Promise<T> {
  const { db, root } = makeDb();
  try {
    return await fn(db, root);
  } finally {
    cleanupRoot(root);
  }
}

export function blankSite(base = ""): SiteConfig {
  return validateSite(base, base ? "override" : "", "");
}

export function countRows(db: Db, sql: string, params: (string | number | null)[] = []): Promise<number> {
  return db
    .first<{ n: number }>(sql, params)
    .then((r) => Number(r?.n ?? 0));
}
