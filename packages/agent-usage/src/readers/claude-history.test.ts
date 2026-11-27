// Validates timestamp normalization, user text isolation, and cross-file deduplication.
import { expect, test } from "vitest";
import { mergeClaudeHistoryTurn, readClaudeHistoryTurn, readClaudeResetNotice } from "./claude-history.js";

test("extracts a named-zone weekly reset from Claude API errors only", () => {
  const at = "2026-11-23T12:00:00.000Z";
  const message = { content: [{ type: "text", text: "You've hit your weekly limit · resets Nov 23 at 8am (America/Toronto)" }] };
  expect(readClaudeResetNotice({ type: "assistant", isApiErrorMessage: true, message }, at)).toEqual({
    at, resetAt: "2026-11-23T13:00:00.000Z", windowId: "weekly.all",
  });
  expect(readClaudeResetNotice({ type: "user", message }, at)).toBeNull();
});

test("joins mirrored message IDs even without a request ID and keeps maximum counters", () => {
  const row = { type: "assistant", requestId: "r1", message: {
    id: "m1", model: "claude-sonnet-5-5", stop_reason: null,
    usage: { input_tokens: 10, output_tokens: 20 },
  } };
  const first = readClaudeHistoryTurn(row, "2026-11-22T10:00:00.000Z", "main");
  const final = readClaudeHistoryTurn({ type: row.type, message: { ...row.message,
    usage: { input_tokens: 8, output_tokens: 80 },
  } }, "2026-11-22T10:01:00.000Z", "subagent");
  expect(first?.key).toBe(final?.key);
  expect(mergeClaudeHistoryTurn(first!.turn, final!.turn)).toMatchObject({
    at: final?.turn.at, tokens: { input: 10, output: 80 },
  });
});

test("ignores zero-token synthetic assistant rows", () => {
  expect(readClaudeHistoryTurn({ type: "assistant", message: {
    model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0 },
  } }, "2026-11-22T10:01:00.000Z", "file")).toBeNull();
});
