import { Either, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  AGENT_PROVIDER_IDS,
  AgentUsageSummarySchema,
  AgentUsageRecordSchema,
  decodeAgentUsageSnapshotV1,
  summarizeAgentUsage,
  type AgentUsageRecord,
} from "./agent-usage.js";

const decodeRecord = Schema.decodeUnknownEither(AgentUsageRecordSchema, {
  onExcessProperty: "error",
});

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "a".repeat(64),
    provider: "codex",
    occurredAt: "2026-11-08T12:00:00.000Z",
    sessionKey: "b".repeat(64),
    model: "gpt-6-luna",
    project: "kuota",
    tokens: { input: 120, cacheWrite: 20, cacheRead: 30, output: 15, reasoning: 5 },
    costUsd: null,
    costBasis: "unavailable",
    ...overrides,
  };
}

describe("AgentUsageRecordSchema", () => {
  it("rejects unknown agent providers", () => {
    expect(Either.isLeft(decodeRecord(record({ provider: "other" })))).toBe(true);
  });

  it("rejects unknown fields so source payloads cannot be persisted", () => {
    expect(Either.isLeft(decodeRecord(record({ prompt: "private text" })))).toBe(true);
  });

  it("rejects negative, fractional, and unbounded token counts", () => {
    for (const input of [-1, 1.5, 1_000_000_000_001]) {
      const result = decodeRecord(record({ tokens: { input, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 } }));
      expect(Either.isLeft(result)).toBe(true);
    }
  });

  it("rejects invalid dates and path-like project labels", () => {
    expect(Either.isLeft(decodeRecord(record({ occurredAt: "yesterday" })))).toBe(true);
    expect(Either.isLeft(decodeRecord(record({ project: "../private" })))).toBe(true);
  });

  it("rejects negative and non-finite costs", () => {
    expect(Either.isLeft(decodeRecord(record({ costUsd: -0.01, costBasis: "reported" })))).toBe(true);
    expect(Either.isLeft(decodeRecord(record({ costUsd: Number.POSITIVE_INFINITY, costBasis: "reported" })))).toBe(true);
  });
});

describe("summarizeAgentUsage", () => {
  const now = new Date(2026, 10, 8, 12, 30, 0, 0);

  it("counts one known-price record in each period, its local hour, and its provider/model/project", () => {
    const summary = summarizeAgentUsage(
      [
        record({
          occurredAt: now.toISOString(),
          costUsd: 0.25,
          costBasis: "api_estimate",
        }),
      ],
      now,
    );

    expect(summary.periods.today.totals.recordCount).toBe(1);
    expect(summary.periods.week.totals.recordCount).toBe(1);
    expect(summary.periods.month.totals.recordCount).toBe(1);
    expect(summary.periods.today.totals.estimatedUsd).toBe(0.25);
    expect(summary.periods.today.providers[0]?.provider).toBe("codex");
    expect(summary.periods.today.models[0]?.name).toBe("gpt-6-luna");
    expect(summary.periods.today.models[0]?.sharePercent).toBe(100);
    expect(summary.periods.today.projects[0]?.name).toBe("kuota");
    expect(summary.hours[now.getHours()]?.totals.recordCount).toBe(1);
    expect(summary.days[summary.days.length - 1]?.totals.recordCount).toBe(1);
  });

  it("keeps unpriced usage distinct from zero-dollar spend", () => {
    const summary = summarizeAgentUsage([record({ occurredAt: now.toISOString() })], now);
    const totals = summary.periods.today.totals;

    expect(totals.unpricedRecords).toBe(1);
    expect(totals.estimatedUsd).toBeNull();
    expect(totals.reportedUsd).toBeNull();
    expect(totals.recordCount).toBe(1);
  });

  it("keeps valid 128-character model IDs inside the summary contract", () => {
    const longModel = `m${"a".repeat(127)}`;
    const longRecord: AgentUsageRecord = {
      id: "a".repeat(64),
      provider: "codex",
      occurredAt: now.toISOString(),
      sessionKey: "b".repeat(64),
      model: longModel,
      project: "kuota",
      tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 },
      costUsd: null,
      costBasis: "unavailable",
    };
    const summary = summarizeAgentUsage(
      [longRecord],
      now,
    );
    const decoded = Schema.decodeUnknownEither(AgentUsageSummarySchema, { onExcessProperty: "error" })(summary);

    expect(Either.isRight(decoded)).toBe(true);
  });
});

describe("decodeAgentUsageSnapshotV1", () => {
  const now = new Date("2026-11-08T12:00:00.000Z");

  function snapshot() {
    const summary = summarizeAgentUsage([], now);
    return {
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      trackingEnabled: true,
      sources: AGENT_PROVIDER_IDS.map((provider) => ({
        provider,
        state: "empty",
        checkedAt: now.toISOString(),
        errorCode: null,
        invalidRecords: 0,
      })),
      live: [],
      periods: summary.periods,
      days: summary.days,
      hours: summary.hours,
      historyFrom: null,
    };
  }

  it("accepts the versioned normalized snapshot contract", () => {
    expect(decodeAgentUsageSnapshotV1(snapshot())._tag).toBe("Right");
  });

  it("rejects unknown fields at the IPC boundary", () => {
    expect(decodeAgentUsageSnapshotV1({ ...snapshot(), prompt: "private text" })._tag).toBe("Left");
  });
});
