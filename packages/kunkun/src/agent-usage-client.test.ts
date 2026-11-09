import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_PROVIDER_IDS, summarizeAgentUsage, type AgentUsageSnapshotV1 } from "@kuota/core";
import {
  clearAgentUsageArchive,
  decodeAgentUsageEnvelope,
  loadAgentUsageEnabled,
  loadAgentUsageSnapshot,
  saveAgentUsageEnabled,
} from "./agent-usage-client.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

function snapshot(): AgentUsageSnapshotV1 {
  const summary = summarizeAgentUsage([], NOW);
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
    historyFrom: null,
  };
}

function response(value: unknown, ok = true) {
  return { ok, json: async () => value } as Response;
}

afterEach(() => vi.unstubAllGlobals());

describe("local agent usage client", () => {
  it("accepts only the strict versioned snapshot envelope", () => {
    const value = snapshot();
    const envelope = { schemaVersion: 1, generatedAt: NOW.toISOString(), snapshot: value };

    expect(decodeAgentUsageEnvelope(envelope)).toEqual(value);
    expect(decodeAgentUsageEnvelope({ ...envelope, snapshot: { ...value, prompt: "private" } })).toBeNull();
    expect(decodeAgentUsageEnvelope({ ...envelope, schemaVersion: 2 })).toBeNull();
  });

  it("loads local opt-in state from the local config endpoint", async () => {
    const fetchMock = vi.fn(async () => response({ agentUsageEnabled: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadAgentUsageEnabled()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/config");
  });

  it("saves opt-in state through the config patch endpoint", async () => {
    const fetchMock = vi.fn(async () => response({ success: true }));
    vi.stubGlobal("fetch", fetchMock);

    await saveAgentUsageEnabled(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/config", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ agentUsageEnabled: true }),
    }));
  });

  it("loads and clears only the local agent archive endpoints", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        schemaVersion: 1,
        generatedAt: NOW.toISOString(),
        snapshot: snapshot(),
      }))
      .mockResolvedValueOnce(response({ schemaVersion: 1, cleared: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadAgentUsageSnapshot()).resolves.toEqual(snapshot());
    await clearAgentUsageArchive();
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/agents");
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/agents/clear", { method: "POST" });
  });
});
