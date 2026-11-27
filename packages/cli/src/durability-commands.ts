// Exposes local analysis and writes the JSON and offline HTML report exports.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import { durabilityLocalDate, normalizeDurabilityDays, type DurabilityRange, type DurabilityReportWithInsights } from "@kuota/core";
import { renderDurabilityHtml } from "./durability-html.js";
import { defaultInsightsPath, loadDurability, loadDurabilityInsights } from "./durability-service.js";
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
      if (existing && Date.now() - existing.mtimeMs > 600_000) {
        const pid = Number(await readFile(lock, "utf8").catch(() => ""));
        let active = Number.isSafeInteger(pid) && pid > 0;
        if (active) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            active = (error as NodeJS.ErrnoException).code !== "ESRCH";
          }
        }
        if (!active) await rm(lock, { force: true });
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

export async function saveDurabilityReport(report: DurabilityReportWithInsights, options: {
  directory?: string;
  jsonOut?: string;
  htmlOut?: string;
  dailyRoot?: string;
}) {
  const directory = options.directory ?? options.dailyRoot ?? ".";
  const json = resolve(options.jsonOut ?? resolve(directory, "quota-durability-data.json"));
  const html = resolve(options.htmlOut ?? resolve(directory,
    options.dailyRoot ? "quota-durability-dashboard-latest.html" : "quota-durability-dashboard.html"));
  const data = JSON.stringify(report, null, 2) + "\n";
  const page = renderDurabilityHtml(report);
  const outputs = [{ path: json, body: data }, { path: html, body: page }];
  if (!options.dailyRoot) {
    await writeOutputs(outputs);
    return { json, html };
  }

  const root = resolve(options.dailyRoot);
  const daily = join(root, "daily");
  const date = durabilityLocalDate(new Date(report.generatedAt));
  const archive = join(daily, date);
  const dailyJson = join(archive, "usage-report.json");
  const dailyHtml = join(archive, "usage-report.html");
  const latestHtml = join(root, "quota-durability-dashboard-latest.html");
  const latestJson = join(root, "quota-durability-data.json");
  const index = join(daily, "index.html");
  if (json === html || [index, dailyJson, dailyHtml, latestHtml].includes(json) ||
      [index, dailyJson, dailyHtml, latestJson].includes(html)) {
    throw new Error("Report output paths must differ from reserved archive paths");
  }
  const custom = outputs.filter(({ path }) => path !== latestJson && path !== latestHtml);
  const generatedAt = Date.parse(report.generatedAt);
  await withArchiveLock(root, async () => {
    const [latest, previous] = await Promise.all([reportGeneration(latestJson), reportGeneration(dailyJson)]);
    if (generatedAt >= latest) custom.push({ path: latestJson, body: data }, { path: latestHtml, body: page });
    if (generatedAt >= previous) custom.push({ path: dailyJson, body: data }, { path: dailyHtml, body: page });
    await writeOutputs(custom);
    await writeDailyIndex(daily);
  });
  return { json, html, dailyJson, dailyHtml, index };
}

export function durabilityCommands(output: CliOutput, runtime: CliRuntime, setExit: (code: number) => void) {
  const days = Options.withDefault(Options.text("days"), "7");
  const load = (count: DurabilityRange) => loadDurability(count, { directory: runtime.directory, now: runtime.now?.() });
  const fail = (code: string, json = false) => {
    setExit(code === "INVALID_DAYS" ? 2 : 1);
    if (json) output.writeStdout(JSON.stringify({ schemaVersion: 1, errors: [{ code }] }));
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
        `${tokens.format(report.totals.input)} input · ${tokens.format(report.totals.cacheRead)} cache read · ${tokens.format(report.totals.output)} output`,
        ...report.windows.map((window) => `${window.provider} ${window.windowId} · ${window.usedPercent.toFixed(2)}% used · ${window.deltaPoints?.toFixed(2) ?? "—"} pp movement · ${window.confidence} confidence`),
        report.multiMachineCaveat,
      ].join("\n"));
    }),
  );
  const report = Command.make("report", {
    days, out: Options.optional(Options.text("out")),
    dailyRoot: Options.optional(Options.text("daily-root")),
    jsonOut: Options.optional(Options.text("json-out")), htmlOut: Options.optional(Options.text("html-out")),
    insights: Options.optional(Options.text("insights")),
  }, (options) =>
    Effect.promise(async () => {
      const count = normalizeDurabilityDays(options.days);
      if (count === null) return fail("INVALID_DAYS");
      const customInsights = Option.getOrUndefined(options.insights);
      const [analysis, sidecar] = await Promise.all([
        load(count), loadDurabilityInsights(customInsights ?? defaultInsightsPath()),
      ]);
      if (sidecar.state === "invalid" || (customInsights && sidecar.state === "missing")) {
        output.writeStderr("Could not load AI insights. Exporting deterministic metrics.");
      }
      try {
        const paths = await saveDurabilityReport({ ...analysis, insights: sidecar.insights }, {
          directory: Option.getOrUndefined(options.out),
          dailyRoot: Option.getOrUndefined(options.dailyRoot),
          jsonOut: Option.getOrUndefined(options.jsonOut),
          htmlOut: Option.getOrUndefined(options.htmlOut),
        });
        output.writeStdout([
          `JSON  ${paths.json}`, `HTML  ${paths.html}`,
          ...(paths.dailyJson ? [`Daily JSON  ${paths.dailyJson}`, `Daily HTML  ${paths.dailyHtml}`, `Daily index  ${paths.index}`] : []),
        ].join("\n"));
      } catch {
        fail("REPORT_WRITE_FAILED");
      }
    }),
  );
  return [durability, report] as const;
}
