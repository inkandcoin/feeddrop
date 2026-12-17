/** Language normalization and lightweight detection (zero dependencies). */

export function normalizeLang(raw: string): string {
  const v = (raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!v) return "";
  const head = v.split("-")[0] ?? "";
  const map: Record<string, string> = { cn: "zh", chs: "zh", cht: "zh", zh: "zh" };
  return map[head] ?? head;
}

export function detectLang(sample: string): string {
  const text = sample || "";
  if (!text.trim()) return "";
  const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  if (cjk >= 6 && cjk * 2 >= latin) return "zh";
  if (latin >= 6) return "en";
  return "";
}
