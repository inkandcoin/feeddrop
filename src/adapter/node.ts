import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Db, DbStatement, SqlValue } from "../types.ts";

export class NodeDb implements Db {
  readonly kind = "node" as const;
  private readonly db: DatabaseSync;
  private readonly filePath: string;

  constructor(db: DatabaseSync, filePath: string) {
    this.db = db;
    this.filePath = filePath;
  }

  private executeAll(sql: string, params: SqlValue[] = []): Record<string, unknown>[] {
    const stmt = this.db.prepare(sql);
    return stmt.all(...(params as never[])) as unknown as Record<string, unknown>[];
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.executeAll(sql, params) as unknown as T[];
  }

  async first<T = Record<string, unknown>>(
    sql: string,
    params: SqlValue[] = [],
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...(params as never[])) as unknown as T | undefined;
    return row === undefined ? null : row;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...(params as never[]));
    return { changes: Number(res.changes ?? 0) };
  }

  async batch(statements: DbStatement[]): Promise<void> {
    if (!statements.length) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const s of statements) {
        const stmt = this.db.prepare(s.sql);
        stmt.run(...((s.params ?? []) as never[]));
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback errors
      }
      throw err;
    }
  }

  vacuumInto(destPath: string): void {
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  fileSizeBytes(): number | null {
    try {
      let total = statSync(this.filePath).size;
      const wal = `${this.filePath}-wal`;
      if (existsSync(wal)) total += statSync(wal).size;
      return total;
    } catch {
      return null;
    }
  }
}

export function openNodeDb(options: { dbPath: string; migrationsDir: string }): NodeDb {
  mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = new DatabaseSync(options.dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 5000");
  runMigrations(db, options.migrationsDir);
  return new NodeDb(db, options.dbPath);
}

export function runMigrations(db: DatabaseSync, migrationsDir: string): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS _feeddrop_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  if (!existsSync(migrationsDir)) return;
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const applied = db.prepare("SELECT name FROM _feeddrop_migrations WHERE name = ?").get(file);
    if (applied) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO _feeddrop_migrations (name, applied_at) VALUES (?, ?)").run(
        file,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }
}
