// Exercises persisted report counters and lookback behavior using only temporary transcripts.
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readLocalDurabilityInputs } from "./durability-inputs.js";

const from = new Date("2026-11-22T00:00:00Z");
const now = new Date("2026-11-29T00:00:00Z");
const at = "2026-11-27T10:00:00.000Z";
const later = "2026-11-27T11:00:00.000Z";
const jsonl = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row) + "\n").join("");
const metadata = (id: string) => ({
  timestamp: at, type: "session_meta", payload: { id, cwd: "/a/private-project" },
});
const context = { timestamp: at, type: "turn_context", payload: { model: "gpt-6.2-sol" } };
const counters = (timestamp: string, input: number) => ({
  timestamp, type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: { input_tokens: input, output_tokens: 1 } },
    rate_limits: { primary: { used_percent: 10, window_minutes: 10080 } },
  },
});

test("caches only counters, resumes appends, and invalidates a growing rewrite or inode replacement", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-incremental-test-"));
  try {
    const sessions = join(homeDirectory, ".codex", "sessions");
    const cacheDirectory = join(homeDirectory, "cache");
    const cache = join(cacheDirectory, "durability-codex.jsonl");
    const file = join(sessions, "private-filename.jsonl");
    const options = { homeDirectory, cacheDirectory, environment: {}, from, now };
    const getInputs = () => readLocalDurabilityInputs(options);
    const privateLine = { type: "response_item", payload: { type: "message", content: "private-conversation-text" } };

    await mkdir(sessions, { recursive: true });
    await writeFile(file, jsonl(metadata("private-session-id"), context, privateLine, counters(at, 10)));
    const original = await getInputs();
    expect(original.turns.map((row) => row.tokens.input)).toEqual([10]);
    expect(original.quota).toHaveLength(1);
    const cached = await readFile(cache, "utf8");
    expect((await stat(cache)).mode & 0o777).toBe(0o600);
    for (const privateValue of ["private-conversation-text", "private-filename", "private-project", "private-session-id"]) {
      expect(cached).not.toContain(privateValue);
    }
    const cacheMtime = (await stat(cache)).mtimeMs;
    expect(await getInputs()).toEqual(original);
    expect((await stat(cache)).mtimeMs).toBe(cacheMtime);

    const appended = jsonl(counters(later, 25));
    await appendFile(file, appended.slice(0, -1));
    expect((await getInputs()).turns.map((row) => row.tokens.input)).toEqual([10]);
    await appendFile(file, "\n");
    const updated = await getInputs();
    expect(updated.turns.map((row) => ({ model: row.model, input: row.tokens.input }))).toEqual([
      { model: "gpt-6.2-sol", input: 10 }, { model: "gpt-6.2-sol", input: 15 },
    ]);
    expect(updated.quota).toHaveLength(2);
    expect(await getInputs()).toEqual(updated);

    await writeFile(file, jsonl(metadata("rewritten"), { ...privateLine, padding: "a".repeat(1000) }, counters(at, 30)));
    expect((await getInputs()).turns.map((row) => row.tokens.input)).toEqual([30]);

    await writeFile(file, jsonl(counters(at, 8)));
    expect((await getInputs()).turns.map((row) => row.tokens.input)).toEqual([8]);

    await writeFile(file + ".replacement", jsonl(counters(at, 12)));
    await rename(file + ".replacement", file);
    expect((await getInputs()).turns.map((row) => row.tokens.input)).toEqual([12]);

    await writeFile(cache, "broken json\n");
    expect((await getInputs()).turns.map((row) => row.tokens.input)).toEqual([12]);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

test("deduplicates replayed Codex cumulative counters from forked rollouts while keeping fork usage", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-codex-fork-test-"));
  try {
    const sessions = join(homeDirectory, ".codex", "sessions", "2026", "11", "27");
    await mkdir(sessions, { recursive: true });
    const common = jsonl(context, counters(at, 10), counters(later, 30));
    await writeFile(join(sessions, "rollout-2026-11-27-a.jsonl"), jsonl(metadata("root")) + common);
    await writeFile(join(sessions, "rollout-2026-11-27-b.jsonl"),
      common + jsonl(metadata("fork"), counters("2026-11-27T12:00:00.000Z", 45)));
    const options = { homeDirectory, from, now, cacheDirectory: join(homeDirectory, "cache"), environment: {} };
    const original = await readLocalDurabilityInputs(options);
    expect(original.turns.map((row) => row.tokens.input)).toEqual([10, 20, 15]);
    expect(new Set(original.turns.map((row) => row.sessionKey)).size).toBe(2);
    expect(await readLocalDurabilityInputs(options)).toEqual(original);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

test("uses the reset time to keep prior-week Claude notices while leaving out the older turns", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "kuota-claude-reset-test-"));
  try {
    const project = join(homeDirectory, ".claude", "projects", "fixture", "subagents");
    await mkdir(project, { recursive: true });
    const file = join(project, "limit.jsonl");
    const observed = "2026-11-19T09:00:00.000Z";
    await writeFile(file, jsonl(
      { timestamp: observed, type: "assistant", message: { model: "claude-opus", usage: { input_tokens: 3, output_tokens: 4 } } },
      { timestamp: observed, type: "assistant", isApiErrorMessage: true, message: {
        content: [{ type: "text", text: "You've hit your weekly limit · resets Nov 23 at 8am (America/Toronto)" }],
      } },
    ));
    await utimes(file, new Date(observed), new Date(observed));
    const options = { homeDirectory, from, now, cacheDirectory: join(homeDirectory, "cache"), environment: {} };
    const data = await readLocalDurabilityInputs(options);
    expect(data.turns).toEqual([]);
    expect(data.resetNotices).toEqual([{ at: observed, resetAt: "2026-11-23T13:00:00.000Z", windowId: "weekly.all" }]);
    expect(await readLocalDurabilityInputs(options)).toEqual(data);
    expect((await readLocalDurabilityInputs({ ...options, from: new Date("2026-11-24T00:00:00Z") })).resetNotices).toEqual([]);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});
