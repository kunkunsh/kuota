import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentUsageParserStateV1 } from "../store.js";
import { readCopilotLine } from "./copilot.js";
import { readOpenCodeRows } from "./opencode.js";
import { AgentOpenCodeSqliteError, openAgentSqliteReadOnly } from "./sqlite.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");
const SESSION_ID = "opencode-session-private";
const MESSAGE_ID = "opencode-message-private";
const PROJECT_PATH = "/Users/alice/PrivateOpenCodeProject";

function emptyState(): AgentUsageParserStateV1 {
  return {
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
  };
}

async function withTempDatabase(run: (path: string, database: DatabaseSync) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "kuota-agent-sqlite-"));
  const path = join(directory, "opencode.db");
  const database = new DatabaseSync(path);
  try {
    await run(path, database);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

function v1Schema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE session (
      id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, model TEXT,
      cost REAL NOT NULL, tokens_input INTEGER NOT NULL, tokens_output INTEGER NOT NULL,
      tokens_reasoning INTEGER NOT NULL, tokens_cache_read INTEGER NOT NULL,
      tokens_cache_write INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
  `);
}

function v2Schema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, model TEXT,
      cost REAL NOT NULL, tokens_input INTEGER NOT NULL, tokens_output INTEGER NOT NULL,
      tokens_reasoning INTEGER NOT NULL, tokens_cache_read INTEGER NOT NULL,
      tokens_cache_write INTEGER NOT NULL, time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL, time_idle INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
  `);
}

function insertSession(database: DatabaseSync, table: "session" | "session_v2"): void {
  const time = NOW.getTime();
  const columns = table === "session_v2"
    ? "id, parent_id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated, time_idle"
    : "id, parent_id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated";
  const placeholders = table === "session_v2" ? "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?" : "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";
  database.prepare(`INSERT INTO ${table} (${columns}) VALUES (${placeholders})`).run(
    SESSION_ID,
    null,
    PROJECT_PATH,
    JSON.stringify({ id: "gpt-5.1-codex", providerID: "openai" }),
    0.25,
    40,
    20,
    2,
    4,
    3,
    time - 60_000,
    time - 1000,
    ...(table === "session_v2" ? [null] : []),
  );
}

function assistantData(tokens: Record<string, number> | null, cost: number | null): string {
  return JSON.stringify({
    id: MESSAGE_ID,
    type: "assistant",
    model: { id: "gpt-5.1-codex", providerID: "openai" },
    ...(tokens === null ? {} : { tokens }),
    ...(cost === null ? {} : { cost }),
    time: { created: NOW.getTime() - 500 },
    content: [
      { type: "text", text: "OPENCODE REPLY PRIVATE" },
      { type: "tool", state: { input: { prompt: "OPENCODE TOOL PRIVATE" } } },
    ],
  });
}

function insertV1Assistant(database: DatabaseSync, data: string): void {
  database.prepare("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)")
    .run(MESSAGE_ID, SESSION_ID, NOW.getTime() - 500, NOW.getTime(), data);
}

function insertV2Assistant(database: DatabaseSync, data: string): void {
  database.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(MESSAGE_ID, SESSION_ID, "assistant", 1, NOW.getTime() - 500, NOW.getTime(), data);
}

