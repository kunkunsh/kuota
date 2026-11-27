// Checks report paths and the untrusted optional pricing boundary.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildDurabilityReport, decodeDurabilityInsights } from "@kuota/core";
import { saveDurabilityReport } from "./durability-commands.js";
import { renderDurabilityHtml } from "./durability-html.js";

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
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[1].includes("alert(1)")).toBe(false);
    const hash = createHash("sha256").update(scripts[0]![1]).digest("base64");
    expect(html.includes(`script-src 'sha256-${hash}'`)).toBe(true);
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
      input: 16, freshInput: 6, uncachedInput: 4, cacheRead: 10, cacheCreate: 2, output: 5, reasoning: 1, turns: 1, sessions: 1,
    });
    expect(json).not.toContain("private-opaque");
    const html = await readFile(join(archive, "usage-report.html"), "utf8");
    expect(html).toContain("../2026-11/report.html#day-2026-11-27");
    expect(await readFile(join(directory, "daily/2026-11/report.html"), "utf8")).toContain('id="day-2026-11-27"');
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
    expect((await saveDurabilityReport(report(16), { dailyRoot: directory, maxAgeMs: 6 * 3_600_000 })).skipped).toBe(true);
    await saveDurabilityReport(report(10), { dailyRoot: directory });
    for (const path of ["quota-durability-data.json", "daily/2026-11-27/usage-report.json"]) {
      expect(JSON.parse(await readFile(join(directory, path), "utf8")).generatedAt).toBe(newer.generatedAt);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recovers a missing date link and merges a late day into the monthly dashboard", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-daily-recovery-"));
  try {
    const report = (day: number, hour = 12) => {
      const now = new Date(2026, 10, day, hour);
      return { ...buildDurabilityReport({ days: 7, now, quota: [], turns: [{
        provider: "claude", model: "claude-sonnet-5-5", at: now.toISOString(),
        tokens: { input: 5, cacheRead: 20, cacheWrite: 10, output: 15, reasoning: 0 },
      }] }), insights: null };
    };
    const newer = report(27);
    await saveDurabilityReport(newer, { dailyRoot: directory });
    const index = join(directory, "daily/index.html");
    await writeFile(index, "<html>Previous index</html>");
    const result = await saveDurabilityReport(report(27, 13), { dailyRoot: directory, maxAgeMs: 6 * 3_600_000 });
    expect(result.skipped).toBe(false);
    await saveDurabilityReport(report(18), { dailyRoot: directory });
    const monthly = await readFile(join(directory, "daily/2026-11/report.html"), "utf8");
    expect(monthly).toContain('id="day-2026-11-18"');
    expect(monthly).toContain('id="day-2026-11-27"');
    expect(await readFile(index, "utf8")).toContain("./2026-11-27/usage-report.html");
    expect(JSON.parse(await readFile(join(directory, "quota-durability-data.json"), "utf8")).generatedAt).toBe(report(27, 13).generatedAt);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("commits report freshness after the monthly dashboard succeeds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-daily-interrupted-"));
  try {
    const report = (hour: number) => ({ ...buildDurabilityReport({ days: 7,
      now: new Date(2026, 10, 27, hour), quota: [], turns: [] }), insights: null });
    const old = report(6);
    const refresh = report(13);
    await saveDurabilityReport(old, { dailyRoot: directory });
    const month = join(directory, "daily/2026-11/report.html");
    const latest = join(directory, "quota-durability-data.json");
    await rm(month);
    await mkdir(month);
    await expect(saveDurabilityReport(refresh, { dailyRoot: directory })).rejects.toThrow();
    expect(JSON.parse(await readFile(latest, "utf8")).generatedAt).toBe(old.generatedAt);
    await rm(month, { recursive: true });
    const recovered = await saveDurabilityReport(refresh, { dailyRoot: directory, maxAgeMs: 6 * 3_600_000 });
    expect(recovered.skipped).toBe(false);
    expect(JSON.parse(await readFile(latest, "utf8")).generatedAt).toBe(refresh.generatedAt);
    expect(await readFile(month, "utf8")).toContain('id="day-2026-11-27"');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("keeps complete days as they reach and leave the rolling lookback boundary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-daily-coverage-"));
  try {
    const turns = [8, 22].map((hour) => ({ provider: "claude" as const, model: "claude-sonnet-5-5",
      at: new Date(2026, 10, 10, hour).toISOString(),
      tokens: { input: 5, cacheRead: 0, cacheWrite: 0, output: 15, reasoning: 0 },
    }));
    const dayCount = async () => {
      const html = await readFile(join(directory, "daily/2026-11/report.html"), "utf8");
      const payload = html.match(/<script type="application\/json" id="kuota-report">([^<]*)<\/script>/)?.[1];
      return JSON.parse(payload!).report.daily.find(({ date }: { date: string }) => date === "2026-11-10").turns;
    };
    for (const [day, expected] of [[10, 1], [11, 2], [17, 2], [18, 2]]) {
      const now = new Date(2026, 10, day, 12);
      const report = buildDurabilityReport({ days: 7, now, quota: [], turns });
      await saveDurabilityReport({ ...report, insights: null }, { dailyRoot: directory });
      expect(await dayCount()).toBe(expected);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("closes the previous month on the next run after a missed first day", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kuota-month-boundary-"));
  try {
    const turns = [8, 22].map((hour) => ({ provider: "codex" as const, model: "gpt-6.2-sol",
      at: new Date(2026, 10, 30, hour).toISOString(),
      tokens: { input: 5, cacheRead: 0, cacheWrite: 0, output: 15, reasoning: 0 },
    }));
    const exportAt = (now: Date) => saveDurabilityReport({ ...buildDurabilityReport({ days: 7, now, quota: [], turns }),
      insights: null }, { dailyRoot: directory });
    await exportAt(new Date(2026, 10, 30, 12));
    await exportAt(new Date(2026, 11, 2, 12));
    const path = join(directory, "daily/2026-11/report.html");
    const html = await readFile(path, "utf8");
    expect(html).toContain('name="kuota-closed-archive-month" content="2026-11"');
    const data = html.match(/<script type="application\/json" id="kuota-report">([^<]*)<\/script>/)?.[1];
    expect(JSON.parse(data!).report.daily[0]).toMatchObject({ date: "2026-11-30", turns: 2 });
    await exportAt(new Date(2026, 11, 3, 12));
    expect(await readFile(path, "utf8")).toBe(html);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("renders a linked daily model and quota drill-down from the report's daily rows", async () => {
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
