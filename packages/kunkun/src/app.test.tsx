import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aggregateQuota, createDefaultPortfolio, type QuotaSnapshot } from "@kuota/core";
import { KuotaDashboard } from "./app.js";
import { PacedProgress } from "./components/paced-progress.js";
import { AggregateBar } from "./components/aggregate-bar.js";
import { IslandView } from "./components/views/island-view.js";
import { DataSyncView } from "./components/views/data-sync-view.js";
import { BenchmarksView } from "./components/views/benchmarks-view.js";
import { OverviewView } from "./components/views/overview-view.js";
import { HistoryView } from "./components/views/history-view.js";
import { MenuBarPopoverView } from "./components/views/menu-bar-popover-view.js";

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
});
