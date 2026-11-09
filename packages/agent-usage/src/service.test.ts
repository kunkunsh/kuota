import { DatabaseSync } from "node:sqlite";
import { access, appendFile, chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentUsageRecord } from "@kuota/core";
import { createAgentUsageService, discoverAgentUsagePaths, priceAgentUsageRecord } from "./index.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

async function withTempHome(run: (home: string, data: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "kuota-agent-service-"));
  const home = join(root, "home");
  const data = join(root, "agent-usage");
  await mkdir(home, { recursive: true });
  try {
    await run(home, data);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function codexEvents(at = "2026-11-08T16:59:00.000Z"): string {
  return [
    JSON.stringify({ type: "session_meta", payload: { id: "service-codex-session-private", cwd: "/Users/alice/KuotaProject" } }),
    JSON.stringify({ timestamp: at, type: "turn_context", payload: { model: "gpt-6.1-sol" } }),
    JSON.stringify({ timestamp: at, type: "event_msg", payload: { type: "task_started", turn_id: "service-codex-turn-private" } }),
    JSON.stringify({
      timestamp: at,
      type: "event_msg",
      payload: {
        type: "token_usage_record",
        response_id: "service-codex-response-private",
        token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 30, reasoning_output_tokens: 5 },
      },
      prompt: "SERVICE PROMPT PRIVATE",
    }),
  ].join("\n") + "\n";
}

function usageRecord(overrides: Partial<AgentUsageRecord> = {}): AgentUsageRecord {
  return {
    id: "a".repeat(64),
    provider: "codex",
    occurredAt: NOW.toISOString(),
    sessionKey: "b".repeat(64),
    model: "gpt-6.1-sol",
    project: "KuotaProject",
    tokens: { input: 900_000, cacheWrite: 0, cacheRead: 100_000, output: 200_000, reasoning: 40_000 },
    costUsd: null,
    costBasis: "unavailable",
    ...overrides,
  };
}

describe("agent usage paths and pricing", () => {
  it("discovers documented defaults and local environment overrides", () => {
    const defaults = discoverAgentUsagePaths("/Users/alice", {});
    expect(defaults.codexSessionDirectories).toEqual([
      "/Users/alice/.codex/sessions",
      "/Users/alice/.codex/archived_sessions",
    ]);
    expect(defaults.claudeProjectsDirectory).toBe("/Users/alice/.claude/projects");
    expect(defaults.copilotSessionStateDirectory).toBe("/Users/alice/.copilot/session-state");
    expect(defaults.openCodeDatabasePath).toBe("/Users/alice/.local/share/opencode/opencode.db");

    const overrides = discoverAgentUsagePaths("/Users/alice", {
      CODEX_HOME: "/tmp/codex-home",
      CLAUDE_CONFIG_DIR: "/tmp/claude-config",
      COPILOT_HOME: "/tmp/copilot-home",
      OPENCODE_DB: "/tmp/opencode-custom.db",
    });
    expect(overrides.codexSessionDirectories[0]).toBe("/tmp/codex-home/sessions");
    expect(overrides.claudeProjectsDirectory).toBe("/tmp/claude-config/projects");
    expect(overrides.copilotSessionStateDirectory).toBe("/tmp/copilot-home/session-state");
    expect(overrides.openCodeDatabasePath).toBe("/tmp/opencode-custom.db");
  });

  it("prices known models as API estimates, leaves unknown models unpriced, and preserves reported cost", () => {
    const estimate = priceAgentUsageRecord(usageRecord());
    const unknown = priceAgentUsageRecord(usageRecord({ model: "private-future-model" }));
    const reportedRecord = usageRecord({
      provider: "opencode",
      costUsd: 0.75,
      costBasis: "reported",
    });
    const reported = priceAgentUsageRecord(reportedRecord);

    expect(estimate.costBasis).toBe("api_estimate");
    expect(estimate.costUsd).toBeCloseTo(3.81, 8);
    expect(unknown.costBasis).toBe("unavailable");
    expect(unknown.costUsd).toBeNull();
    expect(reported).toEqual(reportedRecord);
  });

  it("does not invent an estimate when cache-write duration cannot be identified", () => {
    const estimate = priceAgentUsageRecord(
      usageRecord({ tokens: { ...usageRecord().tokens, cacheWrite: 1 } }),
    );
    expect(estimate.costUsd).toBeNull();
    expect(estimate.costBasis).toBe("unavailable");
  });

  it("does not inherit a sibling model price for unknown model variants", () => {
    for (const model of ["claude-sonnet-4-9", "claude-sonnet-4-6-experimental", "gpt-6.1-sol-preview"]) {
      const result = priceAgentUsageRecord(usageRecord({ model }));
      expect(result.costBasis).toBe("unavailable");
      expect(result.costUsd).toBeNull();
    }
  });
});

