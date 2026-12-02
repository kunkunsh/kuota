import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AGENT_PROVIDER_IDS,
  aggregateQuota,
  createDefaultPortfolio,
  summarizeAgentUsage,
  type AgentUsageRecord,
  type AgentUsageSnapshotV1,
  type QuotaSnapshot,
} from "@kuota/core";
import { KuotaDashboard } from "./app.js";
import { PacedProgress } from "./components/paced-progress.js";
import { AggregateBar } from "./components/aggregate-bar.js";
import { IslandView } from "./components/views/island-view.js";
import { DataSyncView } from "./components/views/data-sync-view.js";
import { BenchmarksView } from "./components/views/benchmarks-view.js";
import { OverviewView } from "./components/views/overview-view.js";
import { HistoryView } from "./components/views/history-view.js";
import { MenuBarPopoverView } from "./components/views/menu-bar-popover-view.js";
import { MetricCard } from "./components/charts/metric-card.js";
import { SpendingRing } from "./components/charts/spending-ring.js";

describe("PacedProgress Component", () => {
  it("renders a progressbar with remaining balance and white pace tick", () => {
    const html = renderToStaticMarkup(
      <PacedProgress remainingPercent={42} idealRemainingPercent={45} quality="exact" />,
    );
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="42"');
    expect(html).toContain("Ideal time-based pace is 45.0% remaining (exact)");
    expect(html).toContain("left:45%");
    expect(html).toContain("42% left");
  });

  it("omits the white tick marker when idealRemainingPercent is null", () => {
    const html = renderToStaticMarkup(
      <PacedProgress remainingPercent={60} idealRemainingPercent={null} />,
    );
    expect(html).toContain('aria-valuenow="60"');
    expect(html).toContain("unproven or rolling");
    expect(html).not.toContain("Ideal remaining pace:");
  });

  it("renders dashed tick for inferred duration and aging border for stale-ish readings", () => {
    const html = renderToStaticMarkup(
      <PacedProgress
        remainingPercent={55}
        idealRemainingPercent={50}
        quality="inferred"
        freshness="aging"
      />,
    );
    expect(html).toContain("kuota-tick-dashed");
    expect(html).toContain("opacity-60");
    expect(html).toContain("≤55%");
  });
});

describe("AggregateBar Component", () => {
  it("renders stacked segments, white pace tick, and worst-item notice", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 83,
            remainingPercent: 17,
            resetAt: "2026-11-30T15:00:00.000Z",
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
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: "2026-11-27T03:13:00.000Z",
            windowSeconds: 604_800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];
    const portfolio = createDefaultPortfolio(snapshots);
    const agg = aggregateQuota(snapshots, portfolio, now);
    const html = renderToStaticMarkup(
      <AggregateBar aggregate={agg} now={now} horizon="budget" weightMode="price" />,
    );
    expect(html).toContain("AI QUOTA · AGGREGATE");
    expect(html).toContain("9%");
    expect(html).toContain("Codex");
    expect(html).toContain("Exhausted");
    expect(html).toContain("3h 13m");
    expect(html).toContain("wt 50%");
  });
});

