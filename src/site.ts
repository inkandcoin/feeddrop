import type { SiteConfig } from "./types.ts";

const SCHEME = /^https?:\/\//i;

export function validateSite(
  rawBase: string,
  rawSource: string,
  rawIcon: string,
): SiteConfig {
  const raw = (rawBase || "").trim();
  let baseUrl = "";
  let source = "";
  let problem = "";
  if (raw) {
    if (SCHEME.test(raw)) {
      baseUrl = raw.replace(/\/+$/, "");
      source = rawSource;
    } else {
      const where =
        rawSource === "env"
          ? "FD_BASE_URL"
          : rawSource === "override"
            ? "调用方传的值"
            : rawSource || "config.toml 的 [site]";
      problem = `${where} 里的 ${JSON.stringify(raw)} 不是 http:// 或 https:// 开头，已忽略`;
    }
  }
  const iconRaw = (rawIcon || "").trim();
  const icon = SCHEME.test(iconRaw) ? iconRaw : "";
  return { baseUrl, source, icon, problem };
}

export interface WorkerEnvLike {
  FD_BASE_URL?: string;
  FD_ICON?: string;
  FD_SESSION_SECRET?: string;
  FD_ADMIN_USER?: string;
  FD_ADMIN_PASSWORD?: string;
  FD_DEMO_MODE?: string;
}

export function isTruthyFlag(value: string | undefined | null): boolean {
  return /^(1|true|yes|on)$/i.test(String(value ?? "").trim());
}

export function siteFromEnv(env: WorkerEnvLike): SiteConfig {
  return validateSite(env.FD_BASE_URL ?? "", (env.FD_BASE_URL ?? "").trim() ? "env" : "", env.FD_ICON ?? "");
}
