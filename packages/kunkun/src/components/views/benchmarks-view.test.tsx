import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AGENT_PROVIDER_IDS,
  CAPABILITY_CATALOG,
  summarizeAgentUsage,
  type AgentUsageRecord,
  type AgentUsageSnapshotV1,
  type QuotaSnapshot,
} from "@kuota/core";
import { BenchmarksView } from "./benchmarks-view.js";

const NOW = new Date("2026-12-01T12:00:00.000Z");

describe("BenchmarksView", () => {
  it("renders CAPABILITY_CATALOG and honest empty state without fake k=142 cohort data", () => {
    const html = renderToStaticMarkup(<BenchmarksView snapshots={[]} agentUsage={null} />);

    expect(html).toContain("k ≥ 50 Anonymity");
    expect(html).toContain("at least 50 independent subscribers");
    expect(html).not.toContain("k=142");
    expect(html).not.toContain("12.5M");
    expect(html).not.toContain("18.2M");
    expect(html).not.toContain("26.0M");

    expect(html).toContain(`Model Capability Catalog (v${CAPABILITY_CATALOG.version})`);
    expect(html).toContain("claude-sonnet-5-5");
    expect(html).toContain("gpt-6.2-sol");
    expect(html).toContain("No local agent usage records observed yet");
  });

  it("renders live local agent usage and active snapshot counts when provided", () => {
    const records: AgentUsageRecord[] = [
      {
        id: "a".repeat(64),
        provider: "claude",
        occurredAt: NOW.toISOString(),
        sessionKey: "b".repeat(64),
        model: "claude-opus-5-5",
        project: "kuota",
        tokens: { input: 1000, cacheWrite: 500, cacheRead: 2000, output: 1500, reasoning: 0 },
        costUsd: 0.5,
        costBasis: "api_estimate",
      },
    ];
    const summary = summarizeAgentUsage(records, NOW);
    const agentUsage: AgentUsageSnapshotV1 = {
      schemaVersion: 1,
      generatedAt: NOW.toISOString(),
      trackingEnabled: true,
      sources: AGENT_PROVIDER_IDS.map((provider) => ({
        provider,
        state: provider === "claude" ? "ok" : "empty",
        checkedAt: NOW.toISOString(),
        errorCode: null,
        invalidRecords: 0,
      })),
      live: [],
      periods: summary.periods,
      days: summary.days,
      hours: summary.hours,
      historyFrom: NOW.toISOString(),
    };
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: NOW.toISOString(),
        source: "claude-oauth-usage",
        windows: [],
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(
      <BenchmarksView snapshots={snapshots} agentUsage={agentUsage} />,
    );
    expect(html).toContain("1 turn");
    expect(html).toContain("1 active provider snapshot");
    expect(html).toContain("5.0k"); // 1000 + 500 + 2000 + 1500 raw tokens
    expect(html).toContain("3.0k"); // 1500 * 2x weight Sol-eq output
    expect(html).toContain("claude-opus-5-5");
  });
});
