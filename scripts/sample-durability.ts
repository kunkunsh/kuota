// launchd entrypoint. The collector and report use quota metadata and local counters.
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

const collected = await run(["collect", "--once", "--json", "--zero-token"]);
const reported = await run(["report", "--days", "7", "--daily-root", reports]);
process.exitCode = collected || reported;
