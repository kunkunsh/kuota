// Provides a deterministic, explicitly synthetic chart fixture.
import {
  buildDurabilityReport,
  CAPACITY_DRIFT_THRESHOLDS,
  type CapacityDriftReport,
  type DurabilityQuotaSample,
  type DurabilityTurn,
  type SessionStorageReport,
} from "@kuota/core";
import type { ChartInputs } from "../src/view-model.js";

const DAY = 86_400_000;
const now = new Date("2026-11-28T04:00:00.000Z");
const time = (day: number, hour = 0) => new Date(Date.UTC(2026, 10, day, hour)).toISOString();
const providers = [
  {
    provider: "codex",
    windowId: "weekly",
    model: "gpt-6.2-sol",
    source: "codex-session",
    size: 1.3,
  },
  {
    provider: "claude",
    windowId: "weekly.all",
    model: "claude-opus-5-5",
    source: "journal",
    size: 0.8,
  },
  {
    provider: "antigravity",
    windowId: "gemini.weekly",
    model: "gemini-4-neon",
    source: "journal",
    size: 1.7,
  },
  {
    provider: "antigravity",
    windowId: "claude-gpt.weekly",
    model: "claude-sonnet-5-5",
    source: "journal",
    size: 1.1,
  },
] as const;

export function fixture() {
  const quota: DurabilityQuotaSample[] = [];
  const turns: DurabilityTurn[] = [];
  for (const { provider, windowId, model, source, size } of providers) {
    const observations = [
      { day: 21, hour: 10, startAt: time(17), resetAt: time(24), usedPercent: 37 },
      { day: 22, hour: 10, startAt: time(17), resetAt: time(24), usedPercent: 54 },
      { day: 23, hour: 10, startAt: time(17), resetAt: time(24), usedPercent: 75 },
      { day: 24, hour: 8, startAt: time(24), resetAt: time(31), usedPercent: 0 },
      {
        day: 25,
        hour: 10,
        startAt: time(24),
        resetAt: time(31),
        usedPercent: Math.round(11 * size),
      },
      {
        day: 26,
        hour: 10,
        startAt: time(24),
        resetAt: time(31),
        usedPercent: Math.round(20 * size),
      },
      {
        day: 27,
        hour: 10,
        startAt: time(24),
        resetAt: time(31),
        usedPercent: Math.round(30 * size),
      },
    ];
    for (const { day, hour, startAt, resetAt, usedPercent } of observations) {
      quota.push({
        at: time(day, hour),
        provider,
        windowId,
        source,
        scope: null,
        startAt,
        resetAt,
        usedPercent,
        semantics: "fixed",
        epochId: null,
        durationMs: 7 * DAY,
      });
      turns.push({
        at: time(day, hour - 2),
        provider,
        model,
        tokens: {
          input: 52_300 * day * size,
          cacheWrite: provider === "claude" ? 11_000 * day : 0,
          cacheRead: 7_800_000 * day,
          output: 67_000 * day * size,
          reasoning: 1570,
        },
      });
    }
  }
  const report = buildDurabilityReport({
    days: 7,
    now,
    quota,
    turns,
    sources: providers.map((row) => ({
      provider: row.provider,
      kind: "quota",
      path: "~/fixture/usage-history.jsonl",
      method: "Synthetic chart fixture",
      sampleCount: 7,
      latestObservationAt: time(27, 10),
    })),
  });
  const drift: CapacityDriftReport = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    basis: "sol",
    thresholds: CAPACITY_DRIFT_THRESHOLDS,
    pools: providers.map(({ provider, windowId: pool, size }, i) => ({
      provider,
      pool,
      accountScope: null,
      level: "stable",
      verdict: i === 0 ? "Model-mix shift" : "No sustained capacity decline",
      baseline: {
        solEqOutput: 41_000_000,
        tierSAOutput: 24_000_000,
        rawOutput: 50_000_000,
        apiEqUsd: null,
        bandPct: 12,
        epochCount: 3,
      },
      baselineDelta: null,
      mix: { distance: 0.035, rawLogChange: -0.35, solLogChange: 0.02, mixLogChange: -0.37 },
      weekOverWeek: { rawPct: -30.2, tierSAPct: -2.3, solEqPct: 1.9, apiEqPct: null },
      points: [3, 10, 17, 24, 27].map((date, index) => ({
        checkpointAt: time(date),
        epochId: `fixture-${index}`,
        currentEpoch: index === 4,
        confidence: index === 3 ? 0.39 : 0.72,
        index: [109, 88, 97, 101, 98][index]! + 1.3 * i,
        tierSAIndex: [108, 90, 97, 98, 101][index]! + i,
        rawIndex: [108, 93, 96, 84, 73][index]! + i,
        usdIndex: null,
        solEqOutput: 42_000_000 * size,
        tierSAOutput: 30_000_000 * size,
        rawOutput: 47_000_000 * size,
      })),
    })),
  };
  const storage: SessionStorageReport = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    providers: providers.slice(0, 3).map(({ provider, size }) => {
      const allocatedBytes = Math.round(500_000_000 * size);
      const logicalBytes = allocatedBytes - 48_000;
      const main = { allocatedBytes, logicalBytes, files: 432 };
      return {
        provider,
        ...main,
        groups: [
          {
            id: `${provider}-sessions`,
            pathHint: `~/fixture/${provider}/sessions`,
            category: "session",
            status: "ok",
            mountsSkipped: 0,
            symlinksSkipped: 0,
            readErrors: 0,
            months: [],
            ...main,
          },
        ],
      };
    }),
  };
  const fullReport = { ...report, insights: null };
  return { report: fullReport, drift, storage } satisfies ChartInputs;
}