describe("Copilot event reader", () => {
  it("accepts only local session lifecycle and usage event types", () => {
    let state = emptyState();
    const started = readCopilotLine(
      JSON.stringify({
        type: "session.start",
        timestamp: "2026-11-08T16:59:00.000Z",
        data: { sessionId: "copilot-session-private", cwd: PROJECT_PATH, model: "gpt-5.1-copilot" },
      }),
      state,
      NOW,
    );
    state = started.state;
    const turn = readCopilotLine(
      JSON.stringify({
        type: "assistant.turn_start",
        timestamp: "2026-11-08T16:59:01.000Z",
        data: { sessionId: "copilot-session-private" },
      }),
      state,
      NOW,
    );
    state = turn.state;
    const usageEvent = {
      type: "session.usage_record",
      timestamp: "2026-11-08T16:59:02.000Z",
      data: {
        sourceSessionId: "copilot-session-private",
        accounting: { usageId: "copilot-response-private" },
        usage: {
          model: "gpt-6.1-sol",
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 2,
          reasoningTokens: 1,
        },
      },
    };
    const usage = readCopilotLine(JSON.stringify(usageEvent), state, NOW);
    const duplicate = readCopilotLine(JSON.stringify(usageEvent), usage.state, NOW);
    const checkpoint = readCopilotLine(
      JSON.stringify({
        type: "session.usage_checkpoint",
        timestamp: "2026-11-08T16:59:03.000Z",
        data: { totalNanoAiu: 15, totalPremiumRequests: 1 },
      }),
      duplicate.state,
      NOW,
    );
    const ended = readCopilotLine(
      JSON.stringify({ type: "assistant.turn_end", timestamp: "2026-11-08T16:59:04.000Z" }),
      checkpoint.state,
      NOW,
    );
    const shutdown = readCopilotLine(
      JSON.stringify({ type: "session.shutdown", timestamp: "2026-11-08T16:59:05.000Z" }),
      ended.state,
      NOW,
    );
    const workspace = readCopilotLine(
      JSON.stringify({ type: "assistant", role: "assistant", content: "WORKSPACE JSONL PRIVATE", usage: { input_tokens: 9 } }),
      emptyState(),
      NOW,
    );

    expect(started.state.sessionKey).toMatch(/^[0-9a-f]{64}$/);
    expect(turn.state.turnOpen).toBe(true);
    expect(usage.records).toHaveLength(1);
    expect(usage.records[0]?.tokens).toEqual({ input: 8, cacheWrite: 0, cacheRead: 2, output: 4, reasoning: 1 });
    expect(duplicate.records).toHaveLength(0);
    expect(checkpoint.records).toHaveLength(0);
    expect(ended.state.turnOpen).toBe(false);
    expect(ended.transition?.reason).toBe("complete");
    expect(shutdown.state.turnOpen).toBe(false);
    expect(workspace.records).toHaveLength(0);
    const serialized = JSON.stringify({ started, turn, usage, duplicate, checkpoint, ended, shutdown, workspace });
    expect(serialized).not.toContain("copilot-session-private");
    expect(serialized).not.toContain("copilot-response-private");
    expect(serialized).not.toContain("WORKSPACE JSONL PRIVATE");
    expect(serialized).not.toContain("/Users/alice");
  });
});

