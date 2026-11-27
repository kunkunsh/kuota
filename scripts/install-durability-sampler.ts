// Compatibility entry point for pre-collector installations.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const reports = process.argv[2];
if (!reports) throw new Error("Pass the Google Drive Reports directory.");
const entry = fileURLToPath(new URL("../packages/cli/src/main.ts", import.meta.url));
process.exitCode = await new Promise<number>((resolve, reject) => {
  const child = spawn(process.execPath, [entry, "collector", "install", "--reports", reports, ...process.argv.slice(3)], { stdio: "inherit" });
  child.once("error", reject);
  child.once("exit", (code) => resolve(code ?? 1));
});
