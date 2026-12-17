/** Node-only local inbox spool: data/inbox/<source_id>/*.jsonl -> drain -> *.jsonl.done */

import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { IngestError, accept } from "./ingest.ts";
import type { IngestReport } from "./ingest.ts";
import type { Db, DrainAllReport, SpoolInfo, SpoolService } from "./types.ts";

export class NodeSpool implements SpoolService {
  private readonly db: Db;
  readonly inboxDir: string;

  constructor(db: Db, inboxDir: string) {
    this.db = db;
    this.inboxDir = inboxDir;
  }

  async list(): Promise<SpoolInfo[]> {
    if (!existsSync(this.inboxDir)) return [];
    let entries;
    try {
      entries = readdirSync(this.inboxDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: SpoolInfo[] = [];
    for (const d of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!d.isDirectory()) continue;
      let files: string[] = [];
      try {
        files = readdirSync(join(this.inboxDir, d.name)).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      if (files.length) out.push({ source_id: d.name, files: files.length });
    }
    return out;
  }

  async inboxFileCount(): Promise<number> {
    return (await this.list()).reduce((sum, s) => sum + s.files, 0);
  }

  async drainSource(sourceId: string, now: Date = new Date()): Promise<IngestReport> {
    const total: IngestReport = {
      source_id: sourceId,
      accepted: 0,
      updated: 0,
      duplicated: 0,
      rejected: [],
    };
    const dir = join(this.inboxDir, sourceId);
    if (!existsSync(dir)) return total;
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort();
    for (const file of files) {
      const full = join(dir, file);
      let rep: IngestReport;
      try {
        const text = readFileSync(full, "utf8");
        rep = await accept(sourceId, text, this.db, { now });
      } catch (err) {
        if (err instanceof IngestError) {
          total.rejected.push({ file, error: err.message });
          continue;
        }
        throw err;
      }
      total.accepted += rep.accepted;
      total.updated += rep.updated;
      total.duplicated += rep.duplicated;
      for (const r of rep.rejected) total.rejected.push({ file, ...r });
      renameSync(full, join(dir, `${file}.done`));
    }
    return total;
  }

  async drainAll(now: Date = new Date()): Promise<DrainAllReport> {
    const total: DrainAllReport = {
      accepted: 0,
      updated: 0,
      duplicated: 0,
      rejected: [],
      sources: [],
    };
    if (!existsSync(this.inboxDir)) return total;
    const dirs = readdirSync(this.inboxDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const name of dirs) {
      let files: string[] = [];
      try {
        files = readdirSync(join(this.inboxDir, name)).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      if (!files.length) continue;
      try {
        const rep = await this.drainSource(name, now);
        total.accepted += rep.accepted;
        total.updated += rep.updated;
        total.duplicated += rep.duplicated;
        total.rejected.push(...rep.rejected);
        total.sources.push(name);
      } catch (err) {
        total.rejected.push({ source_id: name, error: (err as Error).message });
      }
    }
    return total;
  }
}
