// Fixtures for observed reset boundaries and user-specified capability weights.
import { test, expect } from "vitest";
import { claudeDesktopQuota } from "./quota-epochs.js";
import { compareCapability } from "./capability.js";
import { buildDurabilityReport, type DurabilityQuotaSample } from "./durability.js";

const start = Date.parse("2026-11-23T13:09:00Z");
const day = 86_400_000;
const iso = (offset: number) => new Date(start + offset).toISOString();
const tokens = { input: 100, cacheRead: 1000, cacheWrite: 5, output: 40, reasoning: 10 };

test("retains all Claude fields and distinguishes zero resets from partial drops", () => {
  const quota = claudeDesktopQuota({ samples: [
    { t: start - day, u: { sd: 100, fh: 22, xu: 0 } },
    { t: start - 60_000, u: { sd: 48 } },
    { t: start, u: { sd: 0 } },
    { t: start + day, u: { sd: 50 } },
  ] }, [{ at: iso(-60_000), resetAt: iso(0), windowId: "weekly.all" }]);
  const weekly = quota.filter((sample) => sample.windowId === "weekly.all");
  expect(weekly[1]?.boundary?.kind).toBe("partial");
  expect(weekly[2]?.boundary?.kind).toBe("standard");
  expect(weekly[2]?.boundary?.corroborationAt).toBe(iso(0));
  expect(quota.some((sample) => sample.windowId === "extra.usage")).toBe(true);
  const report = buildDurabilityReport({ now: new Date(start + day), days: 7, quota,
    turns: [{ provider: "claude", at: iso(1_000), model: "claude-sonnet-5-5", tokens }] });
  expect(report.windows.find((window) => window.fullEpoch)?.fullEpoch?.projectedWeeklyTokens.input).toBe(200);
  expect(report.resetTimelines.flatMap((row) => row.resets).map((reset) => reset.kind)).toEqual(["partial", "standard"]);
});

test("estimates Antigravity weekly capacity from full and observed intervals, excluding other pools", () => {
  const sample = (offset: number, usedPercent: number): DurabilityQuotaSample => ({
    provider: "antigravity", source: "journal", windowId: "gemini.weekly", scope: null,
    at: iso(offset), usedPercent, resetAt: iso(7 * day), startAt: null, epochId: null,
    durationMs: 7 * day, semantics: "fixed",
  });
  const report = buildDurabilityReport({ now: new Date(start + 3 * day), days: 7,
    quota: [sample(day, 10), sample(2 * day, 50)],
    turns: [
      { provider: "antigravity", at: iso(day / 2), model: "gemini-4-hydrogen", tokens },
      { provider: "antigravity", at: iso(day + 1), model: "gemini-4-neon-high", tokens },
      { provider: "antigravity", at: iso(day + 1), model: "claude-opus-5-5", tokens },
    ] });
  expect(report.windows[0]?.projectedWeeklyTokens?.input).toBe(250);
  expect(report.windows[0]?.fullEpoch?.projectedWeeklyTokens.input).toBe(400);
  expect(report.windows[0]?.fullEpoch?.capability.solEquivalent.output).toBe(180);
});

test("reports raw, S+A, and weighted counts while accounting for unmapped models", () => {
  const result = compareCapability([
    { model: "gemini-4-neon-preview", tokens },
    { model: "claude-haiku-5-5", tokens },
    { model: "unmapped", tokens },
  ]);
  expect(result).toMatchObject({
    raw: { uncachedInput: 300, output: 120 },
    tierSA: { uncachedInput: 100, output: 40 },
    solEquivalent: { uncachedInput: 155, output: 62 },
    unmapped: { output: 40 },
  });
});

test("does not attribute usage after an unobserved Claude weekly boundary", () => {
  const quota = claudeDesktopQuota({ samples: [
    { t: start - day, u: { sd: 100 } },
    { t: start, u: { sd: 0 } },
    { t: start + 2 * day, u: { sd: 10 } },
    { t: start + 9 * day, u: { sd: 20 } },
  ] });
  const report = buildDurabilityReport({ now: new Date(start + 9 * day), days: 30, quota,
    turns: [
      { provider: "claude", at: iso(day), model: "claude-sonnet-5-5", tokens },
      { provider: "claude", at: iso(8 * day), model: "claude-sonnet-5-5", tokens },
    ] });
  expect(report.windows.find((window) => window.lastAt === iso(9 * day))?.tokensPer1Pct).toBeNull();
  expect(report.windows.find((window) => window.fullEpoch)?.fullEpoch?.pairedEvents).toBe(1);
});

test("keeps Antigravity observed intervals when inferred full epochs overlap", () => {
  const sample = (offset: number, end: number, usedPercent: number): DurabilityQuotaSample => ({
    provider: "antigravity", source: "journal", windowId: "gemini.weekly", scope: null,
    at: iso(offset * day), usedPercent, resetAt: iso(end * day), startAt: null, epochId: null,
    durationMs: 7 * day, semantics: "fixed",
  });
  const report = buildDurabilityReport({ now: new Date(start + 6 * day), days: 7,
    quota: [sample(1, 7, 10), sample(3, 7, 30), sample(4, 8, 20), sample(5, 8, 50)],
    turns: [2, 4.5].map((offset) => ({ provider: "antigravity", at: iso(offset * day), model: "gemini-4-neon", tokens })),
  });
  expect(report.windows.every((window) => window.fullEpoch === null && window.ambiguousFullEpoch)).toBe(true);
  expect(report.windows.every((window) => window.projectedWeeklyTokens !== null)).toBe(true);
});

test("finds the prior Codex reset despite an intervening unrelated epoch", () => {
  const sample = (observed: number, reset: number, usedPercent: number): DurabilityQuotaSample => ({
    provider: "codex", source: "codex-session", windowId: "weekly", scope: null, at: iso(observed),
    usedPercent, resetAt: iso(reset), startAt: null, epochId: null, durationMs: 7 * day, semantics: "fixed",
  });
  const report = buildDurabilityReport({ now: new Date(start + 3 * day), days: 30, turns: [], quota: [
    sample(-2 * day, 0, 80), sample(-1_000, 0, 100),
    sample(-day, 6 * day, 20), sample(360_000, 7 * day + 300_000, 5),
  ] });
  expect(report.resetTimelines[0]?.resets).toEqual([{
    at: iso(0), kind: "standard", source: "fixed-window-reset", beforeRemaining: 0, afterRemaining: 100,
  }]);
});
