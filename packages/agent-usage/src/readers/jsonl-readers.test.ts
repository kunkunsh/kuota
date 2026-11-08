import { describe, expect, it } from "vitest";
import type { AgentUsageParserStateV1 } from "../store.js";
import { readClaudeLine } from "./claude.js";
import { readCodexLine } from "./codex.js";

const NOW = new Date("2026-11-08T17:00:00.000Z");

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

const codexLine = (value: unknown): string => JSON.stringify(value);
const claudeLine = (value: unknown): string => JSON.stringify(value);

describe("Codex JSONL reader", () => {
  it("reads session metadata, model context, task lifecycle, and per-response usage without retaining content", () => {
    let state = emptyState();
    const metadata = readCodexLine(
      codexLine({
        type: "session_meta",
        payload: { id: "codex-session-private", cwd: "/Users/alice/SecretWorkspace/Kuota" },
      }),
      state,
      NOW,
    );
    state = metadata.state;
    const context = readCodexLine(
      codexLine({ type: "turn_context", payload: { model: "gpt-5-codex" } }),
      state,
      NOW,
    );
    state = context.state;
    const started = readCodexLine(
      codexLine({
        timestamp: "2026-11-08T16:58:00.000Z",
        type: "event_msg",
        payload: { type: "task_started", turn_id: "codex-turn-private" },
      }),
      state,
      NOW,
    );
    state = started.state;
    const usage = readCodexLine(
      codexLine({
        timestamp: "2026-11-08T16:58:03.000Z",
        type: "event_msg",
        payload: {
          type: "token_usage_record",
          response_id: "codex-response-private",
          token_usage: {
            input_tokens: 10,
            cached_input_tokens: 3,
            output_tokens: 7,
            reasoning_output_tokens: 2,
          },
        },
        private_prompt: "CODEX PROMPT SECRET",
      }),
      state,
      NOW,
    );
    const duplicate = readCodexLine(
      codexLine({
        timestamp: "2026-11-08T16:58:03.000Z",
        type: "event_msg",
        payload: {
          type: "token_usage_record",
          response_id: "codex-response-private",
          token_usage: {
            input_tokens: 10,
            cached_input_tokens: 3,
            output_tokens: 7,
            reasoning_output_tokens: 2,
          },
        },
      }),
      usage.state,
      NOW,
    );
    const completed = readCodexLine(
      codexLine({ type: "event_msg", payload: { type: "task_complete" } }),
      duplicate.state,
      NOW,
    );

    expect(metadata.state.project).toBe("Kuota");
    expect(context.state.model).toBe("gpt-5-codex");
    expect(started.state.turnOpen).toBe(true);
    expect(started.transition?.kind).toBe("started");
    expect(usage.records).toHaveLength(1);
    expect(usage.records[0]?.tokens).toEqual({ input: 7, cacheWrite: 0, cacheRead: 3, output: 7, reasoning: 2 });
    expect(usage.records[0]?.costBasis).toBe("unavailable");
    expect(duplicate.records).toHaveLength(0);
    expect(completed.state.turnOpen).toBe(false);
    expect(completed.transition?.kind).toBe("finished");

    const serialized = JSON.stringify({ metadata, context, started, usage, duplicate, completed });
    expect(serialized).not.toContain("codex-session-private");
    expect(serialized).not.toContain("codex-turn-private");
    expect(serialized).not.toContain("codex-response-private");
    expect(serialized).not.toContain("SecretWorkspace");
    expect(serialized).not.toContain("CODEX PROMPT SECRET");
  });

  it("emits only positive deltas from cumulative token_count events and closes aborted turns", () => {
    const metadata = readCodexLine(
      codexLine({ type: "session_meta", payload: { id: "cumulative-session-private" } }),
      emptyState(),
      NOW,
    );
    const first = readCodexLine(
      codexLine({
        timestamp: "2026-11-08T16:00:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 10,
              cached_input_tokens: 2,
              output_tokens: 4,
              reasoning_output_tokens: 1,
            },
          },
        },
      }),
      metadata.state,
      NOW,
    );
    const second = readCodexLine(
      codexLine({
        timestamp: "2026-11-08T16:01:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 15,
              cached_input_tokens: 4,
              output_tokens: 9,
              reasoning_output_tokens: 3,
            },
          },
        },
      }),
      first.state,
      NOW,
    );
    const repeated = readCodexLine(
      codexLine({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 15,
              cached_input_tokens: 4,
              output_tokens: 9,
              reasoning_output_tokens: 3,
            },
          },
        },
      }),
      second.state,
      NOW,
    );
    const aborted = readCodexLine(
      codexLine({ type: "event_msg", payload: { type: "task_aborted" } }),
      { ...second.state, turnOpen: true },
      NOW,
    );

    expect(first.records[0]?.tokens).toEqual({ input: 8, cacheWrite: 0, cacheRead: 2, output: 4, reasoning: 1 });
    expect(second.records[0]?.tokens).toEqual({ input: 3, cacheWrite: 0, cacheRead: 2, output: 5, reasoning: 2 });
    expect(repeated.records).toHaveLength(0);
    expect(aborted.state.turnOpen).toBe(false);
    expect(aborted.transition?.reason).toBe("interrupted");
    expect(JSON.stringify({ metadata, first, second, repeated, aborted })).not.toContain("cumulative-session-private");
  });

  it("associates nested agent sessions with a hashed root session", () => {
    const metadata = readCodexLine(
      codexLine({
        type: "session_meta",
        payload: {
          id: "codex-child-private",
          parent_session_id: "codex-root-private",
          cwd: "C:\\Users\\alice\\SecretProject",
        },
      }),
      emptyState(),
      NOW,
    );
    const usage = readCodexLine(
      codexLine({
        type: "event_msg",
        payload: {
          type: "token_usage_record",
          response_id: "child-response-private",
          token_usage: { input_tokens: 2, output_tokens: 1 },
        },
      }),
      metadata.state,
      NOW,
    );

    expect(metadata.state.rootSessionKey).toMatch(/^[0-9a-f]{64}$/);
    expect(metadata.state.project).toBe("SecretProject");
    expect(usage.records[0]?.sessionKey).toBe(metadata.state.rootSessionKey);
    expect(JSON.stringify({ metadata, usage })).not.toContain("private");
    expect(JSON.stringify({ metadata, usage })).not.toContain("Users");
  });

  it("reports malformed source rows without returning any source strings", () => {
    const malformed = readCodexLine("{not json CODEX PRIVATE}", emptyState(), NOW);
    const unsafe = readCodexLine(
      codexLine({
        type: "event_msg",
        payload: {
          type: "token_usage_record",
          response_id: "bad-count-private",
          token_usage: { input_tokens: -1, output_tokens: 1 },
        },
      }),
      emptyState(),
      NOW,
    );

    expect(malformed.invalidRecords).toBe(1);
    expect(unsafe.invalidRecords).toBe(1);
    expect(JSON.stringify({ malformed, unsafe })).not.toContain("CODEX PRIVATE");
    expect(JSON.stringify({ malformed, unsafe })).not.toContain("bad-count-private");
  });
});

