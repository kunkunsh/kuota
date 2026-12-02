import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_PROVIDER_IDS,
  summarizeAgentUsage,
  type AgentLiveSession,
  type AgentUsageRecord,
  type AgentUsageSnapshotV1,
  type QuotaSnapshot,
} from "@kuota/core";
import { UsageView, shouldRefreshAgentUsage } from "./usage-view.js";
import { selectAgentUsageBuckets } from "../charts/agent-usage-trend.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

function record(
  id: string,
  provider: AgentUsageRecord["provider"],
  model: string,
  project: string,
  input: number,
  output: number,
  costUsd: number | null,
  costBasis: AgentUsageRecord["costBasis"],
): AgentUsageRecord {
  return {
    id: id.repeat(64),
    provider,
    occurredAt: NOW.toISOString(),
    sessionKey: id.repeat(64),
    model,
    project,
    tokens: { input, cacheWrite: 0, cacheRead: 0, output, reasoning: 0 },
    costUsd,
    costBasis,
  };
}

function recordAt(
  id: string,
  provider: AgentUsageRecord["provider"],
  model: string,
  project: string,
  occurredAt: Date,
  tokens: Partial<AgentUsageRecord["tokens"]>,
  costUsd: number | null,
  costBasis: AgentUsageRecord["costBasis"],
): AgentUsageRecord {
  return {
    id: id.repeat(64),
    provider,
    occurredAt: occurredAt.toISOString(),
    sessionKey: id.repeat(64),
    model,
    project,
    tokens: {
      input: tokens.input ?? 0,
      cacheWrite: tokens.cacheWrite ?? 0,
      cacheRead: tokens.cacheRead ?? 0,
      output: tokens.output ?? 0,
      reasoning: tokens.reasoning ?? 0,
    },
    costUsd,
    costBasis,
  };
}

function subSnapshot(
  provider: string,
  planType: string,
): QuotaSnapshot {
  return {
    provider,
    status: "ok",
    fetchedAt: NOW.toISOString(),
    source: `${provider}-test`,
    billingModel: "subscription",
    planType,
    windows: [
      {
        windowId: "weekly.all",
        usedPercent: 30,
        remainingPercent: 70,
        resetAt: "2026-11-15T00:00:00.000Z",
      },
    ],
    errorCode: null,
  };
}

function liveSession(
  id: string,
  provider: AgentLiveSession["provider"],
  model: string,
  project: string,
  secondsAgo: number,
  estimatedUsd: number | null,
  reportedUsd: number | null,
): AgentLiveSession {
  const lastActivityAt = new Date(NOW.getTime() - 1000).toISOString();
  return {
    id: id.repeat(64),
    provider,
    startedAt: new Date(NOW.getTime() - secondsAgo * 1000).toISOString(),
    lastActivityAt,
    model,
    project,
    tokens: { input: 100, cacheWrite: 10, cacheRead: 20, output: 40, reasoning: 5 },
    estimatedUsd,
    reportedUsd,
    unpricedRecords: estimatedUsd === null && reportedUsd === null ? 1 : 0,
  };
}

function snapshot(
  records: readonly AgentUsageRecord[] = [],
  live: readonly AgentLiveSession[] = [],
  trackingEnabled = true,
): AgentUsageSnapshotV1 {
  const summary = summarizeAgentUsage(records, NOW);
  return {
    schemaVersion: 1,
    generatedAt: NOW.toISOString(),
    trackingEnabled,
    sources: AGENT_PROVIDER_IDS.map((provider) => ({
      provider,
      state: trackingEnabled ? "empty" : "disabled",
      checkedAt: trackingEnabled ? NOW.toISOString() : null,
      errorCode: null,
      invalidRecords: 0,
    })),
    live,
    periods: summary.periods,
    days: summary.days,
    hours: summary.hours,
    historyFrom: records[0]?.occurredAt ?? null,
  };
}

