import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, copyFile, cp, lstat, mkdir, open, readFile, readlink, realpath, rename, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import { readConfigSync } from "@kuota/providers";
import type { CliOutput } from "./commands.js";

const exec = promisify(execFile);
const label = "com.kuota.collector";
const domain = `gui/${process.getuid?.()}`;
const target = `${domain}/${label}`;
const launchctl = "/bin/launchctl";
const ownedMarker = "<!-- Installed by Kuota collector -->";
const legacyMarker = "<!-- Installed by Kuota durability sampler -->";
const legacyShim = "#!/bin/sh\n# Installed by Kuota durability sampler\n";
const MAX_LOG_BYTES = 1_048_576;

function locations() {
  const home = homedir();
  const logs = join(home, "Library", "Logs", "kuota");
  const bin = join(home, ".local", "share", "kuota", "bin", "kuota");
  return {
    bin, web: join(dirname(bin), "web"), cli: join(home, ".local", "bin", "kuota"),
    plist: join(home, "Library", "LaunchAgents", label + ".plist"),
    logs, stdout: join(logs, "collector.log"), stderr: join(logs, "collector-error.log"),
  };
}

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function collectorCalendar(interval: 6 | 12 | 24 | "30m", anchor: string) {
  if (interval === "30m") return [{ minute: 3 }, { minute: 33 }];
  const [hour, minute] = anchor.split(":").map(Number);
  return Array.from({ length: 24 / interval }, (_, index) => ({ hour: (hour! + index * interval) % 24, minute: minute! }));
}

