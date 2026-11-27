// Compatibility entry point for existing launchd jobs. New jobs use the installed binary.
import { spawn } from "node:child_process";

const [kuota, reports] = process.argv.slice(2);
if (!kuota || !reports) throw new Error("Pass the installed Kuota CLI and reports directory.");

function run(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(kuota!, args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

process.exitCode = await run(["collector", "run", "--reports", reports]);
