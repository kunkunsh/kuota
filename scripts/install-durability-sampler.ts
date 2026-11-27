// Installs the local Kuota launcher and a per-user, zero-token macOS sampler.
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("This sampler uses macOS launchd.");

const home = homedir();
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reports = process.argv[2];
if (!reports) throw new Error("Pass the Google Drive Reports directory.");
const cli = join(home, ".local", "bin", "kuota");
const agents = join(home, "Library", "LaunchAgents");
const logs = join(home, "Library", "Logs", "kuota");
const label = "com.kuota.collector";
const plist = join(agents, `${label}.plist`);
const launchctl = "/bin/launchctl";
const domain = `gui/${process.getuid?.()}`;
const target = `${domain}/${label}`;
const bun = process.execPath;
const shim = "#!/bin/sh\n# Installed by Kuota durability sampler\n";
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function publish(path: string, text: string, mode: number) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, text, { flag: "wx", mode });
  await rename(temp, path);
  await chmod(path, mode);
}

await Promise.all([dirname(cli), agents, logs].map((path) => mkdir(path, { recursive: true, mode: 0o700 })));
const cliStat = await lstat(cli).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
});
if (cliStat && (!cliStat.isFile() || !(await readFile(cli, "utf8")).startsWith(shim))) {
  throw new Error(`An existing CLI is installed at ${cli}`);
}
const prior = await readFile(plist, "utf8").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return "";
  throw error;
});
if (prior && !prior.includes("<!-- Installed by Kuota durability sampler -->")) {
  throw new Error(`An existing launch agent is installed at ${plist}`);
}

await publish(cli, shim + `exec ${quote(bun)} ${quote(join(repository, "packages", "cli", "src", "main.ts"))} "$@"\n`, 0o755);

const path = [dirname(bun), dirname(cli), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
const args = [bun, join(repository, "scripts", "sample-durability.ts"), cli, resolve(reports)];
const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Installed by Kuota durability sampler -->
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>${xml(join(logs, "collector.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(logs, "collector-error.log"))}</string>
</dict></plist>
`;
await publish(plist, content, 0o600);
execFileSync("/usr/bin/plutil", ["-lint", plist], { stdio: "inherit" });
let loaded = false;
try {
  execFileSync(launchctl, ["print", target], { stdio: "ignore" });
  loaded = true;
} catch {
  // A fresh install or previously unloaded job has no active service.
}
if (loaded) execFileSync(launchctl, ["bootout", target], { stdio: "inherit" });
execFileSync(launchctl, ["bootstrap", domain, plist], { stdio: "inherit" });
console.log(`Installed ${cli} and ${target}`);