describe("KuotaDashboard App & Views", () => {
  it("creates valid React element for KuotaDashboard", () => {
    const el = <KuotaDashboard initialRoute="overview" />;
    expect(React.isValidElement(el)).toBe(true);
    expect(el.props.initialRoute).toBe("overview");
  });

  it("OverviewView renders aggregate card and provider cards cleanly", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "codex",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "codex-app-server",
        billingModel: "subscription",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 40,
            remainingPercent: 60,
            resetAt: "2026-11-30T12:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "claude",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        billingModel: "subscription",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 50,
            remainingPercent: 50,
            resetAt: "2026-11-30T12:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(<OverviewView snapshots={snapshots} now={now} />);
    expect(html).toContain("AI QUOTA · AGGREGATE");
    expect(html).toContain("Codex");
    expect(html).toContain("Claude");
    expect(html).toContain("55%");
  });

  it("OverviewView renders inline loading card on first run with empty snapshots while refreshing", () => {
    const html = renderToStaticMarkup(<OverviewView snapshots={[]} isRefreshing />);
    expect(html).toContain("Connecting to local AI quota providers...");
    expect(html).not.toContain("No active providers matching the current filter.");
  });

  it("OverviewView renders credits, reset credits count, and Reset Limit button when available", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "codex",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "codex-app-server",
        billingModel: "subscription",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: "2026-11-30T12:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        credits: { hasCredits: true, balance: 1500, unlimited: false },
        resetCredits: { availableCount: 2, resetsAt: "2026-11-30T12:00:00.000Z" },
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(<OverviewView snapshots={snapshots} now={now} />);
    expect(html).toContain("1,500 credits available");
    expect(html).toContain("2 rate-limit resets available");
    expect(html).toContain("Reset Limit");
  });

  it("MenuBarPopoverView renders compact aggregate bar and active subscriptions", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        billingModel: "subscription",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 44,
            remainingPercent: 56,
            resetAt: "2026-11-30T15:00:00.000Z",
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
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "codex-app-server",
        billingModel: "subscription",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 61,
            remainingPercent: 39,
            resetAt: "2026-11-29T06:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];
    const html = renderToStaticMarkup(<MenuBarPopoverView snapshots={snapshots} />);
    expect(html).toContain("AI QUOTA · AGGREGATE");
    expect(html).toContain("SUBSCRIPTIONS (2)");
    expect(html).toContain("Agg %");
  });

  it("OverviewView renders Multi-Account Provider Pool cards and Total Pool aggregate", () => {
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        accountId: "personal",
        accountLabel: "Personal",
        status: "ok",
        fetchedAt: "2026-11-27T05:00:00.000Z",
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 80,
            remainingPercent: 20,
            resetAt: "2026-11-30T05:00:00.000Z",
            windowSeconds: 604_800,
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
        accountLabel: "Work",
        status: "ok",
        fetchedAt: "2026-11-27T05:00:00.000Z",
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 10,
            remainingPercent: 90,
            resetAt: "2026-12-01T05:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];
    const html = renderToStaticMarkup(
      <OverviewView snapshots={snapshots} now={new Date("2026-11-27T05:01:00.000Z")} />,
    );
    expect(html).toContain("Pool (2 accounts)");
    expect(html).toContain("Personal");
    expect(html).toContain("Work");
    expect(html).toContain("Per-Account");
  });

  it("creates valid React element for DataSyncView", () => {
    const el = <DataSyncView />;
    expect(React.isValidElement(el)).toBe(true);
  });

  it("BenchmarksView enforces k ≥ 50 anonymity notice per Gallery QA", () => {
    const html = renderToStaticMarkup(<BenchmarksView />);
    expect(html).toContain("k ≥ 50 Anonymity");
    expect(html).toContain("at least 50 independent subscribers");
  });

  it("HistoryView renders forecast hero and raw snapshot inspector table", () => {
    const events: any[] = [
      {
        schemaVersion: 1,
        eventId: "event-1234567890abcdef",
        kind: "quota_observed",
        recordedAt: "2026-11-06T10:00:00.000Z",
        fetchedAt: "2026-11-06T10:00:00.000Z",
        sourceFreshness: "live",
        deviceId: "test-dev",
        accountScope: null,
        provider: "claude",
        windowId: "weekly",
        usedPercent: 55,
        remainingPercent: 45,
        resetAt: "2026-11-12T00:00:00.000Z",
        rawSourceName: "test",
      },
    ];
    const html = renderToStaticMarkup(<HistoryView events={events} />);
    expect(html).toContain("Quota Usage — History &amp; Forecast");
    expect(html).toContain("Raw Snapshot Logs &amp; Inspector");
    expect(html).toContain("quota_observed");
    expect(html).toContain("1 total events in journal");
  });

  it("IslandView creates compact widget with white tick per provider row", () => {
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: "2026-11-06T00:00:00.000Z",
        source: "claude-oauth-usage",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 40,
            remainingPercent: 60,
            resetAt: "2026-11-10T00:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(<IslandView snapshots={snapshots} />);
    expect(html).toContain("max-w-[420px]");
    expect(html).toContain("Claude");
  });

  it("MetricCard and SpendingRing render empty defaults with no fake financial figures", () => {
    const metricHtml = renderToStaticMarkup(<MetricCard />);
    expect(metricHtml).not.toContain("$51,612");
    expect(metricHtml).not.toContain("$32,060");
    expect(metricHtml).not.toContain("Sep 15");
    expect(metricHtml).toContain("No time-series data available");

    const ringHtml = renderToStaticMarkup(<SpendingRing />);
    expect(ringHtml).not.toContain("$1,250.00");
    expect(ringHtml).not.toContain("Claude 3.7 Sonnet");
    expect(ringHtml).toContain("No spending data");
  });

  it("OverviewView Spending card renders 1d/7d/30d pills, compact API value, ROI badge, and cache hit rate", () => {
    const now = new Date("2026-11-27T15:00:00.000Z");
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: now.toISOString(),
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 40,
            remainingPercent: 60,
            resetAt: "2026-11-30T12:00:00.000Z",
          },
        ],
        errorCode: null,
      },
    ];
    const records: AgentUsageRecord[] = [
      {
        id: "1".repeat(64),
        provider: "claude",
        occurredAt: "2026-11-27T14:00:00.000Z",
        sessionKey: "1".repeat(64),
        model: "claude-opus-4",
        project: "kuota",
        tokens: { input: 200_000, cacheRead: 800_000, cacheWrite: 0, output: 200_000, reasoning: 0 },
        costUsd: 347,
        costBasis: "api_estimate",
      },
      {
        id: "2".repeat(64),
        provider: "codex",
        occurredAt: "2026-11-10T14:00:00.000Z",
        sessionKey: "2".repeat(64),
        model: "gpt-6.1-sol",
        project: "kuota",
        tokens: { input: 1_000_000, cacheRead: 9_000_000, cacheWrite: 0, output: 0, reasoning: 0 },
        costUsd: 10_053,
        costBasis: "api_estimate",
      },
    ];
    const summary = summarizeAgentUsage(records, now);
    const agentUsage: AgentUsageSnapshotV1 = {
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      trackingEnabled: true,
      sources: AGENT_PROVIDER_IDS.map((provider) => ({
        provider,
        state: "ok",
        checkedAt: now.toISOString(),
        errorCode: null,
        invalidRecords: 0,
      })),
      live: [],
      periods: summary.periods,
      days: summary.days,
      hours: summary.hours,
      historyFrom: records[1]!.occurredAt,
    };

    const htmlToday = renderToStaticMarkup(
      <OverviewView snapshots={snapshots} agentUsage={agentUsage} now={now} defaultSpendingPeriod="today" />,
    );
    expect(htmlToday).toContain('aria-label="Spending period"');
    expect(htmlToday).toContain("1d");
    expect(htmlToday).toContain("7d");
    expect(htmlToday).toContain("30d");
    expect(htmlToday).toContain("≥ $347.00");
    expect(htmlToday).toContain("API value");
    expect(htmlToday).toContain("52×");
    expect(htmlToday).toContain("1.2M tokens · 80% from cache");

    const htmlMonth = renderToStaticMarkup(
      <OverviewView snapshots={snapshots} agentUsage={agentUsage} now={now} defaultSpendingPeriod="month" />,
    );
    expect(htmlMonth).toContain("≥ $10.4K");
    expect(htmlMonth).toContain("52×");
    expect(htmlMonth).toContain("11.2M tokens · 89% from cache");
  });
});
