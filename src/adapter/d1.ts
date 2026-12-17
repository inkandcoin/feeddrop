import type { Db, DbStatement, SqlValue } from "../types.ts";

export interface D1PreparedStatementLike {
  bind(...values: SqlValue[]): D1PreparedStatementLike;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown>;
}

export function d1Db(d1: D1DatabaseLike): Db {
  return {
    kind: "d1",
    async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []) {
      const res = await d1.prepare(sql).bind(...params).all<T>();
      return (res.results ?? []) as T[];
    },
    async first<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []) {
      return (await d1.prepare(sql).bind(...params).first<T>()) ?? null;
    },
    async run(sql: string, params: SqlValue[] = []) {
      const res = await d1.prepare(sql).bind(...params).run();
      return { changes: Number(res.meta?.changes ?? 0) };
    },
    async batch(statements: DbStatement[]) {
      if (!statements.length) return;
      const prepared = statements.map((s) => d1.prepare(s.sql).bind(...(s.params ?? [])));
      await d1.batch(prepared);
    },
  };
}
