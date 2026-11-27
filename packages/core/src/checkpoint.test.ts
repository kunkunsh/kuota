import { expect, test } from "vitest";
import { capacityCheckpointId, evaluateCapacityDrift, type CapacityCheckpoint } from "./checkpoint.js";

function capacityFixture(epoch: number, sample: number, options: {
  close?: boolean; sol?: number; sa?: number; raw?: number; foreignShare?: number;
  confidence?: number; weightVersion?: number; observation?: string; basisPoints?: number;
} = {}): CapacityCheckpoint {
  const slot = new Date(Date.UTC(2026, 9, epoch * 7 + 1, 8 + sample * 12)).toISOString();
  const solEq = options.sol ?? 100;
  const row = {
    schemaVersion: 1,
    checkpointAt: slot, slot, trigger: options.close ? "epoch_close" : "12h_scheduled",
    deviceId: "device-a", devicesMerged: ["device-a"], provider: "codex", pool: "weekly", accountScope: null,
    epochId: String(epoch), lastResetAt: null, resetKind: "official_weekly", resetEvidence: "provider_reset_at",
    elapsedSinceResetHours: 72, nextResetAt: null, nextResetBasis: null,
    usedPercent: 70, remainingPercent: 30, quotaObservedAt: options.observation ?? slot,
    idealUsedPercent: 40,
    observedTokensSinceReset: { uncachedInput: 70, cacheWrite: 10, freshInput: 80, cacheRead: 1000,
      output: 50, reasoning: 10, tierSAOutput: 50, solEqOutput: 50, apiEqUsd: null },
    estimatedWeekly100Pct: { method: "ratio", basisPoints: options.basisPoints ?? 70,
      raw: { output: options.raw ?? 100, freshInput: 160 },
      tierSA: { output: options.sa ?? 100, freshInput: 160 },
      solEq: { output: solEq, freshInput: 160 }, apiEqUsd: null, ci80: { solEqOutput: [solEq - 2, solEq + 2] } },
    confidence: { score: options.confidence ?? 0.8, level: "high", reasons: [] },
    confounders: { foreignBurnPoints: 0, foreignShare: options.foreignShare ?? 0, devicesKnown: 1,
      devicesReporting: 1, mixTop: [{ model: "gpt-6.2-sol", solShare: 1 }], saturated: false, discontinuities: [] },
    catalogVersion: options.weightVersion ?? 1, kuotaVersion: "test",
  } satisfies Omit<CapacityCheckpoint, "checkpointId">;
  return { ...row, checkpointId: capacityCheckpointId(row) };
}

const baseline = [0, 1, 2, 3].map((week) => capacityFixture(week, 0, { close: true }));
const down = (value: number) => ({ sol: value, sa: value, raw: value });
const level = (...rows: CapacityCheckpoint[]) => evaluateCapacityDrift([...baseline, ...rows]).pools[0]?.level;

test("requires two distinct eligible checkpoint observations before warning or alerting", () => {
  const first = capacityFixture(4, 0, down(68));
  expect(level(first)).toBe("stable");
  expect(level(first, capacityFixture(4, 1, down(68)))).toBe("alert");
  expect(level(first, capacityFixture(4, 1, { ...down(68), observation: first.quotaObservedAt }))).toBe("stable");
  expect(level(first, capacityFixture(4, 1, { ...down(68), confidence: 0.48 }))).toBe("insufficient");
  expect(level(first, capacityFixture(4, 1, { ...down(68), basisPoints: 19 }))).toBe("insufficient");
  expect(level(capacityFixture(4, 0, down(82)), capacityFixture(4, 1, down(82)))).toBe("warning");
  expect(level(first, capacityFixture(4, 1, { ...down(68), sa: 98 }))).toBe("stable");
});

test("distinguishes raw model-mix shifts, foreign burn and catalogue changes", () => {
  const raw = capacityFixture(4, 0, { raw: 69 });
  const mix = evaluateCapacityDrift([...baseline, raw]).pools[0]!;
  expect(mix.verdict).toBe("Model-mix shift");
  expect(mix.mix.solLogChange).toBe(0);
  expect(mix.mix.mixLogChange).toBeCloseTo(Math.log(0.69));
  expect(level(capacityFixture(4, 0, { ...down(68), foreignShare: 0.4 }))).toBe("confounded");
  expect(level(capacityFixture(4, 0, { ...down(68), weightVersion: 2 }))).toBe("insufficient");
});

test("uses a MAD baseline and holds a confirmed alert through a single recovered sample", () => {
  const first = capacityFixture(4, 0, down(68));
  const second = capacityFixture(4, 1, down(68));
  const recovered = capacityFixture(4, 2, { raw: 70 });
  const report = evaluateCapacityDrift([...baseline, first, second, recovered]);
  expect(report.pools[0]).toMatchObject({
    level: "alert", baseline: { solEqOutput: 100, bandPct: 10, epochCount: 4 },
  });
  expect(level(first, second, recovered, capacityFixture(4, 3))).toBe("stable");
});

test("manual and catch-up readings remain visible without confirming or clearing scheduled drift", () => {
  const first = capacityFixture(4, 0, down(68));
  const manual: CapacityCheckpoint = { ...capacityFixture(4, 1, down(68)), trigger: "manual" };
  const catchUp: CapacityCheckpoint = { ...capacityFixture(4, 2, down(68)), trigger: "catch_up" };
  const checked = evaluateCapacityDrift([...baseline, first, manual, catchUp]).pools[0]!;
  expect(checked.level).toBe("stable");
  expect(checked.points.slice(-3).map((point) => point.index)).toEqual([68, 68, 68]);
  const second = capacityFixture(4, 3, down(68));
  const laterManual: CapacityCheckpoint = { ...capacityFixture(4, 4), trigger: "manual" };
  const laterCatchUp: CapacityCheckpoint = { ...capacityFixture(4, 5), trigger: "catch_up" };
  expect(level(first, manual, catchUp, second, laterManual, laterCatchUp)).toBe("alert");
  const recovered = evaluateCapacityDrift([...baseline, first, second, laterManual, laterCatchUp]).pools[0]!;
  expect(recovered.baselineDelta?.solEqPct).toBe(0);
  expect(recovered.points.at(-1)?.index).toBe(100);
});
