import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentUsageStoreError, createAgentUsageStore } from "./store.js";

const NOW = new Date("2026-11-08T16:00:00.000Z");
const DAY = 86_400_000;

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "c".repeat(64),
    provider: "codex",
    occurredAt: NOW.toISOString(),
    sessionKey: "d".repeat(64),
    model: "gpt-6-luna",
    project: "kuota",
    tokens: { input: 2, cacheWrite: 1, cacheRead: 0, output: 3, reasoning: 0 },
    costUsd: 0.1,
    costBasis: "api_estimate",
    ...overrides,
  };
}

function cursor(overrides: Record<string, unknown> = {}) {
  return {
    sourceKey: "a".repeat(64),
    provider: "codex",
    identity: "dev:ino",
    offset: 0,
    modifiedAt: null,
    fingerprint: "b".repeat(64),
    discardingOversize: false,
    parserState: {
      sessionKey: null,
      rootSessionKey: null,
      project: "",
      model: "unknown",
      turnOpen: false,
      startedAt: null,
      lastActivityAt: null,
      sawUsageRecords: false,
      fast: false,
      previousTotals: null,
      modelTotals: [],
      pendingIds: [],
      activeSessions: [],
      tailRowIds: [],
    },
    ...overrides,
  };
}

async function withStore(
  run: (directory: string, store: ReturnType<typeof createAgentUsageStore>) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "kuota-agent-store-"));
  const store = createAgentUsageStore({ directory, now: () => NOW });
  try {
    await run(directory, store);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("createAgentUsageStore", () => {
  it("starts with an empty versioned archive", async () => {
    await withStore(async (_directory, store) => {
      expect(await store.load()).toEqual({
        schemaVersion: 1,
        updatedAt: NOW.toISOString(),
        records: [],
        cursors: [],
      });
    });
  });

  it("deduplicates record IDs and persists only validated facts and cursor state", async () => {
    await withStore(async (directory, store) => {
      const usage = record();
      await store.transact(async (current) => ({
        ...current,
        records: [usage, usage],
        cursors: [cursor()],
      }));

      const saved = await readFile(join(directory, "state.json"), "utf8");
      expect((await store.load()).records).toHaveLength(1);
      expect(saved).not.toContain("prompt");
      expect((await readdir(directory)).some((name) => name.endsWith(".tmp"))).toBe(false);
    });
  });

  it("rejects parser state with an unexpected prompt field", async () => {
    await withStore(async (_directory, store) => {
      await expect(
        store.transact(async (current) => ({
          ...current,
          cursors: [cursor({ parserState: { ...cursor().parserState, prompt: "private prompt" } })],
        })),
      ).rejects.toMatchObject({ code: "INVALID_ARCHIVE" });
    });
  });

  it("preserves both updates from concurrent read-modify-write transactions", async () => {
    await withStore(async (_directory, store) => {
      const first = record({ id: "1".repeat(64), project: "first" });
      const second = record({ id: "2".repeat(64), project: "second" });
      await Promise.all([
        store.transact(async (current) => ({ ...current, records: [...current.records, first] })),
        store.transact(async (current) => ({ ...current, records: [...current.records, second] })),
      ]);

      expect((await store.load()).records.map((item) => item.id).sort()).toEqual([
        "1".repeat(64),
        "2".repeat(64),
      ]);
    });
  });

  it("skips archive replacement when a transaction returns the same state", async () => {
    await withStore(async (directory, store) => {
      await store.transact(async (current) => ({ ...current, records: [record()] }));
      const archivePath = join(directory, "state.json");
      const oldTime = new Date(NOW.getTime() - DAY);
      await utimes(archivePath, oldTime, oldTime);
      const before = await stat(archivePath);

      await store.transact(async (current) => current);

      const after = await stat(archivePath);
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    });
  });

  it("recovers a stale lock left by an exited writer", async () => {
    await withStore(async (directory, store) => {
      const lock = join(directory, ".lock");
      await writeFile(lock, JSON.stringify({ pid: 2_147_483_647, token: "stale" }));
      await utimes(lock, new Date(0), new Date(0));
      const recovered = createAgentUsageStore({
        directory,
        now: () => NOW,
        staleLockMs: 1,
        lockTimeoutMs: 100,
      });

      await recovered.transact(async (current) => ({ ...current, records: [record()] }));
      expect((await store.load()).records).toHaveLength(1);
    });
  });

  it("retains only the 91-day window", async () => {
    await withStore(async (_directory, store) => {
      const oldRecord = record({
        id: "3".repeat(64),
        occurredAt: new Date(NOW.getTime() - 92 * DAY).toISOString(),
      });
      const recentRecord = record({
        id: "4".repeat(64),
        occurredAt: new Date(NOW.getTime() - 90 * DAY).toISOString(),
      });
      const oldCursor = cursor({
        sourceKey: "5".repeat(64),
        modifiedAt: new Date(NOW.getTime() - 92 * DAY).toISOString(),
      });
      const recentCursor = cursor({
        sourceKey: "6".repeat(64),
        modifiedAt: new Date(NOW.getTime() - 90 * DAY).toISOString(),
      });
      await store.transact(async (current) => ({
        ...current,
        records: [oldRecord, recentRecord],
        cursors: [cursor(), oldCursor, recentCursor],
      }));

      expect((await store.load()).records.map((item) => item.id)).toEqual(["4".repeat(64)]);
      expect((await store.load()).cursors.map((item) => item.sourceKey)).toEqual(["6".repeat(64)]);
    });
  });

  it("prunes expired records before applying the archive record limit", async () => {
    await withStore(async (_directory, store) => {
      const occurredAt = new Date(NOW.getTime() - 92 * DAY).toISOString();
      const expiredRecords = Array.from({ length: 100_001 }, (_, index) => {
        const suffix = index.toString(16).padStart(8, "0");
        return record({
          id: `0${"a".repeat(55)}${suffix}`,
          sessionKey: `1${"b".repeat(55)}${suffix}`,
          occurredAt,
        });
      });
      const recentRecord = record({ id: "e".repeat(64), occurredAt: NOW.toISOString() });

      await store.transact(async (current) => ({
        ...current,
        records: [...expiredRecords, recentRecord],
      }));

      expect((await store.load()).records.map((item) => item.id)).toEqual([recentRecord.id]);
    });
  });

  it("keeps recent history above the previous 100,000-record ceiling", async () => {
    await withStore(async (_directory, store) => {
      const recentRecords = Array.from({ length: 100_001 }, (_, index) => {
        const suffix = index.toString(16).padStart(8, "0");
        return record({
          id: `2${"c".repeat(55)}${suffix}`,
          sessionKey: `3${"d".repeat(55)}${suffix}`,
        });
      });

      await store.transact(async (current) => ({ ...current, records: recentRecords }));

      expect((await store.load()).records).toHaveLength(100_001);
    });
  });

  it("clears only the agent archive", async () => {
    await withStore(async (directory, store) => {
      const unrelated = join(directory, "quota-events.jsonl");
      await writeFile(unrelated, "leave this file alone\n");
      await store.transact(async (current) => ({ ...current, records: [record()] }));
      await store.clear();

      expect((await store.load()).records).toEqual([]);
      expect(await readFile(unrelated, "utf8")).toBe("leave this file alone\n");
    });
  });

  it("fails closed on corrupted archive data without leaking it", async () => {
    await withStore(async (directory, store) => {
      await writeFile(join(directory, "state.json"), '{"prompt":"secret text"}');

      await expect(store.load()).rejects.toBeInstanceOf(AgentUsageStoreError);
      await expect(store.load()).rejects.toMatchObject({ code: "INVALID_ARCHIVE" });
    });
  });
});
