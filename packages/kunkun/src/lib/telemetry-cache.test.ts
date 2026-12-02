import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentUsageSnapshotV1,
  QuotaForecastV1,
  QuotaHistoryEventV1,
  QuotaSnapshot,
} from "@kuota/core";
import {
  clearTelemetryCache,
  readCachedAgentUsage,
  readCachedHistory,
  readCachedStatus,
  TELEMETRY_CACHE_KEYS,
  writeCachedAgentUsage,
  writeCachedHistory,
  writeCachedStatus,
} from "./telemetry-cache.js";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function stubWindowStorage(storage?: Storage): Storage {
  const target = storage ?? createMemoryStorage();
  vi.stubGlobal("window", { localStorage: target });
  return target;
}

const SAMPLE_SNAPSHOTS: QuotaSnapshot[] = [
  {
    provider: "codex",
    status: "ok",
    fetchedAt: "2026-12-01T10:00:00.000Z",
    source: "codex-app-server",
    billingModel: "subscription",
    windows: [
      {
        windowId: "secondary",
        usedPercent: 35,
        remainingPercent: 65,
        resetAt: "2026-12-05T10:00:00.000Z",
        windowSeconds: 604_800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
    ],
    errorCode: null,
  },
];

const SAMPLE_AGENT_USAGE: AgentUsageSnapshotV1 = {
  schemaVersion: 1,
  generatedAt: "2026-12-01T10:00:00.000Z",
  live: [],
  sources: [],
  periods: {
    today: {
      totals: {
        sessions: 1,
        messages: 4,
        tokens: { input: 100, cacheRead: 20, cacheWrite: 10, output: 50 },
        estimatedUsd: 0.12,
        coverage: "estimated",
      },
      providers: [],
      projects: [],
      series: [],
    },
    week: {
      totals: {
        sessions: 1,
        messages: 4,
        tokens: { input: 100, cacheRead: 20, cacheWrite: 10, output: 50 },
        estimatedUsd: 0.12,
        coverage: "estimated",
      },
      providers: [],
      projects: [],
      series: [],
    },
    month: {
      totals: {
        sessions: 1,
        messages: 4,
        tokens: { input: 100, cacheRead: 20, cacheWrite: 10, output: 50 },
        estimatedUsd: 0.12,
        coverage: "estimated",
      },
      providers: [],
      projects: [],
      series: [],
    },
  },
};

const SAMPLE_EVENTS: QuotaHistoryEventV1[] = [
  {
    schemaVersion: 1,
    eventId: "evt-1",
    kind: "quota_observed",
    recordedAt: "2026-12-01T10:00:00.000Z",
    fetchedAt: "2026-12-01T10:00:00.000Z",
    sourceFreshness: "live",
    deviceId: "mac-1",
    accountScope: null,
    provider: "codex",
    windowId: "secondary",
    usedPercent: 35,
    remainingPercent: 65,
    resetAt: "2026-12-05T10:00:00.000Z",
    rawSourceName: "codex-app-server",
  },
];

const SAMPLE_FORECASTS: QuotaForecastV1[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("telemetry-cache", () => {
  it("is SSR-safe when window is undefined", () => {
    expect(readCachedStatus()).toBeNull();
    expect(readCachedAgentUsage()).toBeNull();
    expect(readCachedHistory()).toBeNull();
    expect(() => writeCachedStatus(SAMPLE_SNAPSHOTS)).not.toThrow();
    expect(() => writeCachedAgentUsage(SAMPLE_AGENT_USAGE)).not.toThrow();
    expect(() =>
      writeCachedHistory({
        events: SAMPLE_EVENTS,
        forecasts: SAMPLE_FORECASTS,
        range: "7d",
        mode: "all-window",
      }),
    ).not.toThrow();
    expect(() => clearTelemetryCache()).not.toThrow();
  });

  it("writes and reads status snapshots with cachedAt", () => {
    stubWindowStorage();
    writeCachedStatus(SAMPLE_SNAPSHOTS, "2026-12-01T12:00:00.000Z");

    const cached = readCachedStatus();
    expect(cached).toEqual({
      snapshots: SAMPLE_SNAPSHOTS,
      cachedAt: "2026-12-01T12:00:00.000Z",
    });
  });

  it("writes and reads agent usage snapshot with cachedAt", () => {
    stubWindowStorage();
    writeCachedAgentUsage(SAMPLE_AGENT_USAGE, "2026-12-01T12:05:00.000Z");

    const cached = readCachedAgentUsage();
    expect(cached).toEqual({
      agentUsage: SAMPLE_AGENT_USAGE,
      cachedAt: "2026-12-01T12:05:00.000Z",
    });
  });

  it("writes and reads history events, forecasts, range, mode, and cachedAt", () => {
    stubWindowStorage();
    writeCachedHistory(
      {
        events: SAMPLE_EVENTS,
        forecasts: SAMPLE_FORECASTS,
        range: "14d",
        mode: "recent-activity",
      },
      "2026-12-01T12:10:00.000Z",
    );

    const cached = readCachedHistory();
    expect(cached).toEqual({
      events: SAMPLE_EVENTS,
      forecasts: SAMPLE_FORECASTS,
      range: "14d",
      mode: "recent-activity",
      cachedAt: "2026-12-01T12:10:00.000Z",
    });
  });

  it("returns null on corrupt JSON or malformed payloads", () => {
    const storage = stubWindowStorage();
    storage.setItem(TELEMETRY_CACHE_KEYS.status, "{not valid json");
    storage.setItem(TELEMETRY_CACHE_KEYS.agentUsage, JSON.stringify({ agentUsage: [], cachedAt: "x" }));
    storage.setItem(TELEMETRY_CACHE_KEYS.history, JSON.stringify({ events: [], range: "7d" }));

    expect(readCachedStatus()).toBeNull();
    expect(readCachedAgentUsage()).toBeNull();
    expect(readCachedHistory()).toBeNull();
  });

  it("clears individual scopes or all telemetry cache entries", () => {
    stubWindowStorage();
    writeCachedStatus(SAMPLE_SNAPSHOTS, "2026-12-01T12:00:00.000Z");
    writeCachedAgentUsage(SAMPLE_AGENT_USAGE, "2026-12-01T12:00:00.000Z");
    writeCachedHistory(
      { events: SAMPLE_EVENTS, forecasts: SAMPLE_FORECASTS, range: "7d", mode: "all-window" },
      "2026-12-01T12:00:00.000Z",
    );

    clearTelemetryCache("agentUsage");
    expect(readCachedAgentUsage()).toBeNull();
    expect(readCachedStatus()).not.toBeNull();
    expect(readCachedHistory()).not.toBeNull();

    clearTelemetryCache();
    expect(readCachedStatus()).toBeNull();
    expect(readCachedHistory()).toBeNull();
  });

  it("handles throwing localStorage access without crashing", () => {
    const throwingStorage = {
      get length() {
        return 0;
      },
      clear() {
        throw new Error("denied");
      },
      getItem() {
        throw new Error("denied");
      },
      key() {
        return null;
      },
      removeItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
    } satisfies Storage;

    stubWindowStorage(throwingStorage);
    expect(readCachedStatus()).toBeNull();
    expect(readCachedAgentUsage()).toBeNull();
    expect(readCachedHistory()).toBeNull();
    expect(() => writeCachedStatus(SAMPLE_SNAPSHOTS)).not.toThrow();
    expect(() => clearTelemetryCache()).not.toThrow();
  });
});
