import { readCredits } from "./credits-service.js";
// Exposes local analysis and writes the JSON and offline HTML report exports.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import { readSessionStorage } from "@kuota/agent-usage";
import { durabilityLocalDate, normalizeDurabilityDays, type DurabilityRange, type DurabilityReportWithInsights } from "@kuota/core";
import { renderDurabilityHtml } from "./durability-html.js";
import { defaultInsightsPath, loadDurability, loadDurabilityInsights } from "./durability-service.js";
import { readCheckpoints, readDrift } from "./checkpoint-service.js";
import type { CliOutput } from "./commands.js";
import type { CliRuntime } from "./history-commands.js";

async function writeOutputs(outputs: readonly { path: string; body: string }[]) {
  const files = outputs.map((output) => ({ ...output, temporary: `${output.path}.${randomUUID()}.tmp` }));
  if (new Set(files.map(({ path }) => path)).size !== files.length) {
    throw new Error("Report output paths must differ");
  }
  try {
    for (const { path, temporary, body } of files) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temporary, body, { mode: 0o600, flag: "wx" });
    }
    for (const { path, temporary } of files) await rename(temporary, path);
  } finally {
    await Promise.all(files.map(({ temporary }) => rm(temporary, { force: true })));
  }
}

async function withArchiveLock<T>(root: string, run: () => Promise<T>): Promise<T> {
  const key = createHash("sha256").update(root).digest("hex");
  const lock = join(tmpdir(), `kuota-durability-${key}.lock`);
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() >= deadline) throw error;
      const existing = await stat(lock).catch(() => null);
      if (existing) {
        const pid = Number(await readFile(lock, "utf8").catch(() => ""));
        const validPid = Number.isSafeInteger(pid) && pid > 0;
        let abandoned = !validPid && Date.now() - existing.mtimeMs > 30_000;
        if (validPid) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            abandoned = (error as NodeJS.ErrnoException).code === "ESRCH";
          }
        }
        if (abandoned) {
          const current = await stat(lock).catch(() => null);
          if (current?.ino === existing.ino && current.dev === existing.dev) await rm(lock, { force: true });
        }
      }
      await delay(60);
    }
  }
  try {
    return await run();
  } finally {
    await rm(lock, { force: true });
  }
}

