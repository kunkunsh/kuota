import { appendFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { capacityCheckpointId, type CapacityCheckpoint } from "@kuota/core";
import { createCheckpointLedger, localJournalDeviceId } from "./checkpoint-ledger.js";
import { writeUsageRollup } from "./usage-rollup.js";

function checkpoint(deviceId: string): CapacityCheckpoint {
  const row = {
    schemaVersion: 1, checkpointAt: "2026-11-28T12:00:00.000Z", slot: "2026-11-28T12:00:00.000Z/12h",
    trigger: "12h_scheduled", deviceId, devicesMerged: [deviceId], provider: "claude",
    pool: "weekly.all", accountScope: null, epochId: "test-epoch", lastResetAt: null,
    resetKind: "inferred", resetEvidence: "window_minus_duration", elapsedSinceResetHours: null,
    nextResetAt: null, nextResetBasis: null, usedPercent: 0, remainingPercent: 100,
    quotaObservedAt: "2026-11-28T12:00:00.000Z", idealUsedPercent: null,
    observedTokensSinceReset: {
      uncachedInput: 0, cacheWrite: 0, freshInput: 0, cacheRead: 0, output: 0,
      reasoning: 0, tierSAOutput: 0, solEqOutput: 0, apiEqUsd: null,
    },
    estimatedWeekly100Pct: null, confidence: { score: 0, level: "none", reasons: [] },
    confounders: { foreignBurnPoints: 0, foreignShare: 0, devicesKnown: 1, devicesReporting: 1,
      mixTop: [], saturated: false, discontinuities: [] },
    catalogVersion: 1, kuotaVersion: "test",
  } satisfies Omit<CapacityCheckpoint, "checkpointId">;
  return { ...row, checkpointId: capacityCheckpointId(row) };
}

test("concurrent identities, duplicate writes, malformed tail recovery and immutable corrections", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-checkpoints-"));
  try {
    const ids = await Promise.all([localJournalDeviceId(directory), localJournalDeviceId(directory)]);
    expect(ids[0]).toBe(ids[1]);
    const a = createCheckpointLedger(directory);
    const b = createCheckpointLedger(directory);
    const row = checkpoint(ids[0]!);
    const writes = await Promise.all([a.append([row]), b.append([row])]);
    expect(writes.map(({ written }) => written).sort()).toEqual([0, 1]);
    const retry = { ...row, trigger: "catch_up" as const };
    retry.checkpointId = capacityCheckpointId(retry);
    expect(await b.append([retry])).toMatchObject({ written: 0, duplicates: 1 });
    await appendFile(a.path, '{"truncated"');
    expect(await a.read()).toMatchObject({ checkpoints: [row], invalidLines: 1 });
    const correction = { ...row, slot: "correction-1", supersedes: row.checkpointId };
    correction.checkpointId = capacityCheckpointId(correction);
    await a.append([correction]);
    expect(await a.read()).toMatchObject({ checkpoints: [correction], invalidLines: 1 });
    expect((await readFile(a.path, "utf8")).split("\n")).toHaveLength(4);
    expect((await stat(a.path)).mode & 0o777).toBe(0o600);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("configured device directories receive stable, session-free aggregate rows", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-rollups-"));
  const deviceId = "9e5bd697-e154-4dce-9a86-9342bad4057a";
  try {
    const at = "2026-11-28T12:17:00.000Z";
    const turn = { at, provider: "antigravity" as const, model: "gpt-6.2-sol",
      tokens: { input: 2, output: 3, cacheRead: 6, cacheWrite: 0, reasoning: 1 }, sessionKey: "sensitive-session" };
    const range = { from: "2026-11-27T12:00:00.000Z", to: "2026-11-28T13:00:00.000Z" };
    expect(await writeUsageRollup(directory, deviceId, [turn, turn], range)).toBe(1);
    expect(await writeUsageRollup(directory, deviceId, [turn, turn], range)).toBe(0);
    const data = await readFile(join(directory, deviceId, "usage-rollup-2026-11.jsonl"), "utf8");
    expect(JSON.parse(data)).toEqual({
      deviceId, hour: "2026-11-28T12:00:00.000Z", scanThrough: range.to, provider: "antigravity",
      pool: "claude-gpt.weekly", model: turn.model, input: 4, output: 6, cacheRead: 12, cacheWrite: 0, reasoning: 2,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a delayed partial scan preserves later hours and previously published models", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-rollup-delay-"));
  const deviceId = "14fb1e15-0696-42bd-8535-fdece46527d3";
  const tokens = { input: 4, cacheRead: 10, cacheWrite: 2, output: 8, reasoning: 2 };
  try {
    const turn = { provider: "codex" as const, at: "2026-11-28T12:10:00.000Z", model: "gpt-6.2-sol", tokens };
    const future = { ...turn, at: "2026-11-28T14:10:00.000Z" };
    const retained = { ...turn, model: "gpt-6.2-astra" };
    const older = { ...turn, tokens: { ...tokens, output: 3 } };
    const from = "2026-11-28T12:00:00.000Z";
    const path = join(directory, deviceId, "usage-rollup-2026-11.jsonl");
    await writeUsageRollup(directory, deviceId, [turn, future, retained], { from, to: "2026-11-28T15:05:00.000Z" });
    const complete = await readFile(path, "utf8");
    expect(await writeUsageRollup(directory, deviceId, [older, future], { from, to: "2026-11-28T14:20:00.000Z" })).toBe(0);
    expect(await readFile(path, "utf8")).toBe(complete);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
