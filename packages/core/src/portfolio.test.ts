import { describe, expect, it } from "vitest";
import {
  computeWeeklyEquivalent,
  createDefaultPortfolio,
  resolveMonthlyBillingWindow,
  selectPortfolioWindow,
} from "./portfolio.js";
import { normalizePriceToMonthlyUsd, resolveProviderMonthlyPriceUsd } from "./catalog.js";
import type { QuotaSnapshot } from "./types.js";

describe("portfolio helpers", () => {
  it("resolves 28-day and 31-day calendar billing months with end-of-month clamping", () => {
    const feb = resolveMonthlyBillingWindow(31, new Date("2026-02-15T12:00:00.000Z"));
    expect(feb).toEqual({
      startAt: "2026-01-31T00:00:00.000Z",
      resetAt: "2026-02-28T00:00:00.000Z",
      windowSeconds: 28 * 86_400,
      daysInCycle: 28,
    });

    const oct = resolveMonthlyBillingWindow(1, new Date("2026-10-16T12:00:00.000Z"));
    expect(oct).toEqual({
      startAt: "2026-10-01T00:00:00.000Z",
      resetAt: "2026-11-01T00:00:00.000Z",
      windowSeconds: 31 * 86_400,
      daysInCycle: 31,
    });
  });

  it("computes read-only weekly equivalent for monthly windows without dividing by 4", () => {
    const eq = computeWeeklyEquivalent(0.4, 12 / 30, 30 * 86_400);
    expect(eq).not.toBeNull();
    expect(eq?.cycleWeeks).toBeCloseTo(30 / 7, 5);
    expect(eq?.usedWeeks).toBeCloseTo((0.4 * 30) / 7, 5);
    expect(eq?.elapsedWeeks).toBeCloseTo((0.4 * 30) / 7, 5);
    expect(computeWeeklyEquivalent(0.5, 0.5, 7 * 86_400)).toBeNull();
  });

  it("selects budget and session windows and marks monthly-only plans not_applicable in session", () => {
    const multi: QuotaSnapshot = {
      provider: "opencodego",
      status: "ok",
      fetchedAt: "2026-11-27T00:00:00.000Z",
      source: "opencode-go-api",
      billingModel: "subscription",
      windows: [
        {
          windowId: "session.rolling",
          usedPercent: 10,
          remainingPercent: 90,
          resetAt: "2026-11-27T02:00:00.000Z",
          windowSeconds: 18_000,
          durationSource: "catalog",
          cadence: "session",
          scope: "all",
        },
        {
          windowId: "weekly",
          usedPercent: 25,
          remainingPercent: 75,
          resetAt: "2026-11-30T00:00:00.000Z",
          windowSeconds: 604_800,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "all",
        },
        {
          windowId: "monthly",
          usedPercent: 40,
          remainingPercent: 60,
          resetAt: "2026-12-15T00:00:00.000Z",
          windowSeconds: 2_592_000,
          durationSource: "catalog",
          cadence: "monthly",
          scope: "all",
        },
      ],
      errorCode: null,
    };

    expect(selectPortfolioWindow(multi, "budget")).toMatchObject({
      kind: "window",
      window: { windowId: "monthly" },
    });
    expect(selectPortfolioWindow(multi, "session")).toMatchObject({
      kind: "window",
      window: { windowId: "session.rolling" },
    });

    const monthlyOnly: QuotaSnapshot = {
      ...multi,
      provider: "mimo",
      windows: [multi.windows[2]!],
    };
    expect(selectPortfolioWindow(monthlyOnly, "session")).toEqual({ kind: "not_applicable" });
  });

  it("normalizes prices and flags unknown plans as estimated", () => {
    expect(resolveProviderMonthlyPriceUsd("claude", "Max 20x")).toEqual({
      monthlyPriceUsd: 200,
      estimated: false,
    });
    expect(resolveProviderMonthlyPriceUsd("unknown_vendor").estimated).toBe(true);
    expect(normalizePriceToMonthlyUsd(120, "annual", "USD")).toBeCloseTo(10, 5);
    expect(normalizePriceToMonthlyUsd(72, "monthly", "CNY")).toBeCloseTo(10, 5);

    const portfolio = createDefaultPortfolio([
      {
        provider: "claude",
        status: "ok",
        fetchedAt: "2026-11-27T00:00:00.000Z",
        source: "test",
        billingModel: "subscription",
        windows: [],
        errorCode: null,
      },
      {
        provider: "deepseek",
        status: "ok",
        fetchedAt: "2026-11-27T00:00:00.000Z",
        source: "test",
        billingModel: "balance",
        windows: [],
        errorCode: null,
      },
    ]);
    expect(portfolio.members.map((m) => m.providerId)).toEqual(["claude"]);
  });
});
