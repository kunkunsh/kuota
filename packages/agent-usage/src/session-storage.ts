// Walks a fixed set of local agent directories using metadata reads only.
import type { Stats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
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

const counts = () => ({ allocatedBytes: 0, logicalBytes: 0, files: 0 });
type Counts = ReturnType<typeof counts>;

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function add(target: Counts, data: Counts) {
  target.allocatedBytes += data.allocatedBytes;
  target.logicalBytes += data.logicalBytes;
  target.files += data.files;
}

async function rootInfo(home: string, segments: readonly string[]) {
  let path = home;
  let info: Stats | undefined;
  for (const segment of segments) {
    path = join(path, segment);
    info = await lstat(path);
    if (!info.isDirectory()) break;
  }
  return { path, info };
}

async function measureTarget(home: string, target: Target, hardLinks: Set<string>): Promise<SessionStorageGroup> {
  const output = {
    ...counts(), id: target.id, pathHint: `~/${target.segments.join("/")}`, category: target.category,
    readErrors: 0, symlinksSkipped: 0, mountsSkipped: 0, months: [] as SessionStorageGroup["months"],
  };
  let root;
  try {
    root = await rootInfo(home, target.segments);
  } catch (error) {
    return { ...output, status: missing(error) ? "missing" : "partial", readErrors: missing(error) ? 0 : 1 };
  }
  if (!root.info?.isDirectory()) {
    return { ...output, status: "skipped", symlinksSkipped: root.info?.isSymbolicLink() ? 1 : 0 };
  }

  const device = root.info.dev;
  const months = new Map<string, Counts>();
  const pending: { path: string; month?: string; year?: string }[] = [{ path: root.path }];
  while (pending.length) {
    const current = pending.pop()!;
    const names = await (async () => {
      const canonical = await realpath(current.path);
      if (canonical !== current.path) {
        output.symlinksSkipped++;
        return [];
      }
      const info = await lstat(current.path);
      if (!info.isDirectory() || info.dev !== device) {
        output.mountsSkipped++;
        return [];
      }
      return readdir(current.path);
    })().catch(() => {
      output.readErrors++;
      return [];
    });
    for (let start = 0; start < names.length; start += 32) {
      const entries = await Promise.all(names.slice(start, start + 32).map(async (name) => {
        const path = join(current.path, name);
        const info = await lstat(path).catch(() => {
          output.readErrors++;
          return null;
        });
        return { name, path, info };
      }));
      for (const { name, path, info } of entries) {
        if (info === null) continue;
        if (info.isSymbolicLink()) {
          output.symlinksSkipped++;
          continue;
        }
        if (info.dev !== device) {
          output.mountsSkipped++;
          continue;
        }
        if (info.isDirectory()) {
          const year = target.groupMonths && current.path === root.path && /^\d{4}$/.test(name) ? name : undefined;
          const month = current.year && /^(0[1-9]|1[0-2])$/.test(name) ? `${current.year}-${name}` : current.month;
          pending.push({ path, month, year });
        } else if (info.isFile()) {
          const key = info.nlink > 1 ? `${info.dev}:${info.ino}` : null;
          const alreadyCounted = key !== null && hardLinks.has(key);
          if (key) hardLinks.add(key);
          const file = { files: 1, logicalBytes: info.size, allocatedBytes: alreadyCounted ? 0 : info.blocks * 512 };
          add(output, file);
          if (current.month) {
            const month = months.get(current.month) ?? counts();
            add(month, file);
            months.set(current.month, month);
          }
        }
      }
    }
  }
  output.months = [...months].sort(([a], [b]) => b.localeCompare(a)).map(([month, values]) => ({ month, ...values }));
  return { ...output, status: output.readErrors || output.mountsSkipped ? "partial" : "ok" };
}

export async function readSessionStorage(options: { home?: string; platform?: string } = {}): Promise<SessionStorageReport> {
  const home = await realpath(options.home ?? homedir()).catch(() => resolve(options.home ?? homedir()));
  const platform = options.platform ?? process.platform;
  const snapshot: SessionStorageReport["providers"][number][] = [];
  const hardLinks = new Set<string>();
  for (const provider of ["antigravity", "claude", "codex"] as const) {
    const totals = counts();
    const groups: SessionStorageGroup[] = [];
    for (const target of targets[provider] as readonly Target[]) {
      if (target.macOnly && platform !== "darwin") continue;
      const result = await measureTarget(home, target, hardLinks);
      groups.push(result);
      add(totals, result);
    }
    snapshot.push({ provider, groups, ...totals });
  }
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), providers: snapshot };
}