describe("local agent usage service", () => {
  it("keeps four provider failures isolated in one snapshot", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "2026", "11", "session.jsonl");
      const claudeFile = join(paths.claudeProjectsDirectory, "project-hash", "broken.jsonl");
      const copilotFile = join(paths.copilotSessionStateDirectory, "session-1", "events.jsonl");
      const databaseFile = paths.openCodeDatabasePath!;
      await mkdir(join(codexFile, ".."), { recursive: true });
      await mkdir(join(claudeFile, ".."), { recursive: true });
      await mkdir(join(copilotFile, ".."), { recursive: true });
      await mkdir(join(databaseFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents());
      await writeFile(claudeFile, "{broken-json\n");
      await writeFile(
        copilotFile,
        [
          JSON.stringify({ type: "session.start", timestamp: "2026-11-08T16:58:00.000Z", data: { sessionId: "service-copilot-session-private", cwd: "/Users/alice/CopilotProject", model: "gpt-6.1-sol" } }),
          JSON.stringify({ type: "assistant.turn_start", timestamp: "2026-11-08T16:58:01.000Z", data: { sessionId: "service-copilot-session-private" } }),
          JSON.stringify({
            type: "session.usage_record",
            timestamp: "2026-11-08T16:58:02.000Z",
            data: {
              sourceSessionId: "service-copilot-session-private",
              accounting: { usageId: "service-copilot-response-private" },
              usage: { model: "gpt-6.1-sol", inputTokens: 5, outputTokens: 4 },
            },
          }),
        ].join("\n") + "\n",
      );
      const database = new DatabaseSync(databaseFile);
      database.exec("CREATE TABLE unrelated (id TEXT PRIMARY KEY)");
      database.close();

      const service = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });
      const snapshot = await service.read();
      const statusByProvider = new Map(snapshot.sources.map((item) => [item.provider, item]));

      expect(snapshot.trackingEnabled).toBe(true);
      expect(statusByProvider.get("codex")?.state).toBe("ok");
      expect(statusByProvider.get("claude")?.state).toBe("partial");
      expect(statusByProvider.get("copilot")?.state).toBe("ok");
      expect(statusByProvider.get("opencode")?.state).toBe("error");
      expect(statusByProvider.get("opencode")?.errorCode).toBe("UNSUPPORTED_SCHEMA");
      expect(snapshot.periods.today.totals.recordCount).toBe(2);
      const serialized = JSON.stringify(snapshot);
      expect(serialized).not.toContain("service-codex-session-private");
      expect(serialized).not.toContain("service-copilot-session-private");
      expect(serialized).not.toContain("SERVICE PROMPT PRIVATE");
      expect(serialized).not.toContain("/Users/alice");
      const archive = await readFile(join(data, "state.json"), "utf8");
      expect(archive).not.toContain("service-codex-session-private");
      expect(archive).not.toContain("SERVICE PROMPT PRIVATE");
      expect(archive).not.toContain(home);
    });
  });

  it("does not scan sources while disabled and closes turns idle beyond the window", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "session.jsonl");
      await mkdir(join(codexFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents("2026-11-08T16:40:00.000Z"));

      const disabled = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: false, now: () => NOW, environment: {} });
      const disabledSnapshot = await disabled.read();
      expect(disabledSnapshot.trackingEnabled).toBe(false);
      expect(disabledSnapshot.sources.every((source) => source.state === "disabled")).toBe(true);
      await expect(access(join(data, "state.json"))).rejects.toThrow();

      const enabled = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });
      const staleSnapshot = await enabled.read();
      expect(staleSnapshot.live).toHaveLength(0);
    });
  });

  it("deduplicates records across repeated reads and service restarts", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "session.jsonl");
      await mkdir(join(codexFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents());

      const service = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });
      const first = await service.read();
      const second = await service.read();
      const restarted = await createAgentUsageService({
        homeDirectory: home,
        dataDirectory: data,
        enabled: true,
        now: () => NOW,
        environment: {},
      }).read();

      expect(first.periods.today.totals.recordCount).toBe(1);
      expect(second.periods.today.totals.recordCount).toBe(1);
      expect(restarted.periods.today.totals.recordCount).toBe(1);
      expect(restarted.periods.today.totals.tokens.input).toBe(80);
      expect(first.live[0]?.estimatedUsd).toBeGreaterThan(0);
    });
  });

  it("does not replace the archive when a repeated scan changes no stored facts", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "session.jsonl");
      await mkdir(join(codexFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents());
      const service = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });
      await service.read();

      const archivePath = join(data, "state.json");
      const oldTime = new Date(NOW.getTime() - 86_400_000);
      await utimes(archivePath, oldTime, oldTime);
      const before = await stat(archivePath);

      await service.read();

      const after = await stat(archivePath);
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    });
  });

  it("keeps the prior snapshot visible when a new archive write exceeds local capacity", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "session.jsonl");
      await mkdir(join(codexFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents());
      const service = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });
      const first = await service.read();
      await appendFile(codexFile, `${JSON.stringify({
        timestamp: NOW.toISOString(),
        type: "event_msg",
        payload: {
          type: "token_usage_record",
          response_id: "service-codex-response-second-private",
          token_usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 15 },
        },
      })}\n`);
      await chmod(data, 0o500);

      let failedWrite: Awaited<ReturnType<typeof service.read>>;
      try {
        failedWrite = await service.read();
      } finally {
        await chmod(data, 0o700);
      }

      expect(first.periods.today.totals.recordCount).toBe(1);
      expect(failedWrite.periods.today.totals.recordCount).toBe(1);
      expect(failedWrite.sources.every((source) => source.state === "partial" && source.errorCode === "STORE_ERROR")).toBe(true);
    });
  });

  it("skips expired source files until their modification time enters retention", async () => {
    await withTempHome(async (home, data) => {
      const paths = discoverAgentUsagePaths(home, {});
      const codexFile = join(paths.codexSessionDirectories[0]!, "session.jsonl");
      await mkdir(join(codexFile, ".."), { recursive: true });
      await writeFile(codexFile, codexEvents());
      const expiredTime = new Date(NOW.getTime() - 92 * 86_400_000);
      await utimes(codexFile, expiredTime, expiredTime);
      const service = createAgentUsageService({ homeDirectory: home, dataDirectory: data, enabled: true, now: () => NOW, environment: {} });

      const expired = await service.read();
      expect(expired.periods.today.totals.recordCount).toBe(0);
      await expect(access(join(data, "state.json"))).rejects.toThrow();

      await utimes(codexFile, NOW, NOW);
      const refreshed = await service.read();
      expect(refreshed.periods.today.totals.recordCount).toBe(1);
    });
  });
});
