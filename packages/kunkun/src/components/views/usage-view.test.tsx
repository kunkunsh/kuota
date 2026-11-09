import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_PROVIDER_IDS,
  summarizeAgentUsage,
  type AgentLiveSession,
  type AgentUsageRecord,
  type AgentUsageSnapshotV1,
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
});
