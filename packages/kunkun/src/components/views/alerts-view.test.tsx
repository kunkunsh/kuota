import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuotaSnapshot } from "@kuota/core";
import { AlertsView, evaluateAlertRule, type AlertRuleConfig } from "./alerts-view.js";

const NOW = new Date("2026-11-27T12:00:00.000Z");

const SAMPLE_SNAPSHOTS: QuotaSnapshot[] = [
  {
    provider: "claude",
    status: "ok",
    fetchedAt: NOW.toISOString(),
    source: "claude-oauth-usage",
    billingModel: "subscription",
    windows: [
      {
        windowId: "weekly.all",
        usedPercent: 85,
        remainingPercent: 15,
        resetAt: "2026-12-01T00:00:00.000Z", // ~3.5d left in 7d => ~50% elapsed
        windowSeconds: 604_800,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "all",
      },
    ],
    errorCode: null,
  },
  {
    provider: "codex",
    status: "error",
    fetchedAt: NOW.toISOString(),
    source: "codex-app-server",
    billingModel: "subscription",
    windows: [],
    errorCode: "RATE_LIMITED",
  },
];

describe("AlertsView", () => {
  it("renders honest empty state without hardcoded rules when no rules exist", () => {
    const html = renderToStaticMarkup(<AlertsView snapshots={SAMPLE_SNAPSHOTS} now={NOW} />);
    expect(html).toContain("No alert rules configured yet.");
    expect(html).not.toContain("Claude (weekly.all)");
    expect(html).not.toContain("Kunkun Notification");
    expect(html).not.toContain("Banner Toast");
  });

  it("evaluates remaining_below, pace_above, rate_limit, and No data accurately", () => {
    const lowRule: AlertRuleConfig = {
      id: "r1",
      providerId: "claude",
      windowId: "weekly.all",
      metric: "remaining_below",
      threshold: 20,
      enabled: true,
    };
    expect(evaluateAlertRule(lowRule, SAMPLE_SNAPSHOTS, NOW).status).toBe("Triggered");

    const okLowRule: AlertRuleConfig = { ...lowRule, threshold: 10 };
    expect(evaluateAlertRule(okLowRule, SAMPLE_SNAPSHOTS, NOW).status).toBe("OK");

    const paceRule: AlertRuleConfig = {
      id: "r2",
      providerId: "claude",
      windowId: "weekly.all",
      metric: "pace_above",
      threshold: 1.4,
      enabled: true,
    };
    expect(evaluateAlertRule(paceRule, SAMPLE_SNAPSHOTS, NOW).status).toBe("Triggered");

    const rateRule: AlertRuleConfig = {
      id: "r3",
      providerId: "*",
      metric: "rate_limit",
      threshold: 429,
      enabled: true,
    };
    expect(evaluateAlertRule(rateRule, SAMPLE_SNAPSHOTS, NOW).status).toBe("Triggered");

    const missingProviderRule: AlertRuleConfig = {
      id: "r4",
      providerId: "deepseek",
      metric: "remaining_below",
      threshold: 20,
      enabled: true,
    };
    expect(evaluateAlertRule(missingProviderRule, SAMPLE_SNAPSHOTS, NOW).status).toBe("No data");
  });

  it("renders evaluated rules and detectQuotaAlertEvents transitions", () => {
    const prev: QuotaSnapshot[] = [
      {
        ...SAMPLE_SNAPSHOTS[0]!,
        windows: [
          {
            ...SAMPLE_SNAPSHOTS[0]!.windows[0]!,
            usedPercent: 70,
            remainingPercent: 30,
          },
        ],
      },
    ];
    const rules: AlertRuleConfig[] = [
      {
        id: "r1",
        providerId: "claude",
        windowId: "weekly.all",
        metric: "remaining_below",
        threshold: 20,
        enabled: true,
      },
      {
        id: "r2",
        providerId: "antigravity",
        metric: "remaining_below",
        threshold: 20,
        enabled: true,
      },
    ];
    const html = renderToStaticMarkup(
      <AlertsView
        snapshots={SAMPLE_SNAPSHOTS}
        previousSnapshots={prev}
        initialRules={rules}
        now={NOW}
      />,
    );
    expect(html).toContain("Triggered");
    expect(html).toContain("No data");
    expect(html).toContain("Low quota transition");
    expect(html).toContain("15% left");
  });
});
