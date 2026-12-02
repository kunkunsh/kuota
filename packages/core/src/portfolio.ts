import { Schema } from "effect";
import type { QuotaSnapshot, QuotaWindow } from "./types.js";

export const QUOTA_HORIZONS = ["budget", "session"] as const;
export const QuotaHorizonSchema = Schema.Literal(...QUOTA_HORIZONS);
export type QuotaHorizon = Schema.Schema.Type<typeof QuotaHorizonSchema>;

export const WEIGHT_MODES = ["price", "equal", "custom"] as const;
export const WeightModeSchema = Schema.Literal(...WEIGHT_MODES);
export type WeightMode = Schema.Schema.Type<typeof WeightModeSchema>;

export const QuotaPortfolioMemberSchema = Schema.Struct({
  providerId: Schema.String,
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  windowId: Schema.optional(Schema.NullOr(Schema.String)),
  weight: Schema.optional(Schema.NullOr(Schema.Number)),
  monthlyPriceUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  billingDay: Schema.optional(Schema.NullOr(Schema.Number)),
  included: Schema.Boolean,
});
export type QuotaPortfolioMember = Schema.Schema.Type<typeof QuotaPortfolioMemberSchema>;

export const QuotaPortfolioSchema = Schema.Struct({
  id: Schema.String,
  horizon: QuotaHorizonSchema,
  weightMode: WeightModeSchema,
  members: Schema.Array(QuotaPortfolioMemberSchema),
});
export type QuotaPortfolio = Schema.Schema.Type<typeof QuotaPortfolioSchema>;

const TWELVE_HOURS_SEC = 12 * 3600;
const SEVEN_DAYS_SEC = 7 * 24 * 3600;

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

function makeBillingDateUtc(year: number, monthIndex0: number, billingDay: number): Date {
  const clampedDay = Math.max(1, Math.min(billingDay, daysInUtcMonth(year, monthIndex0)));
  return new Date(Date.UTC(year, monthIndex0, clampedDay, 0, 0, 0, 0));
}

/**
 * Resolves the exact calendar-month billing window [cycleStart, cycleEnd] for a monthly plan
 * that does not return `resetAt` from its API (§4.4, §4.6 E20).
 * Clamps end-of-month dates (e.g. billingDay 31 in Feb -> Feb 28/29).
 */
export function resolveMonthlyBillingWindow(
  billingDay: number,
  now: Date = new Date(),
): {
  startAt: string;
  resetAt: string;
  windowSeconds: number;
  daysInCycle: number;
} | null {
  if (!Number.isFinite(billingDay) || billingDay < 1 || billingDay > 31) return null;
  const day = Math.floor(billingDay);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return null;

  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const candidateStart = makeBillingDateUtc(year, month, day);

  let cycleStart: Date;
  let cycleEnd: Date;
  if (nowMs >= candidateStart.getTime()) {
    cycleStart = candidateStart;
    const nextMonth = month === 11 ? 0 : month + 1;
    const nextYear = month === 11 ? year + 1 : year;
    cycleEnd = makeBillingDateUtc(nextYear, nextMonth, day);
  } else {
    const prevMonth = month === 0 ? 11 : month - 1;
    const prevYear = month === 0 ? year - 1 : year;
    cycleStart = makeBillingDateUtc(prevYear, prevMonth, day);
    cycleEnd = candidateStart;
  }

  const windowSeconds = Math.round((cycleEnd.getTime() - cycleStart.getTime()) / 1000);
  return {
    startAt: cycleStart.toISOString(),
    resetAt: cycleEnd.toISOString(),
    windowSeconds,
    daysInCycle: Math.round(windowSeconds / 86_400),
  };
}

export interface WeeklyEquivalent {
  usedWeeks: number;
  elapsedWeeks: number;
  cycleWeeks: number;
}

/**
 * Read-only weekly equivalent for monthly plans (§4.4): never feeds into aggregate math.
 * Returns null if window length is <= 8 days.
 */
export function computeWeeklyEquivalent(
  usedFraction: number,
  elapsedFraction: number,
  windowSeconds: number,
): WeeklyEquivalent | null {
  if (
    !Number.isFinite(usedFraction) ||
    !Number.isFinite(elapsedFraction) ||
    !Number.isFinite(windowSeconds) ||
    windowSeconds <= 8 * 86_400
  ) {
    return null;
  }
  const cycleWeeks = windowSeconds / SEVEN_DAYS_SEC;
  return {
    usedWeeks: usedFraction * cycleWeeks,
    elapsedWeeks: elapsedFraction * cycleWeeks,
    cycleWeeks,
  };
}