describe("UsageView agent usage", () => {
  it("shows an opt-in state and never refreshes while tracking is disabled", () => {
    const refresh = vi.fn();
    const html = renderToStaticMarkup(
      <UsageView
        agentUsage={null}
        agentUsageEnabled={false}
        onAgentUsageRefresh={refresh}
        onAgentUsageEnable={vi.fn()}
      />,
    );

    expect(html).toContain("Enable local agent tracking");
    expect(shouldRefreshAgentUsage(false, refresh)).toBe(false);
    expect(shouldRefreshAgentUsage(true, refresh)).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("provides accessible enable and clear actions", () => {
    const enable = vi.fn();
    const clear = vi.fn();
    const disabledHtml = renderToStaticMarkup(
      <UsageView agentUsageEnabled={false} onAgentUsageEnable={enable} />,
    );
    const enabledHtml = renderToStaticMarkup(
      <UsageView agentUsageEnabled onAgentUsageClear={clear} agentUsage={snapshot()} />,
    );

    expect(disabledHtml).toContain('aria-label="Enable local agent tracking"');
    expect(enabledHtml).toContain('aria-label="Clear saved agent usage and pause tracking"');
  });

  it("renders multiple live agent rows with elapsed time, project, model, and token facts", () => {
    const usage = snapshot([], [
      liveSession("1", "codex", "gpt-6.1-sol", "kuota", 125, 0.12, null),
      liveSession("2", "claude", "claude-sonnet-5-5", "kunkun", 244, null, 0.07),
    ]);
    const html = renderToStaticMarkup(
      <UsageView agentUsage={usage} agentUsageEnabled now={NOW} onAgentUsageRefresh={() => {}} />,
    );

    expect(html).toContain("2 active");
    expect(html).toContain('aria-label="2 active agent sessions"');
    expect(html).toContain("Codex");
    expect(html).toContain("Claude");
    expect(html).toContain("Working");
    expect(html).toContain("gpt-6.1-sol");
    expect(html).toContain("claude-sonnet-5-5");
    expect(html).toContain("kuota");
    expect(html).toContain("kunkun");
    expect(html).toContain("2m 5s");
    expect(html).toContain("4m 4s");
    expect(html).toContain("100 input");
    expect(html).toContain('aria-label="Refresh local agent usage"');
  });

  it("labels API estimates, provider-reported cost, and unknown price separately", () => {
    const usage = snapshot([
      record("a", "codex", "gpt-6.1-sol", "kuota", 100, 50, 0.25, "api_estimate"),
      record("b", "opencode", "openai/gpt-6.1-sol", "kuota", 80, 20, 0.12, "reported"),
      record("c", "claude", "claude-future-model", "other", 20, 10, null, "unavailable"),
    ]);
    const html = renderToStaticMarkup(
      <UsageView agentUsage={usage} agentUsageEnabled now={NOW} />,
    );

    expect(html).toContain("API estimate");
    expect(html).toContain("Provider reported");
    expect(html).toContain("Cost unavailable");
    expect(html).toContain("not a subscription bill");
  });

  it("keeps reported cost visible when the same model also has an API estimate", () => {
    const usage = snapshot([
      record("a", "codex", "gpt-6.1-sol", "kuota", 100, 50, 0.25, "api_estimate"),
      record("b", "codex", "gpt-6.1-sol", "kuota", 80, 20, 0.12, "reported"),
    ], [
      liveSession("c", "codex", "gpt-6.1-sol", "kuota", 30, 0.12, 0.07),
    ]);
    const html = renderToStaticMarkup(
      <UsageView agentUsage={usage} agentUsageEnabled now={NOW} />,
    );

    expect(html).toContain("API estimate $0.25");
    expect(html).toContain("Provider reported $0.12");
    expect(html).toContain("API estimate $0.1200");
    expect(html).toContain("Provider reported $0.0700");
  });

  it("keeps prior totals visible and surfaces a local store-capacity warning", () => {
    const data = snapshot([record("a", "codex", "gpt-6.1-sol", "kuota", 100, 50, null, "unavailable")]);
    const usage = {
      ...data,
      sources: data.sources.map((source) => source.provider === "codex"
        ? { ...source, state: "partial" as const, errorCode: "STORE_ERROR" as const }
        : source),
    };
    const html = renderToStaticMarkup(<UsageView agentUsage={usage} agentUsageEnabled />);

    expect(html).toContain("150");
    expect(html).toContain("partial · STORE_ERROR");
  });

  it("selects hourly and daily trend buckets from the chosen local period", () => {
    const usage = snapshot([record("d", "codex", "gpt-6.1-sol", "kuota", 4, 2, 0.01, "api_estimate")]);

    expect(selectAgentUsageBuckets(usage, "today")).toHaveLength(24);
    expect(selectAgentUsageBuckets(usage, "week")).toHaveLength(7);
    expect(selectAgentUsageBuckets(usage, "month")).toHaveLength(30);
  });

  it("renders 1d / 7d / 30d period pills, hero API value, ROI badge, cache hit rate, and top 5 models/projects", () => {
    const todayRec = recordAt(
      "1",
      "claude",
      "claude-opus-4",
      "kuota",
      new Date("2026-11-08T16:00:00.000Z"),
      { input: 100_000, cacheRead: 800_000, cacheWrite: 100_000, output: 50_000 },
      347,
      "api_estimate",
    );
    const weekRec = recordAt(
      "2",
      "codex",
      "gpt-6.1-sol",
      "kunkun",
      new Date("2026-11-05T16:00:00.000Z"),
      { input: 2_000_000, cacheRead: 2_000_000, cacheWrite: 0, output: 100_000 },
      600,
      "api_estimate",
    );
    const monthOnlyModels = ["m1", "m2", "m3", "m4", "m5", "m6"].map((m, idx) =>
      recordAt(
        String.fromCharCode(97 + idx),
        "codex",
        `model-${m}`,
        `proj-${m}`,
        new Date("2026-10-20T16:00:00.000Z"),
        { input: (idx + 1) * 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 },
        (idx + 1) * 1000,
        "api_estimate",
      ),
    );

    const usage = snapshot([todayRec, weekRec, ...monthOnlyModels]);
    const subs = [subSnapshot("claude", "Max 20x")]; // $200/mo -> $6.67/day

    const todayHtml = renderToStaticMarkup(
      <UsageView
        snapshots={subs}
        agentUsage={usage}
        agentUsageEnabled
        now={NOW}
        defaultPeriod="today"
      />,
    );
    expect(todayHtml).toContain('aria-label="Agent usage period"');
    expect(todayHtml).toContain("Today (1d)");
    expect(todayHtml).toContain("7 days");
    expect(todayHtml).toContain("30 days");
    expect(todayHtml).toContain("≥ $347.00");
    expect(todayHtml).toContain("52× ROI");
    expect(todayHtml).toContain("1.1M tokens · 80% from cache");
    expect(todayHtml).toContain("claude-opus-4");
    expect(todayHtml).toContain("kuota");
    expect(todayHtml).not.toContain("gpt-6.1-sol");

    const weekHtml = renderToStaticMarkup(
      <UsageView
        snapshots={subs}
        agentUsage={usage}
        agentUsageEnabled
        now={NOW}
        defaultPeriod="week"
      />,
    );
    expect(weekHtml).toContain("≥ $947.00");
    expect(weekHtml).toContain("20× ROI");
    expect(weekHtml).toContain("gpt-6.1-sol");
    expect(weekHtml).toContain("kunkun");

    const monthHtml = renderToStaticMarkup(
      <UsageView
        snapshots={subs}
        agentUsage={usage}
        agentUsageEnabled
        now={NOW}
        defaultPeriod="month"
      />,
    );
    expect(monthHtml).toContain("≥ $21.9K");
    expect(monthHtml).toContain("110× ROI");
    // Top 5 models & projects cap excludes the smallest (m1/proj-m1) from Models/Projects cards
    expect(monthHtml).toContain("model-m6");
    expect(monthHtml).toContain("proj-m6");
    expect(monthHtml).not.toContain("proj-m1");
  });

  it("renders activity streak, active days, and busiest day summary alongside ActivityTerrain", () => {
    const localNow = new Date(2026, 10, 28, 15, 0, 0); // Nov 28, 2026 15:00 local
    const day1 = new Date(2026, 10, 27, 12, 0, 0);
    const day2 = new Date(2026, 10, 28, 12, 0, 0);
    const records = [
      recordAt("e", "codex", "gpt-6.1-sol", "kuota", day1, { input: 8_400_000_000 }, 1200, "api_estimate"),
      recordAt("f", "codex", "gpt-6.1-sol", "kuota", day2, { input: 1_000 }, 1, "api_estimate"),
    ];
    const summary = summarizeAgentUsage(records, localNow);
    const usage: AgentUsageSnapshotV1 = {
      schemaVersion: 1,
      generatedAt: localNow.toISOString(),
      trackingEnabled: true,
      sources: AGENT_PROVIDER_IDS.map((provider) => ({
        provider,
        state: "ok",
        checkedAt: localNow.toISOString(),
        errorCode: null,
        invalidRecords: 0,
      })),
      live: [],
      periods: summary.periods,
      days: summary.days,
      hours: summary.hours,
      historyFrom: records[0]!.occurredAt,
    };

    const html = renderToStaticMarkup(
      <UsageView agentUsage={usage} agentUsageEnabled now={localNow} />,
    );

    expect(html).toContain("🔥 2d");
    expect(html).toContain("Active days:");
    expect(html).toContain("Busiest day:");
    expect(html).toContain("Nov 27 · 8.4B");
    expect(html).not.toContain("× ROI");
  });
});
