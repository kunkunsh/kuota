import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { buildDurabilityReport, type DurabilityProvider, type DurabilityQuotaSample, type DurabilityTurn } from "@kuota/core";
import { currentCheckpointSlot, readCheckpoints, takeCheckpoints } from "./checkpoint-service.js";

const fixture = vi.hoisted(() => ({
  rollupRoot: null as string | null, readFailures: 0, duringScan: () => {},
}));
vi.mock("@kuota/providers", () => ({ readConfigSync: () => ({ ledgerSync: { directory: fixture.rollupRoot } }) }));
vi.mock("./durability-service.js", () => ({
  defaultInsightsPath: () => "unused",
  loadDurabilityInsights: () => Promise.resolve({ insights: null }),
  loadDurability: async (days: number, { now, onLocalTurns }: {
    now: Date; onLocalTurns?: (turns: DurabilityTurn[]) => void;
  }) => {
    const resetAt = "2026-11-30T12:00:00.000Z";
    const providers = ["codex", "claude"] as const;
    const quota: DurabilityQuotaSample[] = providers.map((provider: DurabilityProvider) => ({
      provider, source: "journal", windowId: provider === "codex" ? "weekly" : "weekly.all",
      scope: null, at: "2026-11-28T12:00:00.000Z", usedPercent: 30, resetAt,
      startAt: null, epochId: null, durationMs: 604_800_000, semantics: "fixed",
    }));
    const turns: DurabilityTurn[] = [{
      at: "2026-11-28T11:55:00.000Z", provider: "codex", model: "gpt-6.2-sol",
      tokens: { input: 2, cacheRead: 1, cacheWrite: 0, output: 4, reasoning: 1 },
    }];
    onLocalTurns?.(turns);
    fixture.duringScan();
    return buildDurabilityReport({ days, now, quota, turns, coverage: providers.map((provider) => ({
      provider, filesScanned: 1, readFailures: fixture.readFailures, invalidLines: 0, mixedCodexFiles: 0,
    })) });
  },
}));

const now = new Date("2026-11-28T12:30:00.000Z");
const deviceId = "d5738f88-5ab8-4736-baf6-35e883ee5a4a";

beforeEach(() => {
  fixture.rollupRoot = null;
  fixture.readFailures = 0;
  fixture.duringScan = () => {};
});

test("fills missing provider pools in the same slot and retries rollup independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "kuota-checkpoint-service-"));
  const directory = join(root, "history");
  try {
    const context = { directory, deviceId, now, ifDue: true };
    expect((await takeCheckpoints({ ...context, provider: "codex" })).written).toBe(1);
    fixture.rollupRoot = join(root, "sync");
    fixture.readFailures = 1;
    const failed = await takeCheckpoints(context);
    expect(failed).toMatchObject({ written: 1, duplicates: 1, rollupState: "incomplete_sources" });
    const path = join(fixture.rollupRoot, deviceId, "usage-rollup-2026-11.jsonl");
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    fixture.readFailures = 0;
    expect(await takeCheckpoints(context)).toMatchObject({
      written: 0, duplicates: 2, skipped: true, rollupFilesWritten: 1, rollupState: "published",
    });
    expect(await readFile(path, "utf8")).toContain('"hour":"2026-11-28T11:00:00.000Z"');
    expect((await readCheckpoints({ directory })).checkpoints.map(({ provider }) => provider).sort()).toEqual(["claude", "codex"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rechecks authorization before persisting any checkpoint or usage export", async () => {
  const root = await mkdtemp(join(tmpdir(), "kuota-revoke-checkpoint-"));
  const directory = join(root, "history");
  let available = true;
  fixture.rollupRoot = join(root, "sync");
  fixture.duringScan = () => { available = false; };
  try {
    await expect(takeCheckpoints({ directory, now, deviceId, authorized: () => available })).rejects.toThrow("DURABILITY_DISABLED");
    expect(await readCheckpoints({ directory })).toMatchObject({ checkpoints: [] });
    await expect(readFile(join(fixture.rollupRoot, deviceId, "usage-rollup-2026-11.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("anchors configurable checkpoint slots to the local wall clock", () => {
  const options = { intervalHours: 12 as const, anchorLocalTime: "08:00" };
  expect(currentCheckpointSlot(new Date(2026, 10, 28, 7, 59), options))
    .toEqual(new Date(2026, 10, 27, 20));
  expect(currentCheckpointSlot(new Date(2026, 10, 28, 15, 30), { ...options, intervalHours: 6 }))
    .toEqual(new Date(2026, 10, 28, 14));
});
