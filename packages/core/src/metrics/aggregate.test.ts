import { describe, expect, it } from "vitest";
import vectorsFile from "./quota-aggregate-vectors.json" with { type: "json" };
import { aggregateProviderPool, aggregateQuota, groupProviderPools } from "./aggregate.js";
import { createDefaultPortfolio, type QuotaPortfolio } from "../portfolio.js";
import type { QuotaSnapshot } from "../types.js";

interface VectorExpected {
  status: string;
  remaining: number;
  expectedRemaining: number;
  delta: number;
  coverage: number;
  approximate: boolean;
  singleEffective?: boolean;
  memberCount: number;
  excludedCount: number;
  excludedReasons?: Record<string, string>;
  notApplicable?: string[];
  worst: { providerId: string; kind: string } | null;
}

describe("aggregateQuota golden vectors", () => {
  it.each(vectorsFile.vectors)("$id: $description", (vector) => {
    const result = aggregateQuota(
      vector.snapshots as unknown as readonly QuotaSnapshot[],
      vector.portfolio as unknown as QuotaPortfolio,
      new Date(vector.now),
    );
    const expected = vector.expected as unknown as VectorExpected;

    expect(result.status).toBe(expected.status);
    expect(result.remaining).toBeCloseTo(expected.remaining, 5);
    expect(result.expectedRemaining).toBeCloseTo(expected.expectedRemaining, 5);
    expect(result.delta).toBeCloseTo(expected.delta, 5);
    expect(result.coverage).toBeCloseTo(expected.coverage, 5);
    expect(result.approximate).toBe(expected.approximate);
    expect(result.members).toHaveLength(expected.memberCount);
    expect(result.excluded).toHaveLength(expected.excludedCount);

    if (expected.singleEffective !== undefined) {
      expect(result.singleEffective).toBe(expected.singleEffective);
    }

    if (expected.excludedReasons) {
      for (const [providerId, reason] of Object.entries(expected.excludedReasons)) {
        const entry = result.excluded.find((e) => e.providerId === providerId);
        expect(entry?.reason).toBe(reason);
      }
    }

    if (expected.notApplicable) {
      expect(result.notApplicable).toEqual(expected.notApplicable);
    }

    if (expected.worst === null) {
      expect(result.worst).toBeNull();
    } else {
      expect(result.worst).toMatchObject(expected.worst);
    }

    // Linear identity: sum(w_hat * delta_i) === delta and sum(w_hat) === 1 when members non-empty
    if (result.members.length > 0) {
      const weightSum = result.members.reduce((acc, m) => acc + m.weight, 0);
      const contribSum = result.members.reduce((acc, m) => acc + m.contribution, 0);
      expect(weightSum).toBeCloseTo(1, 6);
      expect(contribSum).toBeCloseTo(result.delta, 6);
    }
  });

  it("excludes inferred-duration windows from aggregate (E9)", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const result = aggregateQuota(
      [
        {
          provider: "antigravity",
          status: "ok",
          fetchedAt: now.toISOString(),
          source: "agy-cli-print",
          windows: [
            {
              windowId: "gemini.quota",
              usedPercent: 40,
              remainingPercent: 60,
              resetAt: "2026-11-29T00:00:00.000Z",
              windowSeconds: 604800,
              durationSource: "inferred",
              cadence: "other",
              scope: "family",
            },
          ],
          errorCode: null,
        },
      ],
      {
        id: "default",
        horizon: "budget",
        weightMode: "equal",
        members: [{ providerId: "antigravity", included: true }],
      },
      now,
    );
    expect(result.status).toBe("insufficient");
    expect(result.excluded[0]?.reason).toBe("inferred_duration");
  });

  it("includes idle notStarted session windows at 100% available (E4)", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const result = aggregateQuota(
      [
        {
          provider: "claude",
          status: "ok",
          fetchedAt: now.toISOString(),
          source: "claude-oauth-usage",
          windows: [
            {
              windowId: "session.5h",
              usedPercent: 0,
              remainingPercent: 100,
              resetAt: null,
              windowSeconds: 18000,
              durationSource: "catalog",
              cadence: "session",
              scope: "all",
              notStarted: true,
            },
          ],
          errorCode: null,
        },
      ],
      {
        id: "default",
        horizon: "session",
        weightMode: "equal",
        members: [{ providerId: "claude", included: true }],
      },
      now,
    );
    expect(result.status).toBe("on_pace");
    expect(result.remaining).toBe(1);
    expect(result.expectedRemaining).toBe(1);
    expect(result.delta).toBe(0);
    expect(result.members[0]?.status).toBe("idle");
  });

  it("supports multi-account Provider Pool and Total Pool via accountId + price weights", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const resetSoon = "2026-11-28T00:00:00.000Z"; // 1d left -> 6/7 elapsed -> expected = 1/7
    const resetMid = "2026-11-30T12:00:00.000Z"; // 3.5d left -> 3.5/7 elapsed -> expected = 0.5
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        accountId: "personal",
        accountLabel: "Personal Ultra",
        planType: "max20x",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: resetSoon,
            windowSeconds: 604800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "claude",
        accountId: "work",
        accountLabel: "Work Pro",
        planType: "pro",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 40,
            remainingPercent: 60,
            resetAt: resetMid,
            windowSeconds: 604800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        accountId: "team-a",
        accountLabel: "Team A",
        planType: "pro",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "codex-app-server",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 20,
            remainingPercent: 80,
            resetAt: resetMid,
            windowSeconds: 604800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];

    const portfolio = createDefaultPortfolio(snapshots, {
      horizon: "budget",
      weightMode: "price",
      overrides: [
        { providerId: "claude", accountId: "personal", monthlyPriceUsd: 200 },
        { providerId: "claude", accountId: "work", monthlyPriceUsd: 20 },
        { providerId: "codex", accountId: "team-a", monthlyPriceUsd: 200 },
      ],
    });
    expect(portfolio.members).toHaveLength(3);

    // 1. Single-provider Pool for Claude: weights 200/220 vs 20/220
    const claudePool = aggregateProviderPool(snapshots, "claude", portfolio, now);
    expect(claudePool.members).toHaveLength(2);
    expect(claudePool.members[0]?.accountId).toBe("personal");
    expect(claudePool.members[0]?.accountLabel).toBe("Personal Ultra");
    expect(claudePool.members[0]?.weight).toBeCloseTo(200 / 220, 6);
    expect(claudePool.members[1]?.weight).toBeCloseTo(20 / 220, 6);
    expect(claudePool.remaining).toBeCloseTo((20 / 220) * 0.6, 6);
    expect(claudePool.worst?.accountId).toBe("personal");
    expect(claudePool.worst?.accountLabel).toBe("Personal Ultra");

    // 2. Total multi-account Pool across all 3 accounts (200 + 20 + 200 = 420)
    const totalPool = aggregateQuota(snapshots, portfolio, now);
    expect(totalPool.members).toHaveLength(3);
    expect(totalPool.coverage).toBeCloseTo(1, 6);
    expect(totalPool.remaining).toBeCloseTo((20 * 0.6 + 200 * 0.8) / 420, 6);

    // 3. groupProviderPools
    const grouped = groupProviderPools(snapshots, portfolio, now);
    expect(grouped.get("claude")?.members).toHaveLength(2);
    expect(grouped.get("codex")?.members).toHaveLength(1);
  });

  it("createDefaultPortfolio prefers primary gemini.* window for Antigravity without averaging claude-gpt", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const agySnapshot: QuotaSnapshot = {
      provider: "antigravity",
      status: "ok",
      fetchedAt: now.toISOString(),
      source: "agy-cli-print",
      billingModel: "subscription",
      planType: "Ultra",
      windows: [
        {
          windowId: "gemini.weekly",
          usedPercent: 2,
          remainingPercent: 98,
          resetAt: "2026-12-01T00:00:00.000Z",
          windowSeconds: 604_800,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "family",
          scopeLabel: "Gemini",
        },
        {
          windowId: "claude-gpt.weekly",
          usedPercent: 100,
          remainingPercent: 0,
          resetAt: "2026-12-01T00:00:00.000Z",
          windowSeconds: 604_800,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "family",
          scopeLabel: "Claude + GPT",
        },
        {
          windowId: "gemini.5h",
          usedPercent: 10,
          remainingPercent: 90,
          resetAt: "2026-11-27T04:00:00.000Z",
          windowSeconds: 18_000,
          durationSource: "catalog",
          cadence: "session",
          scope: "family",
          scopeLabel: "Gemini",
        },
        {
          windowId: "claude-gpt.5h",
          usedPercent: 80,
          remainingPercent: 20,
          resetAt: "2026-11-27T04:00:00.000Z",
          windowSeconds: 18_000,
          durationSource: "catalog",
          cadence: "session",
          scope: "family",
          scopeLabel: "Claude + GPT",
        },
      ],
      errorCode: null,
    };

    const budgetPortfolio = createDefaultPortfolio([agySnapshot], { horizon: "budget" });
    expect(budgetPortfolio.members[0]?.windowId).toBe("gemini.weekly");

    const budgetAgg = aggregateQuota([agySnapshot], budgetPortfolio, now);
    expect(budgetAgg.members[0]?.windowId).toBe("gemini.weekly");
    expect(budgetAgg.remaining).toBeCloseTo(0.98, 5);

    const sessionPortfolio = createDefaultPortfolio([agySnapshot], { horizon: "session" });
    expect(sessionPortfolio.members[0]?.windowId).toBe("gemini.5h");

    const sessionAgg = aggregateQuota([agySnapshot], sessionPortfolio, now);
    expect(sessionAgg.members[0]?.windowId).toBe("gemini.5h");
    expect(sessionAgg.remaining).toBeCloseTo(0.9, 5);

    const overridePortfolio = createDefaultPortfolio([agySnapshot], {
      horizon: "budget",
      overrides: [{ providerId: "antigravity", windowId: "claude-gpt.weekly" }],
    });
    expect(overridePortfolio.members[0]?.windowId).toBe("claude-gpt.weekly");
  });
});
