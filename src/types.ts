export type SqlValue = string | number | null;

export interface DbStatement {
  sql: string;
  params?: SqlValue[];
}

export interface Db {
  readonly kind: "d1" | "node";
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  first<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T | null>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  batch(statements: DbStatement[]): Promise<void>;
  fileSizeBytes?(): number | null;
}

/** Normalized entry as stored in SQLite. Timestamps are canonical UTC ISO strings. */
export interface Entry {
  id: string;
  source: string;
  url: string;
  title: string;
  body: string;
  lang: string;
  published: string;
  fetched: string;
  author: string;
  guid: string;
  kind: string;
  updated: string | null;
}

export interface EntryWithHash extends Entry {
  contentHash: string;
}

export type TokenKind = "admin" | "read" | "push";
export type ClientKind = "push" | "read";

export interface TokenRow {
  id: string;
  label: string;
  created: string;
  last_used: string | null;
  revoked?: number;
  kind?: TokenKind;
}

export interface ClientRow {
  id: string;
  name: string;
  token_id: string;
  created: string;
  kind?: ClientKind;
}

export interface FeedRow {
  id: string;
  name: string;
  client: string;
  created: string;
  disabled: number;
  last_push: string;
  showcase: number;
}

export interface SiteConfig {
  baseUrl: string;
  source: string;
  icon: string;
  problem: string;
}

export interface SpoolInfo {
  source_id: string;
  files: number;
}

export interface DrainAllReport {
  accepted: number;
  updated: number;
  duplicated: number;
  rejected: Array<Record<string, unknown>>;
  sources: string[];
}

export interface SpoolService {
  list(): Promise<SpoolInfo[]>;
  drainAll(now?: Date): Promise<DrainAllReport>;
  drainSource(sourceId: string, now?: Date): Promise<import("./ingest.ts").IngestReport>;
  inboxFileCount(): Promise<number>;
}

export interface Runtime {
  /** Node preserves the loopback-exempt machine auth; Workers has no loopback concept. */
  isLoopback(context: import("hono").Context): boolean;
  clientIp(context: import("hono").Context): string;
  origin(context: import("hono").Context): string;
  cookieSecure(context: import("hono").Context): boolean;
  /** Node request logging (stderr); Workers leaves false. */
  logRequests?: boolean;
}

export type AssetLoader = (path: string, request?: Request) => Promise<Response | null>;
