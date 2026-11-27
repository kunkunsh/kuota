import { once } from "node:events";
import { get } from "node:http";
import { describe, expect, it } from "vitest";
import { AGENT_PROVIDER_IDS, summarizeAgentUsage, type AgentUsageSnapshotV1 } from "@kuota/core";
import type { AgentUsageService } from "@kuota/agent-usage";
import { runCli, type CliOutput } from "./commands.js";
import { createWebServer } from "./web-server.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

function emptySnapshot(): AgentUsageSnapshotV1 {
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

function fakeService(): { service: AgentUsageService; reads: { count: number }; clears: { count: number } } {
  const reads = { count: 0 };
  const clears = { count: 0 };
  return {
    reads,
    clears,
    service: {
      read: async () => {
        reads.count += 1;
        return emptySnapshot();
      },
      clear: async () => {
        clears.count += 1;
      },
    },
  };
}

function recordingOutput() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const output: CliOutput = {
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
  return { output, stdout, stderr };
}

describe("kuota agents CLI", () => {
  it("returns one versioned local snapshot envelope", async () => {
    const sink = recordingOutput();
    const fake = fakeService();
    const code = await runCli(["agents", "--json"], sink.output, [], undefined, {}, fake.service);
    expect(code).toBe(0);
    expect(fake.reads.count).toBe(1);
    expect(JSON.parse(sink.stdout[0]!)).toEqual({
      schemaVersion: 1,
      generatedAt: NOW.toISOString(),
      snapshot: emptySnapshot(),
    });
    expect(sink.stderr).toEqual([]);
  });

  it("clears only agent usage data without reading source logs", async () => {
    const sink = recordingOutput();
    const fake = fakeService();
    const code = await runCli(["agents", "--clear", "--json"], sink.output, [], undefined, {}, fake.service);
    expect(code).toBe(0);
    expect(fake.clears.count).toBe(1);
    expect(fake.reads.count).toBe(0);
    expect(JSON.parse(sink.stdout[0]!)).toMatchObject({ schemaVersion: 1, cleared: true });
  });
});

describe("local agent usage HTTP routes", () => {
  it("serves GET snapshots and only accepts POST for clear", async () => {
    const fake = fakeService();
    const server = await createWebServer(recordingOutput().output, [], fake.service);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected local TCP address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const response = await fetch(`${baseUrl}/api/agents`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ schemaVersion: 1, snapshot: { trackingEnabled: true } });
      expect(fake.reads.count).toBe(1);

      const wrongClearMethod = await fetch(`${baseUrl}/api/agents/clear`);
      expect(wrongClearMethod.status).toBe(405);
      const cleared = await fetch(`${baseUrl}/api/agents/clear`, { method: "POST" });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toMatchObject({ schemaVersion: 1, cleared: true });
      expect(fake.clears.count).toBe(1);

      const wrongReadMethod = await fetch(`${baseUrl}/api/agents`, { method: "POST" });
      expect(wrongReadMethod.status).toBe(405);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it("rejects cross-origin agent reads and archive mutations", async () => {
    const fake = fakeService();
    const server = await createWebServer(recordingOutput().output, [], fake.service);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected local TCP address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const read = await fetch(`${baseUrl}/api/agents`, {
        headers: { Origin: "https://attacker.example" },
      });
      expect(read.status).toBe(403);
      expect(read.headers.get("access-control-allow-origin")).toBeNull();
      expect(fake.reads.count).toBe(0);

      const clear = await fetch(`${baseUrl}/api/agents/clear`, {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      });
      expect(clear.status).toBe(403);
      expect(clear.headers.get("access-control-allow-origin")).toBeNull();
      expect(fake.clears.count).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it("rejects nonlocal API hosts and oversized local config bodies", async () => {
    const server = await createWebServer(recordingOutput().output, []);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected local TCP address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        get(`${baseUrl}/api/config`, { headers: { Host: "nonlocal.example" } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).once("error", reject);
      });
      expect(status).toBe(403);
      const config = await fetch(`${baseUrl}/api/config`, { method: "POST", body: " ".repeat(64 * 1024 + 1) });
      expect(config.status).toBe(413);
      expect(await config.json()).toMatchObject({ error: { code: "REQUEST_TOO_LARGE" } });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