function plistContent(args: readonly string[], every: 6 | 12 | 24 | "30m", anchor: string, logs: ReturnType<typeof locations>) {
  const calendar = collectorCalendar(every, anchor).map((slot) =>
    `<dict>${"hour" in slot ? `<key>Hour</key><integer>${slot.hour}</integer>` : ""}<key>Minute</key><integer>${slot.minute}</integer></dict>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
${ownedMarker}
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${args.map((arg) => `<string>${escapeXml(arg)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartCalendarInterval</key><array>${calendar}</array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>120</integer>
  <key>StandardOutPath</key><string>${escapeXml(logs.stdout)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(logs.stderr)}</string>
</dict></plist>
`;
}

async function readOptional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

async function launchState() {
  try {
    const { stdout } = await exec(launchctl, ["print", target]);
    const value = (name: string) => new RegExp(`^\\s*${name} = (.+)$`, "m").exec(stdout)?.[1]?.trim() ?? null;
    return { loaded: true, state: value("state"), pid: value("pid"), lastExitCode: value("last exit code") };
  } catch (error) {
    const failed = error as NodeJS.ErrnoException & { stderr?: string };
    if (!failed.stderr?.includes("Could not find service")) throw error;
    return { loaded: false, state: null, pid: null, lastExitCode: null };
  }
}

async function unload() {
  if (!(await launchState()).loaded) return;
  await exec(launchctl, ["bootout", target]);
  const deadline = Date.now() + 10_000;
  while ((await launchState()).loaded) {
    if (Date.now() > deadline) throw new Error("Existing Kuota collector did not unload");
    await delay(100);
  }
}

function ensureMac() {
  if (process.platform !== "darwin") throw new Error("Collector scheduling requires macOS launchd");
}

async function rotateLog(path: string) {
  const file = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!file) {
    const handle = await open(path, "a", 0o600);
    await handle.close();
  } else if (!file.isFile()) throw new Error(`Collector log must be a regular file at ${path}`);
  else if (file.size > MAX_LOG_BYTES) {
    const handle = await open(path, "r");
    const tail = Buffer.alloc(MAX_LOG_BYTES);
    try { await handle.read(tail, 0, tail.length, file.size - tail.length); }
    finally { await handle.close(); }
    const previous = path + ".previous";
    const temporary = previous + "." + randomUUID();
    try {
      await writeFile(temporary, tail, { mode: 0o600, flag: "wx" });
      await rename(temporary, previous);
      // launchd already has the original log fd open when the process starts.
      await truncate(path, 0);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  await chmod(path, 0o600);
}

function compiled() {
  return process.argv[1]?.startsWith("/$bunfs/") === true || process.argv[1]?.startsWith("B:/~BUN/") === true;
}

async function createCollectorBinary(output: string) {
  if (compiled()) return copyFile(process.execPath, output);
  const entry = process.argv[1];
  if (!entry) throw new Error("Kuota entry point is unavailable to build the collector");
  const bun = process.versions.bun ? process.execPath : "bun";
  await exec(bun, ["build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", resolve(entry), "--outfile", output], { timeout: 60_000 });
}

async function collectorWebAssets() {
  if (!process.argv[1]) return null;
  const base = compiled() ? dirname(process.execPath) : dirname(await realpath(process.argv[1]));
  const candidates = [join(base, "web"), join(base, "..", "dist", "web"), join(base, "../../kunkun/dist")];
  for (const path of candidates) {
    if ((await stat(join(path, "index.html")).catch(() => null))?.isFile()) return path;
  }
  return null;
}

async function installCollector(reports: string, interval: 6 | 12 | 24 | undefined, every: 6 | 12 | 24 | "30m" | undefined) {
  ensureMac();
  const paths = locations();
  const config = readConfigSync();
  const checkpoint = interval ?? config.checkpoint?.intervalHours ?? 12;
  const root = resolve(reports);
  const anchor = config.checkpoint?.anchorLocalTime ?? "08:00";
  const prior = await readOptional(paths.plist);
  if (prior && !prior.includes(ownedMarker) && !prior.includes(legacyMarker)) {
    throw new Error(`An existing launch agent is installed at ${paths.plist}`);
  }
  const cliStat = await lstat(paths.cli).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const legacyCli = !!cliStat?.isFile() && cliStat.size <= 2048 && (await readOptional(paths.cli))?.startsWith(legacyShim);
  const existingLink = !!cliStat?.isSymbolicLink() &&
    resolve(dirname(paths.cli), await readlink(paths.cli)) === paths.bin;
  await Promise.all([dirname(paths.bin), dirname(paths.cli), dirname(paths.plist), paths.logs, root]
    .map((path) => mkdir(path, { recursive: true, mode: 0o700 })));
  await Promise.all([rotateLog(paths.stdout), rotateLog(paths.stderr)]);
  const nonce = `.${randomUUID()}`;
  const binary = paths.bin + nonce;
  const oldBinary = binary + ".old";
  const plist = paths.plist + nonce;
  const cliLink = paths.cli + nonce;
  const web = paths.web + nonce;
  const oldWeb = web + ".old";
  const content = plistContent([paths.bin, "collector", "run", "--reports", root, "--checkpoint", `${checkpoint}h`],
    every ?? checkpoint, anchor, paths);
  const previousJob = await launchState();
  if (previousJob.loaded && prior === null) throw new Error("An unmanaged Kuota launch agent is already loaded");
  let booted = false, replacedBinary = false, changedPlist = false, previousBinary = false;
  let replacedWeb = false, previousWeb = false, completed = false;
  const webAssets = await collectorWebAssets();
  const existingWeb = (await stat(join(paths.web, "index.html")).catch(() => null))?.isFile() === true;
  try {
    await createCollectorBinary(binary);
    await chmod(binary, 0o755);
    await exec(binary, ["--version"], { timeout: 10_000 });
    await writeFile(plist, content, { mode: 0o600, flag: "wx" });
    await exec("/usr/bin/plutil", ["-lint", plist]);
    if (webAssets && webAssets !== paths.web) await cp(webAssets, web, { recursive: true, dereference: true });
    await unload();
    try {
      await copyFile(paths.bin, oldBinary);
      previousBinary = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(binary, paths.bin);
    replacedBinary = true;
    await rename(plist, paths.plist);
    changedPlist = true;
    if (webAssets && webAssets !== paths.web) {
      try {
        await rename(paths.web, oldWeb);
        previousWeb = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await rename(web, paths.web);
      replacedWeb = true;
    }
    await exec(launchctl, ["bootstrap", domain, paths.plist]);
    booted = true;
    const state = await launchState();
    if (!state.loaded) throw new Error("Kuota collector failed to load");
    const linkedLegacy = legacyCli && (webAssets !== null || existingWeb);
    let cliLinked = existingLink;
    if (!cliStat || linkedLegacy) {
      const currentLink = await lstat(paths.cli).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (currentLink?.ino === cliStat?.ino && currentLink?.dev === cliStat?.dev) {
        await symlink(paths.bin, cliLink);
        await rename(cliLink, paths.cli);
        cliLinked = true;
      }
    }
    completed = true;
    return { ...paths, reports: root, checkpointHours: checkpoint, every: every ?? checkpoint, cliLinked,
      webBundled: webAssets !== null || existingWeb, ...state };
  } catch (error) {
    if (booted) await unload();
    if (changedPlist) {
      if (prior !== null) {
        await writeFile(plist, prior, { mode: 0o600, flag: "wx" });
        await rename(plist, paths.plist);
      } else await rm(paths.plist, { force: true });
    }
    if (replacedWeb) await rm(paths.web, { recursive: true, force: true });
    if (previousWeb) await rename(oldWeb, paths.web);
    if (replacedBinary) {
      if (previousBinary) await rename(oldBinary, paths.bin);
      else await rm(paths.bin, { force: true });
    }
    if (previousJob.loaded && !(await launchState()).loaded) await exec(launchctl, ["bootstrap", domain, paths.plist]);
    throw error;
  } finally {
    await Promise.all([
      ...[binary, plist, cliLink, ...(completed ? [oldBinary] : [])].map((path) => rm(path, { force: true })),
      ...[web, ...(completed ? [oldWeb] : [])].map((path) => rm(path, { recursive: true, force: true })),
    ]);
  }
}

async function uninstallCollector() {
  ensureMac();
  const paths = locations();
  const prior = await readOptional(paths.plist);
  if (prior === null || !prior.includes(ownedMarker) && !prior.includes(legacyMarker)) {
    throw new Error("No managed Kuota collector plist found");
  }
  await unload();
  await rm(paths.plist);
}

function scheduleInterval(value?: string): 6 | 12 | 24 | undefined {
  if (value === "6h") return 6;
  if (value === "12h") return 12;
  if (value === "24h") return 24;
  return undefined;
}

function runCliChild(args: readonly string[]) {
  const command = compiled() ? args : [process.argv[1]!, ...args];
  return new Promise<number>((done, fail) => {
    const child = spawn(process.execPath, command, { stdio: "inherit", timeout: 120_000 });
    child.on("error", fail);
    child.on("exit", (code) => done(code ?? 1));
  });
}

export function createCollectorCommand(output: CliOutput, setExit: (code: number) => void) {
  const json = Options.boolean("json");
  const reports = Options.text("reports");
  const checkpointOption = Options.optional(Options.text("checkpoint"));
  const wrap = (asJson: boolean, fn: () => Promise<void>) => Effect.promise(async () => {
    try { await fn(); }
    catch (error) {
      setExit(1);
      const message = error instanceof Error ? error.message : "Collector command failed";
      if (asJson) output.writeStdout(JSON.stringify({ schemaVersion: 1, errors: [{ message }] }));
      else output.writeStderr(message);
    }
  });
  const install = Command.make("install", {
    reports, checkpoint: checkpointOption, every: Options.optional(Options.text("every")), json,
  }, (flags) => wrap(flags.json, async () => {
    const checkpoint = Option.getOrUndefined(flags.checkpoint);
    const every = Option.getOrUndefined(flags.every);
    const checkpointHours = scheduleInterval(checkpoint);
    const schedule = every === "30m" ? every : scheduleInterval(every);
    if (checkpoint !== undefined && !checkpointHours) throw new Error("Checkpoint interval must be 6h, 12h or 24h");
    if (every !== undefined && !schedule) throw new Error("Collector interval must be 30m, 6h, 12h or 24h");
    const result = await installCollector(flags.reports, checkpointHours, schedule);
    output.writeStdout(flags.json ? JSON.stringify({ schemaVersion: 1, ...result }) :
      `Installed ${result.plist}\nBinary  ${result.bin}\nReports  ${result.reports}\nCheckpoint every ${result.checkpointHours}h`);
  }));
  const status = Command.make("status", { json }, (flags) => wrap(flags.json, async () => {
    ensureMac();
    const paths = locations();
    const [plist, state] = await Promise.all([readOptional(paths.plist), launchState()]);
    const installed = !!plist && (plist.includes(ownedMarker) || plist.includes(legacyMarker));
    const webBundled = (await stat(join(paths.web, "index.html")).catch(() => null))?.isFile() === true;
    const result = { schemaVersion: 1, label, ...paths, installed, webBundled, legacy: plist?.includes(legacyMarker) ?? false, ...state };
    output.writeStdout(flags.json ? JSON.stringify(result) :
      `${label} · ${state.loaded ? state.state ?? "loaded" : "unloaded"}\n${installed ? paths.plist : "No managed plist"}${
        state.lastExitCode === null ? "" : `\nLast exit  ${state.lastExitCode}`}`);
  }));
  const uninstall = Command.make("uninstall", {}, () => wrap(false, async () => {
    await uninstallCollector();
    output.writeStdout("Unloaded the Kuota collector and removed its launch agent.");
  }));
  const run = Command.make("run", { reports, checkpoint: checkpointOption }, (flags) => wrap(false, async () => {
    const checkpoint = Option.getOrUndefined(flags.checkpoint);
    if (checkpoint !== undefined && !scheduleInterval(checkpoint)) throw new Error("Checkpoint interval must be 6h, 12h or 24h");
    if (process.platform === "darwin") {
      const paths = locations();
      await mkdir(paths.logs, { recursive: true, mode: 0o700 });
      await Promise.all([rotateLog(paths.stdout), rotateLog(paths.stderr)]);
    }
    const collected = await runCliChild(["collect", "--once", "--zero-token", "--json"]);
    const checkpointed = await runCliChild(["checkpoint", "--if-due", "--json", ...(checkpoint ? ["--interval", checkpoint] : [])]);
    const root = await lstat(flags.reports).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!root?.isDirectory() && !root?.isSymbolicLink()) {
      throw new Error(`Reports directory unavailable at ${flags.reports}`);
    }
    const reported = await runCliChild(["report", "--days", "7", "--daily-root", flags.reports, "--if-older-than", "6h"]);
    if (collected || checkpointed || reported) setExit(collected || checkpointed || reported);
  }));
  return Command.make("collector").pipe(Command.withSubcommands([install, status, uninstall, run]));
}