export type WindowSelectionResult =
  | { kind: "window"; window: QuotaWindow }
  | { kind: "composite_family"; windows: readonly QuotaWindow[]; windowId: string }
  | { kind: "not_applicable" }
  | { kind: "none" };

function inferWindowSecondsForSelection(window: QuotaWindow): number | null {
  if (
    typeof window.windowSeconds === "number" &&
    Number.isFinite(window.windowSeconds) &&
    window.windowSeconds > 0
  ) {
    return window.windowSeconds;
  }
  if (window.cadence === "session") return 5 * 3600;
  if (window.cadence === "daily") return 24 * 3600;
  if (window.cadence === "weekly") return 7 * 24 * 3600;
  if (window.cadence === "monthly") return 30 * 24 * 3600;
  const id = window.windowId.toLowerCase();
  if (id.includes("month") || id.includes("30d") || id.includes("token_plan"))
    return 30 * 24 * 3600;
  if (id.includes("week") || id.includes("7d") || id === "secondary") return 7 * 24 * 3600;
  if (id.includes("5h") || id.includes("session") || id.includes("rolling") || id === "primary")
    return 5 * 3600;
  if (id.includes("daily") || id.includes("day") || id.includes("24h")) return 24 * 3600;
  return null;
}

function isModelScoped(window: QuotaWindow): boolean {
  if (window.scope === "model") return true;
  if (window.scope === "all" || window.scope === "family") return false;
  const id = window.windowId.toLowerCase();
  return (
    id.startsWith("weekly.") &&
    id !== "weekly.all" &&
    !id.includes("gemini") &&
    !id.includes("claude-gpt")
  );
}

function isFamilyScoped(window: QuotaWindow): boolean {
  if (window.scope === "family") return true;
  if (window.scope === "all" || window.scope === "model") return false;
  const id = window.windowId.toLowerCase();
  return id.startsWith("gemini.") || id.startsWith("claude-gpt.");
}

/**
 * Selects the representative window(s) of a provider for a given portfolio horizon (§4.4, §3 E15, §4.6 E19).
 * - `budget`: longest `all`-scope window (> 12h preferred; falls back to longest non-model window).
 * - `session`: shortest `all`-scope window <= 12h; if provider has windows but none <= 12h, returns `not_applicable`.
 * - Multi-family providers (e.g. Antigravity `gemini.*` + `claude-gpt.*`) without an `all` window combine
 *   matching-horizon family windows via `composite_family`.
 */
export function selectPortfolioWindow(
  snapshot: QuotaSnapshot,
  horizon: QuotaHorizon,
  explicitWindowId?: string | null,
): WindowSelectionResult {
  if (snapshot.windows.length === 0) return { kind: "none" };

  if (explicitWindowId) {
    const exact = snapshot.windows.find((w) => w.windowId === explicitWindowId);
    return exact ? { kind: "window", window: exact } : { kind: "none" };
  }

  const allScope = snapshot.windows.filter((w) => !isModelScoped(w) && !isFamilyScoped(w));
  const familyScope = snapshot.windows.filter((w) => isFamilyScoped(w));

  const pickFromList = (list: readonly QuotaWindow[]): QuotaWindow | null => {
    if (list.length === 0) return null;
    if (horizon === "session") {
      const short = list
        .map((w) => ({ w, sec: inferWindowSecondsForSelection(w) }))
        .filter(
          (x): x is { w: QuotaWindow; sec: number } => x.sec !== null && x.sec <= TWELVE_HOURS_SEC,
        )
        .sort((a, b) => a.sec - b.sec);
      return short[0]?.w ?? null;
    }
    const long = list
      .map((w) => ({ w, sec: inferWindowSecondsForSelection(w) ?? 0 }))
      .filter((x) => x.sec > TWELVE_HOURS_SEC)
      .sort((a, b) => b.sec - a.sec);
    if (long.length > 0) return long[0]!.w;
    const sorted = [...list].sort(
      (a, b) => (inferWindowSecondsForSelection(b) ?? 0) - (inferWindowSecondsForSelection(a) ?? 0),
    );
    return sorted[0] ?? null;
  };

  if (allScope.length > 0) {
    const chosen = pickFromList(allScope);
    if (chosen) return { kind: "window", window: chosen };
    if (horizon === "session") return { kind: "not_applicable" };
  }

  if (familyScope.length > 0) {
    const matching = familyScope.filter((w) => {
      const sec = inferWindowSecondsForSelection(w);
      if (sec === null) return horizon === "budget";
      return horizon === "session" ? sec <= TWELVE_HOURS_SEC : sec > TWELVE_HOURS_SEC;
    });
    if (matching.length === 1) {
      return { kind: "window", window: matching[0]! };
    }
    if (matching.length > 1) {
      return {
        kind: "composite_family",
        windows: matching,
        windowId: horizon === "session" ? "family.5h" : "family.budget",
      };
    }
    if (horizon === "session") return { kind: "not_applicable" };
  }

  // Only model-scoped windows exist
  if (horizon === "session") return { kind: "not_applicable" };
  return { kind: "none" };
}

