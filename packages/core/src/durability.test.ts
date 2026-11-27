// Checks epoch fencing, conservative attribution and counter arithmetic.
import { expect, test } from "vitest";
import { buildDurabilityReport, type DurabilityQuotaSample } from "./durability.js";

const iso = (hour: number) => new Date(Date.UTC(2026, 10, 27, hour)).toISOString();
const quota = (hour: number, usedPercent: number, resetAt = iso(20)): DurabilityQuotaSample => ({
  provider: "antigravity", windowId: "gemini.weekly", source: "journal", scope: null,
  at: iso(hour), usedPercent, resetAt, startAt: null, epochId: null, semantics: "fixed",
  durationMs: 604_800_000,
});
const turn = (hour: number, model: string, input: number) => ({
  at: iso(hour), provider: "antigravity" as const, model,
  tokens: { input, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
});

test("pairs only same-epoch movement with in-interval pool tokens", () => {
  const report = buildDurabilityReport({
    days: 7, now: new Date(iso(19)),
    quota: [quota(10, 20), quota(12, 24), quota(13, 22), quota(14, 25), quota(18, 1, iso(188))],
    turns: [turn(10, "gemini-a", 100), turn(11, "gemini-a", 250), turn(14, "gemini-b", 750),
      turn(12, "claude-sonnet", 500), turn(16, "gemini-a", 100)],
  });
  const active = report.windows.find((w) => w.resetAt === iso(20));
  expect(active).toMatchObject({
    deltaPoints: 5, burnRatePctPerHour: 1.25, ignoredRegressions: 1,
    tokensPer1Pct: { input: 200 }, projectedWeeklyTokens: { input: 20_000 },
    confidence: "low",
  });
  expect(active?.models.map((m) => [m.model, m.modelMixShare])).toEqual([["gemini-b", 0.75], ["gemini-a", 0.25]]);
  expect(report.windows.find((w) => w.resetAt === iso(188))?.tokensPer1Pct).toBeNull();
  expect(report.totals.input).toBe(1700);
});

test("withholds capacity for stale, rolling or explicitly different account scopes", () => {
  const report = buildDurabilityReport({
    days: 7, now: new Date(iso(19)), turns: [turn(12, "gemini-a", 200)],
    quota: [{ ...quota(10, 20), scope: "other" }, { ...quota(13, 30), scope: "other" },
      { ...quota(10, 20), semantics: "rolling" }, { ...quota(13, 30), semantics: "rolling" }],
  });
  expect(report.windows).toHaveLength(2);
  expect(report.windows.every((w) => w.tokensPer1Pct === null)).toBe(true);
});

test("clusters seconds of Codex reset jitter but refuses overlapping competing epoch estimates", () => {
  const weekly = (hour: number, usedPercent: number, resetAt: string): DurabilityQuotaSample => ({
    ...quota(hour, usedPercent, resetAt), provider: "codex", windowId: "weekly", source: "codex-session",
  });
  const reset = iso(120);
  const jitter = new Date(Date.parse(reset) + 7000).toISOString();
  const local = { ...turn(12, "gpt-test", 200), provider: "codex" as const };
  const options = { days: 7, now: new Date(iso(19)), turns: [local] };
  const samples = [weekly(10, 20, reset), weekly(13, 30, jitter)];
  const grouped = buildDurabilityReport({ ...options, quota: samples });
  expect(grouped.windows).toHaveLength(1);
  expect(grouped.windows[0]?.tokensPer1Pct?.input).toBe(20);
  const other = [weekly(11, 10, iso(150)), weekly(14, 20, iso(150))];
  const overlapping = buildDurabilityReport({ ...options, quota: [...samples, ...other] });
  expect(overlapping.windows).toHaveLength(2);
  expect(overlapping.windows.every((w) => w.ambiguousOverlap && w.tokensPer1Pct === null)).toBe(true);
});

test("prefers direct Codex observations over a duplicate journal cadence", () => {
  const common = { ...quota(10, 20), provider: "codex" as const };
  const report = buildDurabilityReport({
    days: 7, now: new Date(iso(19)), turns: [],
    quota: [
      { ...common, source: "codex-session", windowId: "weekly" },
      { ...common, source: "codex-session", windowId: "weekly", at: iso(11), usedPercent: 21 },
      { ...common, source: "journal", windowId: "primary", mirrorsSession: true },
    ],
  });
  expect(report.windows).toHaveLength(1);
  expect(report.windows[0]?.source).toBe("codex-session");
});

test("keeps independent quota measurements when the session log is flat", () => {
  const common = { ...quota(10, 20), provider: "codex" as const };
  const report = buildDurabilityReport({
    days: 7, now: new Date(iso(19)), turns: [],
    quota: [
      { ...common, source: "codex-session", windowId: "weekly", at: iso(11), usedPercent: 25 },
      { ...common, source: "codex-session", windowId: "weekly", at: iso(12), usedPercent: 25 },
      { ...common, source: "journal", windowId: "primary" },
      { ...common, source: "journal", windowId: "primary", at: iso(13), usedPercent: 30 },
    ],
  });
  expect(report.windows.find((window) => window.source === "journal")?.deltaPoints).toBe(10);
});

test("supports 90 days and all available history without a 30-day cutoff", () => {
  const oldAt = "2026-07-01T05:00:00.000Z";
  const input = { now: new Date(iso(19)), quota: [], turns: [
    { ...turn(1, "gemini-old", 15), at: oldAt },
    { ...turn(1, "gemini-recent", 25), at: "2026-10-01T05:00:00.000Z" },
  ] };
  expect(buildDurabilityReport({ ...input, days: 90 }).totals.input).toBe(25);
  const all = buildDurabilityReport({ ...input, days: "all" });
  expect(all.totals.input).toBe(40);
  expect(all.from).toBe(oldAt);
});