async function writeDailyIndex(directory: string) {
  const names = await readdir(directory, { withFileTypes: true });
  const dates = names.filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => entry.name).sort().reverse();
  const complete = await Promise.all(dates.map(async (date) => {
    const paths = ["usage-report.html", "usage-report.json"].map((file) => join(directory, date, file));
    const files = await Promise.all(paths.map((path) => stat(path).catch(() => null)));
    return files.every((file) => file?.isFile()) ? date : null;
  }));
  const links = complete.filter((date) => date !== null).map((date) =>
    `<li><a href="./${date}/usage-report.html">${date}</a> <a href="./${date}/usage-report.json">JSON</a></li>`,
  ).join("");
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Kuota daily archive</title><style>body{color-scheme:dark;background:#0c1017;color:#e7eef8;font:16px/1.8 system-ui;max-width:48rem;margin:3rem auto;padding:1rem}a{color:#70e1e5}li>a+a{margin-left:.6rem;color:#9eb0c5}</style></head>
    <body><main><h1>Kuota daily archive</h1><p><a href="../quota-durability-dashboard-latest.html">Latest dashboard</a></p><ul>${links}</ul></main></body></html>`;
  await writeOutputs([{ path: join(directory, "index.html"), body }]);
}

async function reportGeneration(path: string): Promise<number> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof value === "object" && value !== null && "generatedAt" in value && typeof value.generatedAt === "string") {
      const generation = Date.parse(value.generatedAt);
      if (Number.isFinite(generation)) return generation;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return -Infinity;
}

const archivePage = (date: string, month: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kuota usage on ${date}</title><style>body{color-scheme:dark;background:#0c0d10;color:#edf0f7;font:16px/1.7 system-ui;max-width:44rem;margin:3rem auto;padding:1rem}a{color:#92a7ff}</style></head><body><main><h1>Kuota usage on ${date}</h1><p><a href="../${month}/report.html#day-${date}">Open the ${date} breakdown in the monthly dashboard</a></p><p><a href="./usage-report.json">Download the original report data</a> · <a href="../index.html">Daily archive</a></p></main></body></html>`;

async function monthlyReport(directory: string, month: string, report: DurabilityReportWithInsights) {
  let newestInMonth: DurabilityReportWithInsights | undefined;
  let closed = false;
  const nextMonth = new Date(`${month}-01T00:00:00`);
  nextMonth.setMonth(nextMonth.getMonth() + 1);
  const firstNext = durabilityLocalDate(nextMonth);
  const lastDay = new Date(nextMonth);
  lastDay.setDate(0);
  type DailyRow = DurabilityReportWithInsights["daily"][number];
  const archivedDays = new Map<string, { row: DailyRow; coveredMs: number; generatedAt: string }>();
  const ingest = (snapshot: DurabilityReportWithInsights) => {
    const from = Date.parse(snapshot.from);
    const to = Date.parse(snapshot.generatedAt);
    closed ||= from <= lastDay.getTime() && to >= nextMonth.getTime();
    if (snapshot.schemaVersion === 2 && durabilityLocalDate(new Date(to)).startsWith(`${month}-`) &&
        (!newestInMonth || snapshot.generatedAt >= newestInMonth.generatedAt)) newestInMonth = snapshot;
    for (const row of snapshot.daily) {
      if (!row.date.startsWith(`${month}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
      const start = new Date(`${row.date}T00:00:00`);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      const coveredMs = Math.max(0, Math.min(to, end.getTime()) - Math.max(from, start.getTime()));
      if (!Number.isFinite(coveredMs)) continue;
      const prior = archivedDays.get(row.date);
      // A rolling lookback can include just the end of its first day. Preserve a fuller snapshot.
      if (!prior || coveredMs > prior.coveredMs || (coveredMs === prior.coveredMs && snapshot.generatedAt >= prior.generatedAt)) {
        archivedDays.set(row.date, { row, coveredMs, generatedAt: snapshot.generatedAt });
      }
    }
  };
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const date = entry.name;
    if (!entry.isDirectory() || (!date.startsWith(`${month}-`) && !date.startsWith(firstNext.slice(0, 7) + "-")) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    try {
      const content = await readFile(join(directory, date, "usage-report.json"), "utf8");
      const archived: DurabilityReportWithInsights = JSON.parse(content);
      ingest(archived);
    } catch {
      // An unreadable daily export remains available from the archive index.
    }
  }
  ingest(report);
  const date = durabilityLocalDate(new Date(report.generatedAt));
  const daily = [...archivedDays.values()].map(({ row }) => row);
  if (date.startsWith(`${month}-`) && !archivedDays.has(date)) daily.push({
    date, events: 0, turns: 0, sessions: 0, models: [], quotaSnapshots: [],
    totals: { input: 0, freshInput: 0, uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
  });
  return { report: { ...newestInMonth ?? report, daily: daily.sort((a, b) => a.date.localeCompare(b.date)) },
    closedArchiveMonth: closed ? month : undefined };
}

async function archiveIsFresh(root: string, now: Date, maxAgeMs: number): Promise<boolean> {
  const date = durabilityLocalDate(now);
  const files = ["quota-durability-dashboard-latest.html", `daily/${date}/usage-report.json`,
    `daily/${date}/usage-report.html`, `daily/${date.slice(0, 7)}/report.html`, "daily/index.html"];
  if (!(await Promise.all(files.map(async (file) => (await stat(join(root, file)).catch(() => null))?.isFile()))).every(Boolean)) return false;
  const [last, archived, index] = await Promise.all([
    reportGeneration(join(root, "quota-durability-data.json")), reportGeneration(join(root, files[1]!)),
    readFile(join(root, "daily/index.html"), "utf8"),
  ]);
  return last >= now.getTime() - maxAgeMs && archived === last && index.includes(`href="./${date}/usage-report.html"`);
}

export async function saveDurabilityReport(report: DurabilityReportWithInsights, options: {
  directory?: string;
  jsonOut?: string;
  htmlOut?: string;
  dailyRoot?: string;
  renderOptions?: Parameters<typeof renderDurabilityHtml>[1];
  maxAgeMs?: number;
}) {
  const directory = options.directory ?? options.dailyRoot ?? ".";
  const json = resolve(options.jsonOut ?? resolve(directory, "quota-durability-data.json"));
  const html = resolve(options.htmlOut ?? resolve(directory,
    options.dailyRoot ? "quota-durability-dashboard-latest.html" : "quota-durability-dashboard.html"));
  const data = JSON.stringify(report, null, 2) + "\n";
  if (!options.dailyRoot) {
    await writeOutputs([{ path: json, body: data }, { path: html, body: renderDurabilityHtml(report, options.renderOptions) }]);
    return { json, html };
  }

  const root = resolve(options.dailyRoot);
  const daily = join(root, "daily");
  const date = durabilityLocalDate(new Date(report.generatedAt));
  const month = date.slice(0, 7);
  const archive = join(daily, date);
  const dailyJson = join(archive, "usage-report.json");
  const dailyHtml = join(archive, "usage-report.html");
  const latestHtml = join(root, "quota-durability-dashboard-latest.html");
  const latestJson = join(root, "quota-durability-data.json");
  const monthlyHtml = join(daily, month, "report.html");
  const index = join(daily, "index.html");
  if (json === html || [index, dailyJson, dailyHtml, latestHtml, monthlyHtml].includes(json) ||
      [index, dailyJson, dailyHtml, latestJson, monthlyHtml].includes(html)) {
    throw new Error("Report output paths must differ from reserved archive paths");
  }
  const generatedAt = Date.parse(report.generatedAt);
  const skipped = await withArchiveLock(root, async () => {
    if (options.maxAgeMs !== undefined && await archiveIsFresh(root, new Date(generatedAt), options.maxAgeMs)) return true;
    const [latest, previous] = await Promise.all([reportGeneration(latestJson), reportGeneration(dailyJson)]);
    const outputs: { path: string; body: string }[] = [];
    if (json !== latestJson) outputs.push({ path: json, body: data });
    if (html !== latestHtml || generatedAt >= latest) outputs.push({ path: html, body: renderDurabilityHtml(report, options.renderOptions) });
    if (html !== latestHtml && generatedAt >= latest) outputs.push({ path: latestHtml, body: outputs.find((output) => output.path === html)!.body });
    if (generatedAt >= previous) {
      outputs.push({ path: dailyJson, body: data });
      const stub = archivePage(date, month);
      if (await readFile(dailyHtml, "utf8").catch(() => null) !== stub) outputs.push({ path: dailyHtml, body: stub });
      const monthly = await monthlyReport(daily, month, report);
      outputs.push({ path: monthlyHtml, body: renderDurabilityHtml(monthly.report,
        { ...options.renderOptions, archiveMonth: month, closedArchiveMonth: monthly.closedArchiveMonth }) });
      const priorDate = new Date(`${month}-01T00:00:00`);
      priorDate.setDate(0);
      if (Date.parse(report.from) <= priorDate.getTime()) {
        const priorMonth = durabilityLocalDate(priorDate).slice(0, 7);
        const priorHtml = join(daily, priorMonth, "report.html");
        const archive = await readFile(priorHtml, "utf8").catch(() => null);
        if (archive && !archive.includes(`name="kuota-closed-archive-month" content="${priorMonth}"`)) {
          const previousMonth = await monthlyReport(daily, priorMonth, report);
          outputs.push({ path: priorHtml, body: renderDurabilityHtml(previousMonth.report,
            { ...options.renderOptions, archiveMonth: priorMonth, closedArchiveMonth: previousMonth.closedArchiveMonth }) });
        }
      }
    }
    await writeOutputs(outputs);
    if (generatedAt >= previous) await writeDailyIndex(daily);
    // Freshness is committed only after both HTML dashboards and the daily index are in place.
    if (generatedAt >= latest) await writeOutputs([{ path: latestJson, body: data }]);
    return false;
  });
  return { json, html, dailyJson, dailyHtml, monthlyHtml, index, skipped };
}

export function durabilityCommands(output: CliOutput, runtime: CliRuntime, setExit: (code: number) => void) {
  const days = Options.withDefault(Options.text("days"), "7");
  const load = (count: DurabilityRange) => loadDurability(count, { directory: runtime.directory, now: runtime.now?.() });
  const fail = (code: string, json = false) => {
    setExit(code === "INVALID_DAYS" ? 2 : 1);
    if (json) output.writeStdout(JSON.stringify({ schemaVersion: 2, errors: [{ code }] }));
    else output.writeStderr(code === "INVALID_DAYS" ? "--days must be an integer from 1 to 90 or all." : "Unable to write the durability report files.");
  };
  const durability = Command.make("durability", { days, json: Options.boolean("json") }, (options) =>
    Effect.promise(async () => {
      const count = normalizeDurabilityDays(options.days);
      if (count === null) return fail("INVALID_DAYS", options.json);
      const report = await load(count);
      if (options.json) return output.writeStdout(JSON.stringify(report));
      const tokens = new Intl.NumberFormat("en-US");
      output.writeStdout([
        `Durability · ${count === "all" ? "all available history" : `last ${count} days`} · ${tokens.format(report.events)} local usage records`,
        `${tokens.format(report.totals.freshInput)} fresh input · ${tokens.format(report.totals.cacheRead)} cache read · ${tokens.format(report.totals.output)} output`,
        ...report.windows.map((window) => `${window.provider} ${window.windowId} · ${window.usedPercent.toFixed(2)}% used · ${window.basisPoints?.toFixed(2) ?? "—"} usable pp · ${window.foreignBurnPoints.toFixed(2)} estimated idle-burn pp · ${window.confidence} confidence`),
        report.multiMachineCaveat,
      ].join("\n"));
    }),
  );
  const report = Command.make("report", {
    days, out: Options.optional(Options.text("out")),
    dailyRoot: Options.optional(Options.text("daily-root")),
    html: Options.boolean("html"),
    ifOlderThan: Options.optional(Options.text("if-older-than")),
    jsonOut: Options.optional(Options.text("json-out")), htmlOut: Options.optional(Options.text("html-out")),
    insights: Options.optional(Options.text("insights")),
  }, (options) =>
    Effect.promise(async () => {
      const count = normalizeDurabilityDays(options.days);
      if (count === null) return fail("INVALID_DAYS");
      const customInsights = Option.getOrUndefined(options.insights);
      const dailyRoot = Option.getOrUndefined(options.dailyRoot);
      const directory = Option.getOrUndefined(options.out);
      const jsonOut = Option.getOrUndefined(options.jsonOut);
      const htmlOut = Option.getOrUndefined(options.htmlOut);
      const minAge = Option.getOrUndefined(options.ifOlderThan);
      const now = runtime.now?.() ?? new Date();
      const ageHours = minAge === undefined ? undefined : /^[1-9]\d*h$/.test(minAge) ? Number(minAge.slice(0, -1)) : NaN;
      const maxAgeMs = ageHours === undefined ? undefined : ageHours * 3_600_000;
      if (maxAgeMs !== undefined && (!Number.isSafeInteger(maxAgeMs) || !dailyRoot || directory || jsonOut || htmlOut)) {
        setExit(2);
        output.writeStderr("--if-older-than takes a positive duration such as 6h and requires --daily-root without separate output paths.");
        return;
      }
      try {
        if (dailyRoot && maxAgeMs !== undefined && await archiveIsFresh(dailyRoot, now, maxAgeMs)) {
          output.writeStdout("Durability archive is current.");
          return;
        }
        const [analysis, sidecar, checkpoints, drift, storage, credits] = await Promise.all([
          loadDurability(count, { directory: runtime.directory, now }),
          loadDurabilityInsights(customInsights ?? defaultInsightsPath(runtime.directory)),
          readCheckpoints({ directory: runtime.directory, now, since: count === "all" ? "all" : `${count}d` }),
          readDrift({ directory: runtime.directory, now }),
          readSessionStorage().catch(() => undefined),
          readCredits(runtime.directory, count === "all" ? "all" : `${count}d`),
        ]);
        if (sidecar.state === "invalid" || (customInsights && sidecar.state === "missing")) {
          output.writeStderr("Could not load AI insights. Exporting deterministic metrics.");
        }
        const report = { ...analysis, insights: sidecar.insights, drift };
        const renderOptions = { checkpoints: checkpoints.checkpoints, drift, storage, credits: credits.records };
        if (options.html && !dailyRoot && !directory && !jsonOut && !htmlOut) {
          output.writeStdout(renderDurabilityHtml(report, renderOptions));
          return;
        }
        const paths = await saveDurabilityReport(report, { directory, dailyRoot, jsonOut, htmlOut, renderOptions, maxAgeMs });
        if (paths.skipped) { output.writeStdout("Durability archive is current."); return; }
        output.writeStdout([
          `JSON  ${paths.json}`, `HTML  ${paths.html}`,
          ...(paths.dailyJson ? [`Daily JSON  ${paths.dailyJson}`, `Daily HTML  ${paths.dailyHtml}`, `Monthly HTML  ${paths.monthlyHtml}`, `Daily index  ${paths.index}`] : []),
        ].join("\n"));
      } catch {
        fail("REPORT_WRITE_FAILED");
      }
    }),
  );
  return [durability, report] as const;
}
