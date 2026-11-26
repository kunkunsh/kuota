import type { QuotaWindow } from "./types.js";
import type { PaceStatus } from "./metrics/pace.js";

const MINUTE_MS = 60_000;

/** Formats remaining duration as `3d 15h`, `3h 13m`, `42m`, or `"Now"`. */
export function formatRemainingDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return "Now";
  const totalMinutes = Math.floor(ms / MINUTE_MS);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Formats a reset timestamp as `Nov 10 08:00`. */
export function formatResetDate(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return typeof value === "string" ? value : "—";
  const month = MONTH_NAMES[date.getMonth()] ?? "";
  const day = date.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${month} ${day} ${hh}:${mm}`;
}

function windowPriorityScore(window: QuotaWindow): number {
  if (window.scope === "model" || window.scope === "family") {
    if (window.cadence === "monthly") return 7;
    if (window.cadence === "weekly") return 5;
    if (window.cadence === "session") return 3;
    return 2;
  }
  if (window.windowSeconds && window.windowSeconds > 0) {
    if (window.windowSeconds >= 20 * 86_400) return 10;
    if (window.windowSeconds >= 5 * 86_400) return 8;
    if (window.windowSeconds >= 20 * 3600) return 4;
    return 6;
  }
  const id = window.windowId.toLowerCase();
  if (id.includes("token_plan") || id.includes("token-plan") || id.includes("month")) return 10;
  if (id.includes("week") || id === "secondary") return 8;
  if (id.includes("session") || id.includes("5h") || id.includes("rolling") || id === "primary")
    return 6;
  if (id.includes("day") || id.includes("daily")) return 4;
  return 1;
}

/** Sorts windows by budget-horizon priority: Monthly > Weekly > Session/5h > Daily > Model/Family. */
export function sortWindowsForDisplay(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return [...windows].sort((a, b) => windowPriorityScore(b) - windowPriorityScore(a));
}

/** Human-readable label for a quota window, preferring explicit `scopeLabel` / `cadence` when available. */
export function formatWindowLabel(windowId: string, scopeLabel?: string | null): string {
  const lower = windowId.toLowerCase();
  if (scopeLabel) {
    if (lower.includes("week")) return `Week · ${scopeLabel}`;
    if (lower.includes("5h") || lower.includes("session")) return `5h · ${scopeLabel}`;
    if (lower.includes("month")) return `Month · ${scopeLabel}`;
    return scopeLabel;
  }
  if (lower.includes("token_plan") || lower.includes("token-plan")) return "Monthly Token Plan";
  if (lower.includes("month")) return "Monthly Limit";
  if (lower === "weekly.all" || lower === "weekly" || lower === "seven_day") return "Week";
  if (lower === "weekly.opus") return "Week · Opus";
  if (lower === "weekly.sonnet") return "Week · Sonnet";
  if (lower === "weekly.oauth-apps") return "Week · OAuth Apps";
  if (lower === "weekly.routines") return "Week · Routines";
  if (lower.startsWith("weekly.")) {
    const suffix = windowId.slice("weekly.".length);
    return `Week · ${suffix.charAt(0).toUpperCase() + suffix.slice(1)}`;
  }
  if (lower === "gemini.weekly") return "Week · Gemini";
  if (lower === "gemini.5h") return "5h · Gemini";
  if (lower === "claude-gpt.weekly") return "Week · Claude+GPT";
  if (lower === "claude-gpt.5h") return "5h · Claude+GPT";
  if (lower === "secondary") return "Week";
  if (lower === "primary") return "5h";
  if (lower === "session.5h" || lower === "5h" || lower === "five_hour") return "5h";
  if (lower.includes("session") || lower.includes("rolling")) return "5h Session";
  if (lower.includes("week")) return "Weekly Quota";
  if (lower.includes("daily") || lower.includes("day")) return "Daily Quota";
  if (lower.includes("completions")) return "7-Day Usage Activity";
  return windowId.charAt(0).toUpperCase() + windowId.slice(1);
}

/** Formats a 0..1 fraction as percentage string, avoiding rounding 0 < x < 1% down to "0%" (§4.6 E17). */
export function formatFractionPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return "—";
  const pct = Math.max(0, Math.min(100, fraction * 100));
  if (pct > 0 && pct < 1) return "<1";
  return String(Math.round(pct));
}

/** Formats a 0..100 percentage number with E17 `<1` guard. */
export function formatPercentNumber(percent: number | null | undefined): string {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return "—";
  return formatFractionPercent(percent / 100);
}

const PACE_STATUS_LABELS: Readonly<
  Record<"en" | "zh", Readonly<Record<PaceStatus | "insufficient", string>>>
> = {
  en: {
    exhausted: "Exhausted",
    too_fast: "Too fast",
    fast: "Fast",
    on_pace: "On pace",
    under: "Under pace",
    just_reset: "Just reset",
    idle: "Not started",
    unknown: "Pace unknown",
    insufficient: "Insufficient data",
  },
  zh: {
    exhausted: "已耗尽",
    too_fast: "明显超前",
    fast: "偏快",
    on_pace: "节奏正常",
    under: "有富余",
    just_reset: "刚重置",
    idle: "未开始",
    unknown: "节奏未知",
    insufficient: "数据不足",
  },
};

export function formatPaceStatusLabel(
  status: PaceStatus | "insufficient",
  lang: "en" | "zh" = "en",
): string {
  return PACE_STATUS_LABELS[lang][status];
}

export function formatPaceDeltaLabel(deltaFraction: number, lang: "en" | "zh" = "en"): string {
  const pts = Math.round(deltaFraction * 100);
  if (pts === 0) return lang === "zh" ? "0 点" : "0 pts";
  if (pts > 0) return lang === "zh" ? `超前 +${pts} 点` : `+${pts} pts fast`;
  return lang === "zh" ? `富余 ${Math.abs(pts)} 点` : `${Math.abs(pts)} pts under`;
}

export function formatCycleDuration(
  windowSeconds: number | null | undefined,
  lang: "en" | "zh" = "en",
): string {
  if (!windowSeconds || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    return lang === "zh" ? "未知周期" : "unknown cycle";
  }
  if (windowSeconds >= 27 * 86_400) {
    const days = Math.round(windowSeconds / 86_400);
    return lang === "zh" ? `${days} 天` : `${days}d`;
  }
  if (windowSeconds >= 86_400) {
    const days = Math.round(windowSeconds / 86_400);
    return lang === "zh" ? `${days} 天` : `${days}d`;
  }
  const hours = Math.round(windowSeconds / 3600);
  return lang === "zh" ? `${hours} 小时` : `${hours}h`;
}

export function formatRelativeAge(ageMs: number, lang: "en" | "zh" = "en"): string {
  const clamped = Math.max(0, ageMs);
  if (clamped < 90_000) return lang === "zh" ? "刚刚更新" : "Just now";
  const mins = Math.round(clamped / 60_000);
  if (mins < 60) return lang === "zh" ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = (clamped / 3_600_000).toFixed(clamped < 10 * 3_600_000 ? 1 : 0).replace(/\.0$/, "");
  return lang === "zh" ? `${hrs} 小时前` : `${hrs}h ago`;
}
