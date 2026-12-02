import {
  createDefaultPortfolio,
  getProviderMeta,
  resolveProviderMonthlyPriceUsd,
  type AgentTokens,
  type AgentUsageBucket,
  type AgentUsagePeriod,
  type AgentUsageSnapshotV1,
  type QuotaSnapshot,
} from "@kuota/core";
import type { ActivityTerrainDataPoint } from "../components/charts/activity-terrain.js";

export type AgentDaySummary = AgentUsageBucket;

export interface ActivityBusiestDay {
  readonly date: string;
  readonly tokens: number;
  readonly estimatedUsd: number | null;
}

export interface ActivitySummary {
  readonly currentStreakDays: number;
  readonly activeDaysCount: number;
  readonly busiestDay: ActivityBusiestDay | null;
  readonly totalTokens: number;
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

function sanitizeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function formatScaledUnit(value: number, suffix: string): string {
  if (value >= 100) {
    return `${Math.round(value)}${suffix}`;
  }
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
  return `${text}${suffix}`;
}

export function computeTokensTotal(
  tokens: Pick<AgentTokens, "input" | "cacheRead" | "cacheWrite" | "output"> | null | undefined,
): number {
  if (!tokens) return 0;
  return (
    sanitizeCount(tokens.input) +
    sanitizeCount(tokens.cacheRead) +
    sanitizeCount(tokens.cacheWrite) +
    sanitizeCount(tokens.output)
  );
}

/** Formats large token counts compactly (e.g. `149B`, `303M`, `12.4K`, `850`). */
export function formatCompactTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 1_000) return Math.round(count).toLocaleString("en-US");
  if (count < 1_000_000) {
    const k = count / 1_000;
    return k >= 999.5
      ? formatScaledUnit(count / 1_000_000, "M")
      : formatScaledUnit(k, "K");
  }
  if (count < 1_000_000_000) {
    const m = count / 1_000_000;
    return m >= 999.5
      ? formatScaledUnit(count / 1_000_000_000, "B")
      : formatScaledUnit(m, "M");
  }
  return formatScaledUnit(count / 1_000_000_000, "B");
}

/** Formats USD amounts compactly (e.g. `$16K`, `$1.2K`, `$76.68`). */
export function formatCompactUsd(usd: number): string {
  if (!Number.isFinite(usd)) return "—";
  if (usd < 0) return `-${formatCompactUsd(-usd)}`;
  if (usd >= 1_000_000) {
    return `$${formatScaledUnit(usd / 1_000_000, "M")}`;
  }
  if (usd >= 1_000) {
    const k = usd / 1_000;
    return k >= 999.5
      ? `$${formatScaledUnit(usd / 1_000_000, "M")}`
      : `$${formatScaledUnit(k, "K")}`;
  }
  return `$${usd.toFixed(2)}`;
}

/** Computes rounded cache hit rate: `cacheRead / (input + cacheRead + cacheWrite) * 100`. */
export function computeCacheHitPercent(
  tokens: Pick<AgentTokens, "input" | "cacheRead" | "cacheWrite"> | null | undefined,
): number {
  if (!tokens) return 0;
  const input = sanitizeCount(tokens.input);
  const cacheRead = sanitizeCount(tokens.cacheRead);
  const cacheWrite = sanitizeCount(tokens.cacheWrite);
  const denominator = input + cacheRead + cacheWrite;
  if (denominator <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((cacheRead / denominator) * 100)));
}

/**
 * Sums monthly subscription spend across active subscription snapshots,
 * deduplicated by `provider:accountId`. Returns `null` when no priced subscription is active.
 */
export function computeSubscriptionMonthlySpend(
  snapshots: readonly QuotaSnapshot[],
): number | null {
  const active = snapshots.filter(
    (snap) => snap.status === "ok" || snap.status === "partial",
  );
  if (active.length === 0) return null;

  const portfolio = createDefaultPortfolio(active);
  if (portfolio.members.length === 0) return null;

  let total = 0;
  for (const member of portfolio.members) {
    const snap = active.find(
      (s) =>
        s.provider === member.providerId &&
        (s.accountId ?? "") === (member.accountId ?? ""),
    );
    const meta = getProviderMeta(member.providerId);
    const resolved = resolveProviderMonthlyPriceUsd(
      member.providerId,
      snap?.planType,
      member.monthlyPriceUsd,
    );
    const hasKnownPrice =
      !resolved.estimated ||
      (meta.monthlyPriceUsd !== undefined && meta.monthlyPriceUsd > 0);
    if (hasKnownPrice && Number.isFinite(resolved.monthlyPriceUsd) && resolved.monthlyPriceUsd > 0) {
      total += resolved.monthlyPriceUsd;
    }
  }

  return total > 0 ? total : null;
}

