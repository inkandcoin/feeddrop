/**
 * Demo reset helper: hard-delete all non-showcase visitor data while keeping
 * permanent showcase feeds/entries, their owning client/token, admin tokens,
 * users and meta intact.
 */

import type { Db, DbStatement } from "./types.ts";

export interface DemoCleanupReport {
  deleted_clients: number;
  deleted_tokens: number;
  deleted_feeds: number;
  deleted_entries: number;
  deleted_latest_entries: number;
  deleted_cache_entries: number;
  preserved_showcase_feeds: number;
  preserved_showcase_entries: number;
}

const PRESERVED_CLIENTS = `SELECT f.client FROM feeds f WHERE f.showcase = 1 AND f.client <> ''`;

export async function cleanupDemoData(db: Db): Promise<DemoCleanupReport> {
  const count = async (sql: string): Promise<number> => {
    const row = await db.first<{ n: number }>(sql);
    return Number(row?.n ?? 0);
  };

  const report: DemoCleanupReport = {
    deleted_clients: await count(
      `SELECT COUNT(*) AS n FROM clients WHERE id NOT IN (${PRESERVED_CLIENTS})`,
    ),
    deleted_tokens: await count(
      `SELECT COUNT(*) AS n FROM tokens WHERE id IN (
         SELECT c.token_id FROM clients c
         WHERE c.token_id <> '' AND c.id NOT IN (${PRESERVED_CLIENTS})
       )`,
    ),
    deleted_feeds: await count("SELECT COUNT(*) AS n FROM feeds WHERE showcase = 0"),
    deleted_entries: await count(
      "SELECT COUNT(*) AS n FROM entries WHERE source NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    ),
    deleted_latest_entries: await count(
      "SELECT COUNT(*) AS n FROM latest_entries WHERE source NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    ),
    deleted_cache_entries: await count(
      "SELECT COUNT(*) AS n FROM feed_cache WHERE feed_key = 'all' OR feed_key NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    ),
    preserved_showcase_feeds: await count("SELECT COUNT(*) AS n FROM feeds WHERE showcase = 1"),
    preserved_showcase_entries: await count(
      "SELECT COUNT(*) AS n FROM latest_entries WHERE source IN (SELECT id FROM feeds WHERE showcase = 1)",
    ),
  };

  const statements: DbStatement[] = [
    {
      sql: `DELETE FROM tokens WHERE id IN (
              SELECT c.token_id FROM clients c
              WHERE c.token_id <> '' AND c.id NOT IN (${PRESERVED_CLIENTS})
            )`,
    },
    { sql: `DELETE FROM clients WHERE id NOT IN (${PRESERVED_CLIENTS})` },
    {
      sql: "DELETE FROM entries WHERE source NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    },
    {
      sql: "DELETE FROM latest_entries WHERE source NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    },
    {
      sql: "DELETE FROM feed_cache WHERE feed_key = 'all' OR feed_key NOT IN (SELECT id FROM feeds WHERE showcase = 1)",
    },
    { sql: "DELETE FROM feeds WHERE showcase = 0" },
  ];
  await db.batch(statements);
  return report;
}
