// Exercises transcript metadata decoding without retaining conversation content.
import { expect, test } from "vitest";
import { readAntigravityResponse, readCodexQuotaSamples } from "./durability-inputs.js";

const at = "2026-11-27T10:00:00.000Z";

test("normalizes Antigravity counters without subtracting cache reads or retaining content", () => {
  expect(readAntigravityResponse({
    type: "PLANNER_RESPONSE", created_at: at, model: "gemini-4-hydrogen-high",
    input_tokens: 100, cache_read_tokens: 900, output_tokens: 20, thinking: "private",
  })).toEqual({
    provider: "antigravity", at, model: "gemini-4-hydrogen-high",
    tokens: { input: 100, cacheRead: 900, cacheWrite: 0, output: 20, reasoning: 0 },
  });
  expect(readAntigravityResponse({ type: "PLANNER_RESPONSE", input_tokens: -1, created_at: at })).toBeNull();
});

test("uses the Codex window duration even when weekly is the primary limit", () => {
  expect(readCodexQuotaSamples({
    type: "event_msg", timestamp: at,
    payload: { type: "token_count", rate_limits: {
      limit_id: "codex", primary: { used_percent: 19, window_minutes: 10080, resets_at: 1796344315 },
      secondary: null, credits: { balance: "secret" },
    } },
  })).toEqual([{
    provider: "codex", at, source: "codex-session", scope: null, epochId: null,
    windowId: "weekly", usedPercent: 19, durationMs: 604800000,
    resetAt: new Date(1796344315 * 1000).toISOString(), startAt: null, semantics: "fixed",
  }]);
});

test("reads both Antigravity roots and deduplicates mirrored planner steps", async () => {
  const { mkdtemp, mkdir, writeFile, rm, utimes } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readLocalDurabilityInputs } = await import("./durability-inputs.js");
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-durability-"));
  try {
    const response = (step_index: number, input_tokens: number) => JSON.stringify({
      type: "PLANNER_RESPONSE", created_at: at, model: "gemini-test",
      output_tokens: 2, step_index, input_tokens,
    });
    for (const source of ["antigravity", "antigravity-cli"]) {
      const logs = join(homeDirectory, ".gemini", source, "brain", "mirrored", ".system_generated", "logs");
      await mkdir(logs, { recursive: true });
      const transcript = join(logs, "transcript.jsonl");
      await writeFile(transcript, response(1, 10) + "\n" +
        (source === "antigravity" ? response(2, 20) + "\n" : ""));
      await utimes(transcript, new Date(at), new Date(at));
    }
    const data = await readLocalDurabilityInputs({
      homeDirectory, from: new Date("2026-11-26T10:00:00Z"), now: new Date("2026-11-27T11:00:00Z"), environment: {},
    });
    expect(data.turns.map((row) => row.tokens.input).sort()).toEqual([10, 20]);
    expect(data.coverage.find((row) => row.provider === "antigravity")?.filesScanned).toBe(2);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

test("retains cumulative Codex deltas after an exact usage record before the range", async () => {
  const { mkdtemp, mkdir, writeFile, rm, utimes } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readLocalDurabilityInputs } = await import("./durability-inputs.js");
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-codex-mixed-"));
  try {
    const sessions = join(homeDirectory, ".codex", "sessions");
    await mkdir(sessions, { recursive: true });
    const event = (timestamp: string, payload: object) => ({ timestamp, type: "event_msg", payload });
    const before = "2026-11-25T10:00:00Z";
    const count = (input: number) => ({ type: "token_count", info: {
      total_token_usage: { input_tokens: input, output_tokens: 0 },
    } });
    const rows = [
      event(before, { type: "token_usage_record", response_id: "exact", input_tokens: 100, output_tokens: 0 }),
      event(before, count(100)), event(at, count(150)),
    ];
    const transcript = join(sessions, "mixed.jsonl");
    await writeFile(transcript, rows.map((line) => JSON.stringify(line)).join("\n") + "\n");
    await utimes(transcript, new Date(at), new Date(at));
    const result = await readLocalDurabilityInputs({
      homeDirectory, from: new Date("2026-11-26T10:00:00Z"), now: new Date("2026-11-27T11:00:00Z"), environment: {},
    });
    expect(result.turns.map((row) => row.tokens.input)).toEqual([50]);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

test("preserves archived quota observations and chooses mixed Codex counters independently of lookback", async () => {
  const { mkdtemp, mkdir, writeFile, rm, utimes } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readLocalDurabilityInputs } = await import("./durability-inputs.js");
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-codex-archive-"));
  try {
    const archive = join(homeDirectory, ".codex", "archived_sessions");
    await mkdir(archive, { recursive: true });
    const before = "2026-11-03T10:00:00Z";
    const rows = [
      { timestamp: before, type: "event_msg", payload: { type: "token_count",
        info: { total_token_usage: { input_tokens: 100, output_tokens: 0 } } } },
      { timestamp: at, type: "event_msg", payload: { type: "token_usage_record", response_id: "recent", input_tokens: 40, output_tokens: 0 } },
      { timestamp: at, type: "event_msg", payload: { type: "token_count", rate_limits: {
        primary: { used_percent: 19, window_minutes: 10080, resets_at: 1796344315 },
      } } },
    ];
    const file = join(archive, "mixed.jsonl");
    await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    await utimes(file, new Date(at), new Date(at));
    const options = { homeDirectory, now: new Date("2026-11-27T11:00:00Z"), environment: {} };
    const narrow = await readLocalDurabilityInputs({ ...options, from: new Date("2026-11-26T10:00:00Z") });
    const broad = await readLocalDurabilityInputs({ ...options, from: new Date("2026-11-01T10:00:00Z") });
    expect(narrow.turns).toEqual(broad.turns.filter((turn) => turn.at === at));
    expect(narrow.quota[0]).toMatchObject({ source: "codex-archive", usedPercent: 19, unverifiedScope: true });
    expect(narrow.coverage.find((row) => row.provider === "codex")?.mixedCodexFiles).toBe(1);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});
