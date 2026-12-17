/** Entry contract and time/URL/text helpers. */

import { bytesToHex } from "./ids.ts";
import type { Entry } from "./types.ts";

export const TRACKING = /^(utm_|fbclid|gclid|mc_cid|mc_eid|ref$|spm|from$|share_)/i;

export const ALLOWED_FIELDS = [
  "guid",
  "url",
  "title",
  "body_html",
  "body",
  "text",
  "published",
  "author",
  "lang",
  "kind",
] as const;

export const KINDS = ["article", "excerpt", "note", "thread", "video", "podcast"] as const;
export const MAX_BODY = 400_000;
export const MAX_ROWS = 200;

/** Python-compatible application/x-www-form-urlencoded quote_plus. */
function pyQuotePlus(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

export function canonicalUrl(url: string): string {
  const u = new URL(url.trim());
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of u.searchParams.entries()) {
    if (!TRACKING.test(k)) pairs.push([k, v]);
  }
  const query = pairs.map(([k, v]) => `${pyQuotePlus(k)}=${pyQuotePlus(v)}`).join("&");
  const path = u.pathname || "/";
  return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${path}${query ? `?${query}` : ""}`;
}

export async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

export async function entryId(source: string, guidOrUrl: string, prefix = "push"): Promise<string> {
  const hash = await sha1Hex(`${source}|${guidOrUrl.trim()}`);
  return `${prefix}:${hash.slice(0, 16)}`;
}

export async function contentHash(entry: Pick<Entry, "title" | "body">): Promise<string> {
  return sha1Hex(`${entry.title}\u0000${entry.body}`);
}

export function wordCount(text: string): number {
  return text.match(/[A-Za-z][A-Za-z'-]+/g)?.length ?? 0;
}

export function cjkCount(text: string): number {
  return text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
}

export function iso(date: Date): string {
  return date.toISOString();
}

export function outStamp(value: string | null | undefined): string {
  if (!value) return "";
  return value.endsWith(".000Z") ? `${value.slice(0, -5)}Z` : value;
}

/**
 * Parse an incoming timestamp like the Python implementation:
 * numeric epoch seconds, ISO strings (naive treated as UTC), malformed -> now.
 */
export function parseTime(value: unknown, nowMs: number): Date {
  if (!value) return new Date(nowMs);
  if (typeof value === "number") {
    try {
      const d = new Date(value * 1000);
      return Number.isNaN(d.getTime()) ? new Date(nowMs) : d;
    } catch {
      return new Date(nowMs);
    }
  }
  let s = String(value).trim();
  if (!s) return new Date(nowMs);
  s = s.replace(/Z$/, "+00:00");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    s += "T00:00:00+00:00";
  } else if (s.includes(" ") && !s.includes("T")) {
    s = s.replace(" ", "T");
  }
  if (!/(?:[+-]\d{2}:?\d{2})$/.test(s)) s += "+00:00";
  // JavaScript parses offsets with colon; normalize +0000 to +00:00
  s = s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? new Date(nowMs) : new Date(ms);
}

export function formatZ(value: Date | string): string {
  const s = typeof value === "string" ? value : value.toISOString();
  return s.replace(/\+00:00$/, "Z");
}