describe("Claude Code JSONL reader", () => {
  it("starts turns only for human prompts, records final assistant usage, and ignores tool results", () => {
    const prompt = readClaudeLine(
      claudeLine({
        type: "user",
        sessionId: "claude-session-private",
        cwd: "/Users/alice/PrivateRepo",
        timestamp: "2026-11-08T16:50:00.000Z",
        message: { role: "user", content: "CLAUDE PROMPT SECRET" },
      }),
      emptyState(),
      NOW,
    );
    const toolResult = readClaudeLine(
      claudeLine({
        type: "user",
        sessionId: "claude-session-private",
        cwd: "/Users/alice/PrivateRepo",
        timestamp: "2026-11-08T16:50:02.000Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", content: "CLAUDE TOOL RESULT SECRET" }],
        },
      }),
      prompt.state,
      NOW,
    );
    const streamed = readClaudeLine(
      claudeLine({
        type: "assistant",
        sessionId: "claude-session-private",
        cwd: "/Users/alice/PrivateRepo",
        timestamp: "2026-11-08T16:50:04.000Z",
        message: {
          id: "claude-message-private",
          model: "claude-sonnet-4-5",
          stop_reason: null,
          usage: {
            input_tokens: 12,
            output_tokens: 5,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 4,
          },
          content: [{ type: "text", text: "CLAUDE REPLY SECRET" }],
        },
      }),
      toolResult.state,
      NOW,
    );
    const final = readClaudeLine(
      claudeLine({
        type: "assistant",
        sessionId: "claude-session-private",
        cwd: "/Users/alice/PrivateRepo",
        timestamp: "2026-11-08T16:50:05.000Z",
        message: {
          id: "claude-message-private",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: {
            input_tokens: 12,
            output_tokens: 5,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 4,
          },
          content: [{ type: "text", text: "CLAUDE REPLY SECRET" }],
        },
      }),
      streamed.state,
      NOW,
    );
    const duplicate = readClaudeLine(
      claudeLine({
        type: "assistant",
        sessionId: "claude-session-private",
        timestamp: "2026-11-08T16:50:05.000Z",
        message: {
          id: "claude-message-private",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 12, output_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 },
        },
      }),
      final.state,
      NOW,
    );

    expect(prompt.transition?.kind).toBe("started");
    expect(toolResult.transition).toBeNull();
    expect(streamed.records).toHaveLength(0);
    expect(final.records).toHaveLength(1);
    expect(final.records[0]?.tokens).toEqual({ input: 12, cacheWrite: 3, cacheRead: 4, output: 5, reasoning: 0 });
    expect(final.records[0]?.model).toBe("claude-sonnet-4-5");
    expect(final.records[0]?.project).toBe("PrivateRepo");
    expect(final.state.turnOpen).toBe(false);
    expect(duplicate.records).toHaveLength(0);

    const serialized = JSON.stringify({ prompt, toolResult, streamed, final, duplicate });
    expect(serialized).not.toContain("CLAUDE PROMPT SECRET");
    expect(serialized).not.toContain("CLAUDE TOOL RESULT SECRET");
    expect(serialized).not.toContain("CLAUDE REPLY SECRET");
    expect(serialized).not.toContain("claude-session-private");
    expect(serialized).not.toContain("claude-message-private");
    expect(serialized).not.toContain("/Users/alice");
  });

  it("closes interrupted turns and rejects malformed usage counts", () => {
    const prompt = readClaudeLine(
      claudeLine({
        type: "user",
        sessionId: "interrupted-session-private",
        timestamp: "2026-11-08T16:20:00.000Z",
        message: { role: "user", content: "INTERRUPTED PROMPT SECRET" },
      }),
      emptyState(),
      NOW,
    );
    const interrupted = readClaudeLine(
      claudeLine({
        type: "system",
        subtype: "turn_interrupted",
        sessionId: "interrupted-session-private",
        timestamp: "2026-11-08T16:20:02.000Z",
      }),
      prompt.state,
      NOW,
    );
    const invalid = readClaudeLine(
      claudeLine({
        type: "assistant",
        sessionId: "interrupted-session-private",
        message: {
          id: "invalid-message-private",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 1.5, output_tokens: 4 },
        },
      }),
      prompt.state,
      NOW,
    );

    expect(interrupted.state.turnOpen).toBe(false);
    expect(interrupted.transition?.reason).toBe("interrupted");
    expect(invalid.invalidRecords).toBe(1);
    expect(JSON.stringify({ interrupted, invalid })).not.toContain("private");
    expect(JSON.stringify({ interrupted, invalid })).not.toContain("INTERRUPTED PROMPT SECRET");
  });
});