describe("OpenCode read-only SQLite reader", () => {
  it("reads v1 session/message tables using only selected JSON fields", async () => {
    await withTempDatabase(async (_path, database) => {
      v1Schema(database);
      insertSession(database, "session");
      insertV1Assistant(database, assistantData({ input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 3 } }, 0.125));
      database.prepare("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)")
        .run("user-message-private", SESSION_ID, NOW.getTime() - 700, NOW.getTime(), JSON.stringify({ type: "user", text: "USER PROMPT PRIVATE" }));

      const result = readOpenCodeRows(_path, emptyState(), NOW);

      expect(result.schemaVersion).toBe("v1");
      expect(result.records).toHaveLength(1);
      expect(result.records[0]?.tokens).toEqual({ input: 10, cacheWrite: 3, cacheRead: 2, output: 5, reasoning: 1 });
      expect(result.records[0]?.costUsd).toBe(0.125);
      expect(result.records[0]?.costBasis).toBe("reported");
      expect(result.records[0]?.project).toBe("PrivateOpenCodeProject");
      expect(result.state.activeSessions).toHaveLength(1);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(SESSION_ID);
      expect(serialized).not.toContain(MESSAGE_ID);
      expect(serialized).not.toContain("/Users/alice");
      expect(serialized).not.toContain("OPENCODE REPLY PRIVATE");
      expect(serialized).not.toContain("OPENCODE TOOL PRIVATE");
      expect(serialized).not.toContain("USER PROMPT PRIVATE");
    });
  });

  it("reads v2 rows, skips incomplete assistant data, and replaces a rewritten response by stable ID", async () => {
    await withTempDatabase(async (path, database) => {
      v2Schema(database);
      insertSession(database, "session_v2");
      insertV2Assistant(database, assistantData(null, null));
      let result = readOpenCodeRows(path, emptyState(), NOW);
      expect(result.schemaVersion).toBe("v2");
      expect(result.records).toHaveLength(0);
      expect(result.state.activeSessions).toHaveLength(1);

      database.prepare("UPDATE session_message SET data = ?, time_updated = ? WHERE id = ?")
        .run(assistantData({ input: 20, output: 6, reasoning: 2, cache: { read: 4, write: 1 } }, 0.2), NOW.getTime(), MESSAGE_ID);
      result = readOpenCodeRows(path, result.state, NOW);
      const firstFinal = result.records[0];
      expect(firstFinal?.costUsd).toBe(0.2);
      expect(firstFinal?.costBasis).toBe("reported");
      expect(firstFinal?.tokens.input).toBe(20);

      database.prepare("UPDATE session_message SET data = ?, time_updated = ? WHERE id = ?")
        .run(assistantData({ input: 25, output: 8, reasoning: 3, cache: { read: 5, write: 2 } }, 0.3), NOW.getTime() + 1, MESSAGE_ID);
      const rewritten = readOpenCodeRows(path, result.state, NOW);
      expect(rewritten.records[0]?.id).toBe(firstFinal?.id);
      expect(rewritten.records[0]?.tokens.input).toBe(25);
      expect(rewritten.records[0]?.costUsd).toBe(0.3);
      expect(JSON.stringify(rewritten)).not.toContain("OPENCODE REPLY PRIVATE");
      expect(JSON.stringify(rewritten)).not.toContain("OPENCODE TOOL PRIVATE");
      expect(JSON.stringify(rewritten)).not.toContain("/Users/alice");
    });
  });

  it("keeps the newest OpenCode messages when the bounded query truncates", async () => {
    await withTempDatabase(async (path, database) => {
      v1Schema(database);
      insertSession(database, "session");
      const insert = database.prepare(
        "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
      );
      const rowCount = 100_001;
      const oldestAt = NOW.getTime() - rowCount * 1000;
      const latestAt = NOW.getTime() - 1000;
      database.exec("BEGIN");
      for (let index = 0; index < rowCount; index += 1) {
        const time = oldestAt + index * 1000;
        const messageId = `usage-${index.toString().padStart(6, "0")}`;
        insert.run(messageId, SESSION_ID, time, time, assistantData({ input: 1, output: 1 }, null));
      }
      database.exec("COMMIT");

      const result = readOpenCodeRows(path, emptyState(), NOW);
      const timestamps = result.records.map((record) => Date.parse(record.occurredAt));
      const [oldestReturned, latestReturned] = timestamps.reduce(
        ([minimum, maximum], value) => [Math.min(minimum, value), Math.max(maximum, value)] as const,
        [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const,
      );

      expect(result.truncated).toBe(true);
      expect(result.records).toHaveLength(100_000);
      expect(latestReturned).toBe(latestAt);
      expect(oldestReturned).toBeGreaterThan(oldestAt);
    });
  });

  it("reads bounded rows from a large database without loading the whole file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kuota-agent-sqlite-large-"));
    const path = join(directory, "opencode.db");
    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(path);
      v2Schema(database);
      database.close();
      database = undefined;
      await truncate(path, 513 * 1024 * 1024);

      const result = readOpenCodeRows(path, emptyState(), NOW);

      expect(result.schemaVersion).toBe("v2");
      expect(result.records).toHaveLength(0);
      expect(result.truncated).toBe(false);
    } finally {
      database?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects unsupported and missing databases with stable sanitized codes", async () => {
    await withTempDatabase(async (path, database) => {
      database.exec("CREATE TABLE unrelated (id TEXT PRIMARY KEY)");
      expect(() => readOpenCodeRows(path, emptyState(), NOW)).toThrowError(
        expect.objectContaining({ code: "UNSUPPORTED_SCHEMA" }),
      );
    });

    await withTempDatabase(async (path, database) => {
      await expect(() => readOpenCodeRows(`${path}.missing`, emptyState(), NOW)).toThrowError(
        expect.objectContaining({ code: "DATABASE_MISSING" }),
      );
    });
  });

  it("opens the database read-only and rejects write statements", async () => {
    await withTempDatabase(async (path, database) => {
      v2Schema(database);
      const readOnly = openAgentSqliteReadOnly(path);
      try {
        expect(() => readOnly.prepare("INSERT INTO session_v2 (id) VALUES ('blocked')").run()).toThrow();
      } finally {
        readOnly.close();
      }
      expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'").get())
        .toBeDefined();
    });
  });
});
