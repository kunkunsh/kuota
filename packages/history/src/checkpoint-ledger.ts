import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Either } from "effect";
import { decodeCapacityCheckpoint, type CapacityCheckpoint } from "@kuota/core";
import { appendJsonl, readJournalText, withJournalLock } from "./jsonl-write.js";
import { defaultHistoryDirectory } from "./local-jsonl.js";

const scheduledSlot = (row: CapacityCheckpoint) => row.trigger === "12h_scheduled" || row.trigger === "catch_up"
  ? JSON.stringify([row.deviceId, row.provider, row.pool, row.accountScope, row.slot]) : null;

export function createCheckpointLedger(directory = defaultHistoryDirectory()) {
  const path = join(directory, "capacity-checkpoints.jsonl");

  async function scan() {
    const rows = new Map<string, CapacityCheckpoint>();
    let invalidLines = 0;
    for (const line of (await readJournalText(path)).split("\n")) {
      if (line.trim() === "") continue;
      try {
        const decoded = decodeCapacityCheckpoint(JSON.parse(line));
        if (Either.isLeft(decoded)) invalidLines++;
        else if (!rows.has(decoded.right.checkpointId)) rows.set(decoded.right.checkpointId, decoded.right);
      } catch {
        invalidLines++;
      }
    }
    return { rows, invalidLines };
  }

  return {
    path,
    async read(since?: string) {
      const { rows, invalidLines } = await scan();
      const superseded = new Set([...rows.values()].flatMap((row) => row.supersedes ?? []));
      const cutoff = since ? Date.parse(since) : -Infinity;
      const checkpoints = [...rows.values()].filter((row) =>
        !superseded.has(row.checkpointId) && Date.parse(row.checkpointAt) >= cutoff);
      checkpoints.sort((a, b) => Date.parse(a.checkpointAt) - Date.parse(b.checkpointAt));
      return { checkpoints, invalidLines };
    },
    async append(rows: readonly CapacityCheckpoint[], requireAccess?: () => void) {
      if (rows.some((row) => Either.isLeft(decodeCapacityCheckpoint(row)))) {
        throw new Error("INVALID_CAPACITY_CHECKPOINT");
      }
      if (rows.length === 0) return { written: 0, duplicates: 0, checkpoints: [] };
      return withJournalLock(directory, async () => {
        requireAccess?.();
        const { rows: known } = await scan();
        const superseded = new Set([...known.values()].flatMap((row) => row.supersedes ?? []));
        const scheduled = new Set([...known.values()].flatMap((row) => {
          const slot = scheduledSlot(row);
          return slot !== null && !superseded.has(row.checkpointId) ? [slot] : [];
        }));
        const checkpoints: CapacityCheckpoint[] = [];
        for (const row of rows) {
          if (known.has(row.checkpointId)) continue;
          const slot = scheduledSlot(row);
          if (slot !== null && scheduled.has(slot) && !row.supersedes) continue;
          if (row.supersedes && !known.has(row.supersedes)) throw new Error("UNKNOWN_SUPERSEDED_CHECKPOINT");
          if (slot !== null) scheduled.add(slot);
          known.set(row.checkpointId, row);
          checkpoints.push(row);
        }
        requireAccess?.();
        if (checkpoints.length) await appendJsonl(path, checkpoints.map((row) => JSON.stringify(row) + "\n").join(""));
        return { written: checkpoints.length, duplicates: rows.length - checkpoints.length, checkpoints };
      });
    },
  };
}

const DEVICE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export async function localJournalDeviceId(directory = defaultHistoryDirectory()): Promise<string> {
  const path = join(directory, "device-id");
  const existing = (await readJournalText(path)).trim();
  if (DEVICE_ID.test(existing)) return existing;
  return withJournalLock(directory, async () => {
    const current = (await readJournalText(path)).trim();
    if (DEVICE_ID.test(current)) return current;
    const id = randomUUID();
    await writeFile(path, id, { mode: 0o600 });
    return id;
  });
}