function resolveDefaultWindowId(snap: QuotaSnapshot, horizon: QuotaHorizon): string | undefined {
  if (snap.provider !== "antigravity") return undefined;
  const geminiWindows = snap.windows.filter((w) => w.windowId.toLowerCase().startsWith("gemini."));
  if (geminiWindows.length === 0) return undefined;

  if (horizon === "session") {
    const exact5h = geminiWindows.find((w) => w.windowId.toLowerCase() === "gemini.5h");
    if (exact5h) return exact5h.windowId;
    const short = geminiWindows
      .map((w) => ({ w, sec: inferWindowSecondsForSelection(w) }))
      .filter(
        (x): x is { w: QuotaWindow; sec: number } => x.sec !== null && x.sec <= TWELVE_HOURS_SEC,
      )
      .sort((a, b) => a.sec - b.sec);
    return short[0]?.w.windowId;
  }

  const exactWeekly = geminiWindows.find((w) => w.windowId.toLowerCase() === "gemini.weekly");
  if (exactWeekly) return exactWeekly.windowId;
  const long = geminiWindows
    .map((w) => ({ w, sec: inferWindowSecondsForSelection(w) }))
    .filter(
      (x): x is { w: QuotaWindow; sec: number } => x.sec !== null && x.sec > TWELVE_HOURS_SEC,
    )
    .sort((a, b) => b.sec - a.sec);
  return long[0]?.w.windowId;
}

/** Builds a default portfolio from the connected/subscription snapshots in order (§4.4). */
export function createDefaultPortfolio(
  snapshots: readonly QuotaSnapshot[],
  options: {
    horizon?: QuotaHorizon;
    weightMode?: WeightMode;
    overrides?: readonly Partial<QuotaPortfolioMember>[];
  } = {},
): QuotaPortfolio {
  const horizon = options.horizon ?? "budget";
  const overrideByKey = new Map<string, Partial<QuotaPortfolioMember>>();
  const overrideByProvider = new Map<string, Partial<QuotaPortfolioMember>>();
  for (const item of options.overrides ?? []) {
    if (!item.providerId) continue;
    const key = `${item.providerId}:${item.accountId ?? ""}`;
    overrideByKey.set(key, item);
    if (!item.accountId) overrideByProvider.set(item.providerId, item);
  }

  const members: QuotaPortfolioMember[] = [];
  const seen = new Set<string>();
  for (const snap of snapshots) {
    const isSub =
      snap.billingModel === "subscription" ||
      (snap.windows.length > 0 && snap.billingModel !== "balance");
    if (!isSub) continue;
    const key = `${snap.provider}:${snap.accountId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ov = overrideByKey.get(key) ?? overrideByProvider.get(snap.provider);
    const windowId =
      ov?.windowId !== undefined ? ov.windowId : resolveDefaultWindowId(snap, horizon);
    members.push({
      providerId: snap.provider,
      ...(snap.accountId ? { accountId: snap.accountId } : {}),
      ...(windowId !== undefined ? { windowId } : {}),
      ...(ov?.weight !== undefined ? { weight: ov.weight } : {}),
      ...(ov?.monthlyPriceUsd !== undefined ? { monthlyPriceUsd: ov.monthlyPriceUsd } : {}),
      ...(ov?.billingDay !== undefined ? { billingDay: ov.billingDay } : {}),
      included: ov?.included ?? true,
    });
  }

  return {
    id: "default",
    horizon,
    weightMode: options.weightMode ?? "price",
    members,
  };
}
