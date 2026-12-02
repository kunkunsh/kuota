import { describe, expect, it } from "vitest";
import type { AgentUsageBucket, QuotaSnapshot } from "@kuota/core";
import {
  computeActivitySummary,
  computeCacheHitPercent,
  computeRoiMultiplier,
  computeSubscriptionMonthlySpend,
  formatCompactTokens,
  formatCompactUsd,
  formatShortDateKey,
} from "./usage-metrics.js";

function dayBucket(
  localYear: number,
  localMonth: number,
  localDay: number,
  input: number,
  estimatedUsd: number | null = null,
): AgentUsageBucket {
  const start = new Date(localYear, localMonth - 1, localDay);
  return {
    startAt: start.toISOString(),
    totals: {
      tokens: {
        input,
        cacheWrite: 0,
        cacheRead: 0,
        output: 0,
        reasoning: 0,
      },
      estimatedUsd,
      reportedUsd: null,
      unpricedRecords: 0,
      recordCount: input > 0 ? 1 : 0,
    },
    providers: {},
  };
}

function subSnapshot(
  provider: string,
  options: {
    accountId?: string | null;
    planType?: string | null;
    status?: QuotaSnapshot["status"];
    billingModel?: QuotaSnapshot["billingModel"];
  } = {},
): QuotaSnapshot {
  return {
    provider,
    status: options.status ?? "ok",
    fetchedAt: "2026-11-28T12:00:00.000Z",
    source: `${provider}-test`,
    accountId: options.accountId ?? null,
    billingModel: options.billingModel ?? "subscription",
    planType: options.planType ?? null,
    windows: [
      {
        windowId: "weekly.all",
        usedPercent: 25,
        remainingPercent: 75,
        resetAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    errorCode: null,
  };
}

describe("usage-metrics helpers", () => {
  it("formats compact token counts accurately across B / M / K / small ranges", () => {
    expect(formatCompactTokens(0)).toBe("0");
    expect(formatCompactTokens(-10)).toBe("0");
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(12_400)).toBe("12.4K");
    expect(formatCompactTokens(12_000)).toBe("12K");
    expect(formatCompactTokens(303_000_000)).toBe("303M");
    expect(formatCompactTokens(8_400_000_000)).toBe("8.4B");
    expect(formatCompactTokens(149_000_000_000)).toBe("149B");
    expect(formatCompactTokens(999_950)).toBe("1M");
  });

  it("formats compact USD amounts cleanly", () => {
    expect(formatCompactUsd(0)).toBe("$0.00");
    expect(formatCompactUsd(76.68)).toBe("$76.68");
    expect(formatCompactUsd(1_200)).toBe("$1.2K");
    expect(formatCompactUsd(16_000)).toBe("$16K");
    expect(formatCompactUsd(1_500_000)).toBe("$1.5M");
    expect(formatCompactUsd(Number.NaN)).toBe("—");
  });

  it("computes cache hit percentage using input + cacheRead + cacheWrite denominator", () => {
    expect(computeCacheHitPercent(null)).toBe(0);
    expect(computeCacheHitPercent({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBe(0);
    expect(computeCacheHitPercent({ input: 20, cacheRead: 70, cacheWrite: 10 })).toBe(70);
    expect(computeCacheHitPercent({ input: 100, cacheRead: 900, cacheWrite: 0 })).toBe(90);
  });

  it("computes deduplicated active subscription monthly spend", () => {
    expect(computeSubscriptionMonthlySpend([])).toBeNull();
    expect(
      computeSubscriptionMonthlySpend([
        subSnapshot("openai", { billingModel: "balance" }),
        subSnapshot("codex", { status: "unauthenticated" }),
      ]),
    ).toBeNull();

    const spend = computeSubscriptionMonthlySpend([
      subSnapshot("codex", { accountId: "a1", planType: "Plus" }), // $20
      subSnapshot("codex", { accountId: "a1", planType: "Plus" }), // duplicate ignored
      subSnapshot("claude", { accountId: "personal", planType: "Max 20x" }), // $200
      subSnapshot("claude", { accountId: "work", planType: "Pro" }), // $20
      subSnapshot("antigravity", { status: "error" }), // inactive ignored
    ]);
    expect(spend).toBe(240);
  });

  it("computes ROI multiplier for 1d, 7d, and 30d periods", () => {
    // $200/mo -> $6.6667/day, $46.6667/week, $200/month
    expect(computeRoiMultiplier(347, 200, "today")).toBe(52);
    expect(computeRoiMultiplier(233.33, 200, "week")).toBe(5);
    expect(computeRoiMultiplier(10_400, 200, "month")).toBe(52);

    // Unavailable or <= 0 cases
    expect(computeRoiMultiplier(null, 200, "today")).toBeNull();
    expect(computeRoiMultiplier(0, 200, "today")).toBeNull();
    expect(computeRoiMultiplier(100, null, "month")).toBeNull();
    expect(computeRoiMultiplier(1, 200, "month")).toBeNull(); // rounds to 0
  });

  it("computes activity streak, active days, busiest day, and total tokens", () => {
    const now = new Date(2026, 10, 28, 15, 0, 0); // Nov 28, 2026 local
    const days: AgentUsageBucket[] = [
      dayBucket(2026, 11, 24, 1_000, 2),
      dayBucket(2026, 11, 25, 0, null),
      dayBucket(2026, 11, 26, 2_000, 4),
      dayBucket(2026, 11, 27, 8_400_000_000, 1200),
      dayBucket(2026, 11, 28, 500_000, 10),
    ];

    const summary = computeActivitySummary(days, now);
    expect(summary.currentStreakDays).toBe(3);
    expect(summary.activeDaysCount).toBe(4);
    expect(summary.busiestDay).toEqual({
      date: "2026-11-27",
      tokens: 8_400_000_000,
      estimatedUsd: 1200,
    });
    expect(summary.totalTokens).toBe(8_400_503_000);
    expect(formatShortDateKey("2026-11-27")).toBe("Nov 27");
  });

  it("keeps streak active when today has 0 tokens but yesterday was active, and resets when both are 0", () => {
    const now = new Date(2026, 10, 28, 9, 0, 0);
    const yesterdayActive: AgentUsageBucket[] = [
      dayBucket(2026, 11, 26, 500),
      dayBucket(2026, 11, 27, 800),
      dayBucket(2026, 11, 28, 0),
    ];
    expect(computeActivitySummary(yesterdayActive, now).currentStreakDays).toBe(2);

    const brokenStreak: AgentUsageBucket[] = [
      dayBucket(2026, 11, 26, 500),
      dayBucket(2026, 11, 27, 0),
      dayBucket(2026, 11, 28, 0),
    ];
    expect(computeActivitySummary(brokenStreak, now).currentStreakDays).toBe(0);
    expect(computeActivitySummary([], now)).toEqual({
      currentStreakDays: 0,
      activeDaysCount: 0,
      busiestDay: null,
      totalTokens: 0,
    });
  });
});
