// Checks report paths and the untrusted optional pricing boundary.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildDurabilityReport, decodeDurabilityInsights } from "@kuota/core";
import { saveDurabilityReport } from "./durability-commands.js";

test("writes matching offline HTML and JSON and treats the insight as text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-report-"));
  try {
    const analysis = buildDurabilityReport({ days: 7, now: new Date(), quota: [], turns: [] });
    const insights = decodeDurabilityInsights({
      schemaVersion: 1, researchedAt: analysis.generatedAt, prices: [], tiers: [], estimates: [],
      diagnosis: "<script>alert(1)</script>", recommendations: ["Use the scoped data"],
    });
    expect(insights).not.toBeNull();
    await saveDurabilityReport({ ...analysis, insights }, { directory });
    const html = await readFile(join(directory, "quota-durability-dashboard.html"), "utf8");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    const json = await readFile(join(directory, "quota-durability-data.json"), "utf8");
    expect(JSON.parse(json)).toMatchObject({ generatedAt: analysis.generatedAt, insights });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("declines sidecars with unsafe source URLs", () => {
  expect(decodeDurabilityInsights({
    schemaVersion: 1, researchedAt: new Date().toISOString(), diagnosis: "test", recommendations: [],
    prices: [{ model: "example", inputUsdPerMillion: 1, cacheReadUsdPerMillion: null, outputUsdPerMillion: 3,
      sourceUrl: "javascript:alert(1)" }], tiers: [], estimates: [],
  })).toBeNull();
});

test("writes indexed daily archives alongside the latest reports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-daily-"));
  try {
    const generatedAt = new Date(2026, 10, 27, 12);
    const analysis = buildDurabilityReport({ days: 7, now: generatedAt, quota: [], turns: [{
      provider: "codex", model: "gpt-test", at: generatedAt.toISOString(), sessionKey: "private-opaque",
      tokens: { input: 4, cacheRead: 10, cacheWrite: 2, output: 5, reasoning: 1 },
    }] });
    await saveDurabilityReport({ ...analysis, insights: null }, { dailyRoot: directory });
    const archive = join(directory, "daily", "2026-11-27");
    const json = await readFile(join(archive, "usage-report.json"), "utf8");
    expect(JSON.parse(json).daily[0].models[0]).toMatchObject({
      input: 16, uncachedInput: 4, cacheRead: 10, cacheCreate: 2, output: 5, reasoning: 1, turns: 1, sessions: 1,
    });
    expect(json).not.toContain("private-opaque");
    const html = await readFile(join(archive, "usage-report.html"), "utf8");
    expect(await readFile(join(directory, "quota-durability-dashboard-latest.html"), "utf8")).toBe(html);
    expect(await readFile(join(directory, "daily", "index.html"), "utf8")).toContain("./2026-11-27/usage-report.html");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an older export cannot replace the latest or same-day archive", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-daily-order-"));
  try {
    const report = (hour: number) => ({
      ...buildDurabilityReport({ days: 7, now: new Date(2026, 10, 27, hour), quota: [], turns: [] }),
      insights: null,
    });
    const newer = report(15);
    await saveDurabilityReport(newer, { dailyRoot: directory });
    await saveDurabilityReport(report(10), { dailyRoot: directory });
    for (const path of ["quota-durability-data.json", "daily/2026-11-27/usage-report.json"]) {
      expect(JSON.parse(await readFile(join(directory, path), "utf8")).generatedAt).toBe(newer.generatedAt);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("renders a linked daily model and quota drill-down from the report's daily rows", async () => {
  const { renderDurabilityHtml } = await import("./durability-html.js");
  const now = new Date(2026, 10, 27, 12);
  const at = now.toISOString();
  const report = buildDurabilityReport({ now, days: 7, turns: [{
    provider: "codex", model: "gpt-test", at, sessionKey: "s",
    tokens: { input: 10_200, cacheRead: 400, cacheWrite: 20, output: 21, reasoning: 2 },
  }], quota: [{
    provider: "codex", source: "codex-session", windowId: "weekly", scope: null, at,
    usedPercent: 23, resetAt: null, startAt: null, durationMs: null, epochId: null, semantics: "unknown",
  }] });
  const html = renderDurabilityHtml({ ...report, insights: null });
  expect(html).toContain('href="#day-2026-11-27"');
  expect(html).toContain('id="day-2026-11-27"');
  expect(html).toContain("10,200");
  expect(html).toContain("Quota snapshots");
  expect(html).toContain("23.00%");
});
