import { describe, expect, it } from "vitest";
import vectorsFile from "./quota-aggregate-vectors.json" with { type: "json" };
import { aggregateQuota } from "./aggregate.js";
import type { QuotaPortfolio } from "../portfolio.js";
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
});
