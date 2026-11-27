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
