import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isTruthyFlag, validateSite } from "./site.ts";
import type { SiteConfig } from "./types.ts";

export interface NodeConfig {
  root: string;
  dataDir: string;
  dbPath: string;
  webDir: string;
  migrationsDir: string;
  inboxDir: string;
  site: SiteConfig;
  sessionSecret: string;
  adminUser: string;
  adminPassword: string;
  demoMode: boolean;
}

function looksLikeRoot(dir: string): boolean {
  return existsSync(join(dir, "web", "index.html")) || existsSync(join(dir, "migrations"));
}

export function packageRoot(): string {
  // dist/src/node-config.js -> project root (or src -> project root during source runs)
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [resolve(here, "../.."), resolve(here, ".."), resolve(here, "../../..")]) {
    if (existsSync(join(candidate, "web")) || existsSync(join(candidate, "migrations"))) {
      return candidate;
    }
  }
  return process.cwd();
}

function findProjectRoot(start: string): string {
  let cur = resolve(start);
  while (true) {
    if (looksLikeRoot(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return packageRoot();
}

interface TomlSite {
  base_url?: string;
  icon?: string;
}

function parseSiteToml(text: string): TomlSite | null {
  let section = "";
  const out: TomlSite = {};
  let any = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      section = sec[1].trim();
      continue;
    }
    if (section !== "site") continue;
    const m = /^(base_url|icon)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        continue;
      }
    } else {
      value = value.slice(1, -1);
    }
    out[m[1] as keyof TomlSite] = value;
    any = true;
  }
  return any ? out : null;
}

function readConfigSite(candidates: string[]): { site: TomlSite; path: string } | null {
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const parsed = parseSiteToml(readFileSync(p, "utf8"));
      if (parsed && Object.keys(parsed).length) return { site: parsed, path: p };
    } catch {
      // Ignore unreadable/malformed config like the Python implementation.
    }
  }
  return null;
}

export function loadNodeConfig(opts: {
  root?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
} = {}): NodeConfig {
  const env = opts.env ?? process.env;
  const pkgRoot = packageRoot();
  const explicitRoot = (opts.root || env.FD_ROOT || "").trim();
  const root = explicitRoot
    ? resolve(explicitRoot.replace(/^~(?=$|\/)/, homedir()))
    : findProjectRoot(opts.cwd ?? process.cwd());
  const webDir = existsSync(join(root, "web", "index.html"))
    ? join(root, "web")
    : existsSync(join(pkgRoot, "web", "index.html"))
      ? join(pkgRoot, "web")
      : join(root, "web");
  const migrationsDir = existsSync(join(root, "migrations"))
    ? join(root, "migrations")
    : join(pkgRoot, "migrations");
  const dataDir = join(root, "data");
  const dbPath = (env.FD_DB_PATH || "").trim() || join(dataDir, "feeddrop.db");
  const inboxDir = join(dataDir, "inbox");

  const configCandidates = [
    join(root, "config.toml"),
    join(homedir(), ".config", "feeddrop", "config.toml"),
  ];
  const configSite = readConfigSite(configCandidates);

  const envBase = (env.FD_BASE_URL || "").trim();
  const rawBase = envBase || (configSite?.site.base_url || "");
  const rawSource = envBase
    ? "env"
    : configSite
      ? `config:${configSite.path}`
      : "";
  const envIcon = (env.FD_ICON || "").trim();
  const rawIcon = envIcon || configSite?.site.icon || "";
  const site = validateSite(rawBase, rawSource, rawIcon);

  return {
    root,
    dataDir,
    dbPath,
    webDir,
    migrationsDir,
    inboxDir,
    site,
    sessionSecret: (env.FD_SESSION_SECRET || "").trim(),
    adminUser: (env.FD_ADMIN_USER || "").trim(),
    adminPassword: env.FD_ADMIN_PASSWORD || "",
    demoMode: isTruthyFlag(env.FD_DEMO_MODE),
  };
}
