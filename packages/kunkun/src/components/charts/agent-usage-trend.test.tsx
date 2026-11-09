import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AGENT_PROVIDER_IDS, summarizeAgentUsage, type AgentUsageRecord, type AgentUsageSnapshotV1 } from "@kuota/core";
import { AgentUsageTrend, selectAgentUsageBuckets } from "./agent-usage-trend.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

function snapshot(records: readonly AgentUsageRecord[] = []): AgentUsageSnapshotV1 {
  const summary = summarizeAgentUsage(records, NOW);
  return {
    schemaVersion: 1,
    generatedAt: NOW.toISOString(),
    trackingEnabled: true,
    sources: AGENT_PROVIDER_IDS.map((provider) => ({
      provider,
      state: "empty",
      checkedAt: NOW.toISOString(),
      errorCode: null,
      invalidRecords: 0,
    })),
    live: [],
    periods: summary.periods,
    days: summary.days,
    hours: summary.hours,
    historyFrom: records[0]?.occurredAt ?? null,
  };
}

function record(id: string, provider: AgentUsageRecord["provider"]): AgentUsageRecord {
  return {
    id: id.repeat(64),
    provider,
    occurredAt: NOW.toISOString(),
    sessionKey: id.repeat(64),
    model: "gpt-6.1-sol",
    project: "kuota",
    tokens: { input: 10, cacheWrite: 0, cacheRead: 0, output: 5, reasoning: 0 },
    costUsd: null,
    costBasis: "unavailable",
  };
}

describe("AgentUsageTrend", () => {
  it("renders an accessible empty state without showing zero as a recorded trend", () => {
    const html = renderToStaticMarkup(<AgentUsageTrend snapshot={snapshot()} period="today" />);
    expect(html).toContain('role="img"');
    expect(html).toContain("No usage recorded for this period");
  });

  it("uses the local period bounds for the hourly and daily chart data", () => {
    const usage = snapshot();
    expect(selectAgentUsageBuckets(usage, "today")).toEqual(usage.hours);
    expect(selectAgentUsageBuckets(usage, "week")).toHaveLength(7);
    expect(selectAgentUsageBuckets(usage, "month")).toHaveLength(30);
  });

  it("renders a provider legend that filters the stacked trend and labels its total", () => {
    const usage = snapshot([record("a", "codex"), record("b", "claude")]);
    const html = renderToStaticMarkup(<AgentUsageTrend snapshot={usage} period="today" />);

    expect(html).toContain('aria-label="Filter agent usage providers"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Codex");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Total: 30 tokens");
    expect(html).toContain('aria-label="today local agent usage details"');
    expect(html).toContain("Codex: 15 tokens");
    expect(html).toContain("Claude Code: 15 tokens");
  });
});
