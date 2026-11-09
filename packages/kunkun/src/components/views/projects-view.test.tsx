import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AGENT_PROVIDER_IDS, summarizeAgentUsage, type AgentUsageRecord, type AgentUsageSnapshotV1 } from "@kuota/core";
import { ProjectsView } from "./projects-view.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

function record(
  id: string,
  project: string,
  input: number,
  provider: AgentUsageRecord["provider"] = "codex",
  costUsd: number | null = null,
  costBasis: AgentUsageRecord["costBasis"] = "unavailable",
): AgentUsageRecord {
  return {
    id: id.repeat(64),
    provider,
    occurredAt: NOW.toISOString(),
    sessionKey: id.repeat(64),
    model: "gpt-6.1-sol",
    project,
    tokens: { input, cacheWrite: 0, cacheRead: 0, output: 10, reasoning: 0 },
    costUsd,
    costBasis,
  };
}

function snapshot(records: readonly AgentUsageRecord[], enabled = true): AgentUsageSnapshotV1 {
  const summary = summarizeAgentUsage(records, NOW);
  return {
    schemaVersion: 1,
    generatedAt: NOW.toISOString(),
    trackingEnabled: enabled,
    sources: AGENT_PROVIDER_IDS.map((provider) => ({
      provider,
      state: enabled ? "empty" : "disabled",
      checkedAt: enabled ? NOW.toISOString() : null,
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

describe("ProjectsView agent usage", () => {
  it("shows an explicit first-use opt-in without fabricated project rows", () => {
    const html = renderToStaticMarkup(
      <ProjectsView agentUsage={null} agentUsageEnabled={false} onAgentUsageEnable={() => {}} />,
    );

    expect(html).toContain("Enable local agent tracking");
    expect(html).not.toContain("other projects");
    expect(html).not.toContain("kuota");
    expect(html).not.toContain("kunkun");
  });

  it("sorts actual local project shares by tokens and shows no invented allocation", () => {
    const usage = snapshot([
      record("a", "alpha-project", 100),
      record("b", "beta-project", 900),
    ]);
    const html = renderToStaticMarkup(<ProjectsView agentUsage={usage} agentUsageEnabled now={NOW} />);

    expect(html.indexOf("beta-project")).toBeLessThan(html.indexOf("alpha-project"));
    expect(html).toContain("91-day local history");
    expect(html).not.toContain("other projects");
    expect(html).not.toContain("kuota</span>");
    expect(html).not.toContain("kunkun</span>");
  });

  it("shows reported costs beside estimates when projects contain both", () => {
    const usage = snapshot([
      record("a", "shared-project", 100, "codex", 0.25, "api_estimate"),
      record("b", "shared-project", 50, "opencode", 0.12, "reported"),
    ]);
    const html = renderToStaticMarkup(<ProjectsView agentUsage={usage} agentUsageEnabled />);

    expect(html).toContain("API estimate $0.25");
    expect(html).toContain("Provider reported $0.12");
  });

  it("shows partial local source status beside preserved project totals", () => {
    const data = snapshot([record("a", "shared-project", 100)]);
    const usage = {
      ...data,
      sources: data.sources.map((source) => source.provider === "codex"
        ? { ...source, state: "partial" as const, errorCode: "STORE_ERROR" as const }
        : source),
    };
    const html = renderToStaticMarkup(<ProjectsView agentUsage={usage} agentUsageEnabled />);

    expect(html).toContain("Some local source data is incomplete");
    expect(html).toContain("Codex · partial · STORE_ERROR");
    expect(html).toContain("110 tokens");
  });
});
