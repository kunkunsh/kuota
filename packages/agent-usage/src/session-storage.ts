// Walks a fixed set of local agent directories using metadata reads only.
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { Worker } from "node:worker_threads";
import type { DurabilityProvider, SessionStorageGroup, SessionStorageReport } from "@kuota/core";

type Target = {
  id: string;
  segments: readonly string[];
  category: SessionStorageGroup["category"];
  groupMonths?: boolean;
  macOnly?: boolean;
};

const targets = {
  antigravity: [
    { id: "antigravity-cli-conversations", segments: [".gemini", "antigravity-cli", "conversations"], category: "session" },
    { id: "antigravity-cli-brain", segments: [".gemini", "antigravity-cli", "brain"], category: "mixed" },
    { id: "antigravity-cli-log", segments: [".gemini", "antigravity-cli", "log"], category: "support" },
    { id: "antigravity-desktop", segments: [".gemini", "antigravity"], category: "mixed" },
  ],
  claude: [
    { id: "claude-projects", segments: [".claude", "projects"], category: "session" },
    { id: "claude-file-history", segments: [".claude", "file-history"], category: "support" },
    { id: "claude-plugins", segments: [".claude", "plugins"], category: "support" },
    { id: "claude-desktop", segments: ["Library", "Application Support", "Claude"], category: "mixed", macOnly: true },
  ],
  codex: [
    { id: "codex-sessions", segments: [".codex", "sessions"], category: "session", groupMonths: true },
    { id: "codex-archived-sessions", segments: [".codex", "archived_sessions"], category: "session" },
    { id: "codex-worktrees", segments: [".codex", "worktrees"], category: "workspace" },
    { id: "codex-packages", segments: [".codex", "packages"], category: "support" },
    { id: "codex-visualizations", segments: [".codex", "visualizations"], category: "support" },
  ],
} satisfies Record<DurabilityProvider, Target[]>;

type InventoryInput = { home: string; platform: string; targets: Record<DurabilityProvider, readonly Target[]> };

// Keep the walker self-contained so the single-file CLI can start a worker without a sidecar executable.
function walkSessionStorage(input: InventoryInput, fs: typeof import("node:fs"), paths: typeof import("node:path")): SessionStorageReport {
  const { join, resolve, dirname, relative, isAbsolute, sep } = paths;
  const { lstatSync, readdirSync, realpathSync } = fs;
  const counts = () => ({ allocatedBytes: 0, logicalBytes: 0, files: 0 });
  type Counts = ReturnType<typeof counts>;

  const missing = (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

  const add = (target: Counts, data: Counts) => {
    target.allocatedBytes += data.allocatedBytes;
    target.logicalBytes += data.logicalBytes;
    target.files += data.files;
  };

  let home: string;
  try {
    home = realpathSync(input.home);
  } catch {
    home = resolve(input.home);
  }
  const hardLinks = new Set<string>();

  const measure = (target: Target): SessionStorageGroup => {
    const output = {
      ...counts(), id: target.id, pathHint: `~/${target.segments.join("/")}`, category: target.category,
      readErrors: 0, symlinksSkipped: 0, mountsSkipped: 0, months: [] as SessionStorageGroup["months"],
      rootSymlink: false,
    };
    let root = home;
    let info: Stats | undefined;
    try {
      for (const segment of target.segments) {
        root = join(root, segment);
        info = lstatSync(root);
        if (!info.isDirectory()) break;
      }
      if (info?.isSymbolicLink() && root === join(home, ...target.segments)) {
        output.rootSymlink = true;
        const destination = realpathSync(root);
        const toHome = relative(destination, home);
        const ancestorOfHome = !isAbsolute(toHome) && toHome !== ".." && !toHome.startsWith(`..${sep}`);
        if (ancestorOfHome || destination === dirname(destination)) {
          return { ...output, status: "skipped", symlinksSkipped: 1 };
        }
        root = destination;
        info = lstatSync(root);
      }
    } catch (error) {
      return { ...output, status: missing(error) ? "missing" : "partial", readErrors: missing(error) ? 0 : 1 };
    }
    if (!info?.isDirectory()) {
      return { ...output, status: "skipped", symlinksSkipped: info?.isSymbolicLink() ? 1 : 0 };
    }

    const device = info.dev;
    const months = new Map<string, Counts>();
    const pending: { path: string; month?: string; year?: string }[] = [{ path: root }];
    while (pending.length) {
      const current = pending.pop()!;
      try {
        const entries = readdirSync(current.path, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isSymbolicLink()) {
            output.symlinksSkipped++;
            continue;
          }
          if (!entry.isDirectory() && !entry.isFile()) continue;
          const path = join(current.path, entry.name);
          try {
            const item = lstatSync(path);
            if (item.isSymbolicLink()) {
              output.symlinksSkipped++;
            } else if (item.dev !== device) {
              output.mountsSkipped++;
            } else if (item.isDirectory()) {
              const year = target.groupMonths && current.path === root && /^\d{4}$/.test(entry.name) ? entry.name : undefined;
              const month = current.year && /^(0[1-9]|1[0-2])$/.test(entry.name) ? `${current.year}-${entry.name}` : current.month;
              pending.push({ path, month, year });
            } else if (item.isFile()) {
              const key = item.nlink > 1 ? `${item.dev}:${item.ino}` : null;
              const alreadyCounted = key !== null && hardLinks.has(key);
              if (key) hardLinks.add(key);
              const file = { files: 1, logicalBytes: item.size, allocatedBytes: alreadyCounted ? 0 : item.blocks * 512 };
              add(output, file);
              if (current.month) {
                const month = months.get(current.month) ?? counts();
                add(month, file);
                months.set(current.month, month);
              }
            }
          } catch {
            output.readErrors++;
          }
        }
      } catch {
        output.readErrors++;
      }
    }
    output.months = [...months].sort(([a], [b]) => b.localeCompare(a)).map(([month, values]) => ({ month, ...values }));
    return { ...output, status: output.readErrors || output.mountsSkipped ? "partial" : "ok" };
  };

  const providers: SessionStorageReport["providers"][number][] = [];
  for (const provider of ["antigravity", "claude", "codex"] as const) {
    const totals = counts();
    const groups = input.targets[provider].filter((target) => !target.macOnly || input.platform === "darwin").map(measure);
    for (const group of groups) add(totals, group);
    providers.push({ provider, groups, ...totals });
  }
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), providers };
}

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
parentPort.postMessage((${walkSessionStorage.toString()})(workerData, require("node:fs"), require("node:path")));
`;

export function readSessionStorage(options: { home?: string; platform?: string } = {}): Promise<SessionStorageReport> {
  const workerData: InventoryInput = { home: options.home ?? homedir(), platform: options.platform ?? process.platform, targets };
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerSource, { eval: true, workerData });
    worker.once("error", reject);
    worker.once("message", resolve);
    worker.once("exit", (code) => reject(new Error(`Session storage worker exited before returning a report (${code})`)));
  });
}
