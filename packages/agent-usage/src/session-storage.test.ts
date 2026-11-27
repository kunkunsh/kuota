// Exercises the local inventory boundary with a disposable home.
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { readSessionStorage } from "./session-storage.js";

test("reports Codex session months and worktrees, without following symlinks or double counting hard-link blocks", async () => {
  const home = await mkdtemp(join(tmpdir(), "kuota-storage-"));
  try {
    const session = join(home, ".codex", "sessions", "2026", "11", "27", "trace.jsonl");
    const worktree = join(home, ".codex", "worktrees", "tree");
    await mkdir(dirname(session), { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(session, "x".repeat(4096));
    await link(session, join(worktree, "hard-link"));
    await symlink(dirname(session), join(worktree, "symlink-directory"));
    await symlink(session, join(worktree, "symlink-file"));
    const report = await readSessionStorage({ home, platform: "darwin" });
    const codex = report.providers.find((provider) => provider.provider === "codex");
    const sessions = codex?.groups.find((group) => group.id === "codex-sessions");
    const trees = codex?.groups.find((group) => group.id === "codex-worktrees");
    expect(sessions?.months[0]).toMatchObject({ month: "2026-11", files: 1, logicalBytes: 4096 });
    expect(trees).toMatchObject({ category: "workspace", files: 1, symlinksSkipped: 2, allocatedBytes: 0 });
    expect(codex?.files).toBe(2);
    expect(JSON.stringify(report)).not.toContain(home);
    expect(await readSessionStorage({ home: join(home, "missing"), platform: "darwin" })).toMatchObject({
      providers: expect.arrayContaining([expect.objectContaining({ files: 0 })]),
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("measures explicitly linked targets without exposing destinations or following linked ancestors", async () => {
  const home = await mkdtemp(join(tmpdir(), "kuota-storage-linked-"));
  try {
    const destination = join(home, "private-location");
    await mkdir(destination);
    await mkdir(join(home, ".codex"));
    await writeFile(join(destination, "file"), "1234");
    await mkdir(join(destination, "projects"));
    await writeFile(join(destination, "projects", "ignored"), "private");
    await symlink(destination, join(home, ".codex", "worktrees"));
    await symlink(destination, join(home, ".claude"));
    await symlink(home, join(home, ".codex", "packages"));
    const report = await readSessionStorage({ home });
    const groups = report.providers.flatMap((provider) => provider.groups);
    expect(groups.find((group) => group.id === "codex-worktrees")).toMatchObject({
      status: "ok", rootSymlink: true, files: 2, logicalBytes: 11,
    });
    expect(groups.find((group) => group.id === "claude-projects")).toMatchObject({
      status: "skipped", rootSymlink: false, files: 0, symlinksSkipped: 1,
    });
    expect(groups.find((group) => group.id === "codex-packages")).toMatchObject({
      status: "skipped", rootSymlink: true, files: 0,
    });
    expect(JSON.stringify(report)).not.toContain(destination);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