/**
 * Computes rounded ROI multiplier (`estimatedUsd / scaledPeriodSpend`) for `today` (/30),
 * `week` (*7/30), or `month` (*1). Returns `null` if inputs are unavailable or result <= 0.
 */
export function computeRoiMultiplier(
  estimatedUsd: number | null | undefined,
  monthlySpend: number | null | undefined,
  period: AgentUsagePeriod,
): number | null {
  if (
    estimatedUsd === null ||
    estimatedUsd === undefined ||
    !Number.isFinite(estimatedUsd) ||
    estimatedUsd <= 0
  ) {
    return null;
  }
  if (
    monthlySpend === null ||
    monthlySpend === undefined ||
    !Number.isFinite(monthlySpend) ||
    monthlySpend <= 0
  ) {
    return null;
  }

  const periodFactor = period === "today" ? 1 / 30 : period === "week" ? 7 / 30 : 1;
  const periodSpend = monthlySpend * periodFactor;
  if (!Number.isFinite(periodSpend) || periodSpend <= 0) return null;

  const multiplier = Math.round(estimatedUsd / periodSpend);
  return multiplier > 0 ? multiplier : null;
}

function toLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatShortDateKey(dateKey: string): string {
  const parts = dateKey.split("-");
  if (parts.length !== 3) return dateKey;
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = MONTH_NAMES[monthIdx];
  if (!monthName || !Number.isFinite(day)) return dateKey;
  return `${monthName} ${day}`;
}

/** Computes streak (ending today or yesterday), active day count, busiest day, and total tokens. */
export function computeActivitySummary(
  days: readonly AgentDaySummary[],
  now: Date = new Date(),
): ActivitySummary {
  const byDate = new Map<string, ActivityBusiestDay>();
  let totalTokens = 0;

  for (const day of days) {
    const tokens = computeTokensTotal(day.totals.tokens);
    totalTokens += tokens;

    const parsed = new Date(day.startAt);
    if (!Number.isFinite(parsed.getTime())) continue;
    const key = toLocalDateKey(parsed);
    const prev = byDate.get(key);
    const dayEstimated = day.totals.estimatedUsd;
    if (prev) {
      byDate.set(key, {
        date: key,
        tokens: prev.tokens + tokens,
        estimatedUsd:
          prev.estimatedUsd !== null || dayEstimated !== null
            ? (prev.estimatedUsd ?? 0) + (dayEstimated ?? 0)
            : null,
      });
    } else {
      byDate.set(key, {
        date: key,
        tokens,
        estimatedUsd: dayEstimated,
      });
    }
  }

  let activeDaysCount = 0;
  let busiestDay: ActivityBusiestDay | null = null;
  for (const entry of byDate.values()) {
    if (entry.tokens <= 0) continue;
    activeDaysCount += 1;
    if (
      busiestDay === null ||
      entry.tokens > busiestDay.tokens ||
      (entry.tokens === busiestDay.tokens && entry.date > busiestDay.date)
    ) {
      busiestDay = entry;
    }
  }

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const todayTokens = byDate.get(toLocalDateKey(today))?.tokens ?? 0;
  const yesterdayTokens = byDate.get(toLocalDateKey(yesterday))?.tokens ?? 0;

  let currentStreakDays = 0;
  let cursor: Date | null =
    todayTokens > 0 ? today : yesterdayTokens > 0 ? yesterday : null;

  while (cursor !== null) {
    const entry = byDate.get(toLocalDateKey(cursor));
    if (!entry || entry.tokens <= 0) break;
    currentStreakDays += 1;
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1);
  }

  return {
    currentStreakDays,
    activeDaysCount,
    busiestDay,
    totalTokens,
  };
}

/** Converts daily usage buckets (or a full usage snapshot) into ActivityTerrain points. */
export function buildAgentActivityTerrain(
  input: AgentUsageSnapshotV1 | readonly AgentDaySummary[],
): readonly ActivityTerrainDataPoint[] {
  const sourceDays = Array.isArray(input)
    ? input
    : (input as AgentUsageSnapshotV1).days;
  const days = sourceDays.slice(-91);
  const amounts = days.map((bucket) => computeTokensTotal(bucket.totals.tokens));
  const max = Math.max(1, ...amounts);
  return days.map((bucket, index) => {
    const date = new Date(bucket.startAt);
    const amount = amounts[index] ?? 0;
    return {
      col: Math.floor(index / 7),
      row: date.getDay(),
      value: amount === 0 ? 0 : Math.max(18, Math.round((amount / max) * 100)),
      count: bucket.totals.recordCount,
      label: `${date.toLocaleDateString()}: ${amount.toLocaleString()} tokens`,
    };
  });
}
