import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function withJournalLock<T>(directory: string, run: () => Promise<T>, options: {
  lockStaleMs?: number; lockTimeoutMs?: number;
} = {}): Promise<T> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, ".lock");
  const deadline = Date.now() + (options.lockTimeoutMs ?? 15_000);
  for (;;) {
    let handle;
    try {
      handle = await open(lock, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > (options.lockStaleMs ?? 30_000)) {
        const pid = Number(await readFile(lock, "utf8").catch(() => ""));
        let abandoned = !Number.isSafeInteger(pid) || pid <= 0;
        if (!abandoned) {
          try { process.kill(pid, 0); }
          catch (error) { abandoned = (error as NodeJS.ErrnoException).code === "ESRCH"; }
        }
        if (abandoned) {
          const current = await stat(lock).catch(() => null);
          if (current?.ino === info.ino && current.dev === info.dev) await rm(lock, { force: true });
        }
      }
      if (Date.now() >= deadline) throw new Error("JOURNAL_LOCK_TIMEOUT");
      await delay(10);
      continue;
    }
    try {
      try { await handle.writeFile(String(process.pid)); }
      finally { await handle.close(); }
      return await run();
    } finally {
      await rm(lock, { force: true });
    }
  }
}

export async function appendJsonl(path: string, payload: string, fsync = true): Promise<void> {
  const handle = await open(path, "a+", 0o600);
  try {
    const { size } = await handle.stat();
    const last = Buffer.alloc(1);
    if (size > 0) await handle.read(last, 0, 1, size - 1);
    // Leave a malformed tail intact, but keep it separate from the next valid row.
    await handle.appendFile((size > 0 && last[0] !== 0x0a ? "\n" : "") + payload);
    if (fsync) await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readJournalText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}
