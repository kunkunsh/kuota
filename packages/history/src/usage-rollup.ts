import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DURABILITY_PROVIDERS, type AgentTokens, type DurabilityProvider, type DurabilityTurn } from "@kuota/core";
import { readJournalText, withJournalLock } from "./jsonl-write.js";

interface HourlyUsageRow extends AgentTokens {
  deviceId: string;
  hour: string;
  scanThrough: string | null;
  provider: DurabilityProvider;
  pool: string;
  model: string;
}

const HOUR = 3_600_000;
const isoHour = (date: string) => date.slice(0, 13) + ":00:00.000Z";
const key = (row: Pick<HourlyUsageRow, "hour" | "provider" | "pool" | "model">) =>
  JSON.stringify([row.hour, row.provider, row.pool, row.model]);

function usePools(provider: DurabilityProvider, model: string): string[] {
  if (provider === "codex") return ["weekly"];
  if (provider === "claude") {
    const tier = /(?:^|[-.])(opus|sonnet|fable)(?:[-.]|$)/i.exec(model)?.[1]?.toLowerCase();
    return tier ? ["weekly.all", `weekly.${tier}`] : ["weekly.all"];
  }
  if (/^gemini[-.]/i.test(model)) return ["gemini.weekly"];
  return /^(?:claude|gpt)[-.]/i.test(model) ? ["claude-gpt.weekly"] : [];
}

const validCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function readRow(line: string, deviceId: string, month: string): HourlyUsageRow {
  const value: unknown = JSON.parse(line);
  if (typeof value !== "object" || value === null) throw new Error("INVALID_USAGE_ROLLUP_ROW");
  const {
    deviceId: id, hour, scanThrough, provider, pool, model, input, cacheRead, cacheWrite, output, reasoning,
  } = value as Record<string, unknown>;
  const knownProvider = DURABILITY_PROVIDERS.find((candidate) => candidate === provider);
  if (id !== deviceId || typeof hour !== "string" || !hour.startsWith(month + "-") ||
      !/^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$/.test(hour) || !Number.isFinite(Date.parse(hour)) ||
      (scanThrough != null && (typeof scanThrough !== "string" || !Number.isFinite(Date.parse(scanThrough)))) ||
      !knownProvider || typeof model !== "string" || model.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(model) ||
      typeof pool !== "string" || !usePools(knownProvider, model).includes(pool) ||
      !validCount(input) || !validCount(cacheRead) || !validCount(cacheWrite) || !validCount(output) || !validCount(reasoning)) {
    throw new Error("INVALID_USAGE_ROLLUP_ROW");
  }
  return { deviceId, hour, scanThrough: scanThrough == null ? null : new Date(scanThrough).toISOString(),
    provider: knownProvider, pool, model, input, cacheRead, cacheWrite, output, reasoning };
}

/** Publishes only complete-hour counters under this device's directory. No session keys or filenames leave this device. */
export async function writeUsageRollup(root: string, deviceId: string, turns: readonly DurabilityTurn[], range: {
  from: string; to: string;
}, requireAccess?: () => void): Promise<number> {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(deviceId)) {
    throw new Error("INVALID_LEDGER_DEVICE");
  }
  const directory = join(root, deviceId);
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new Error("INVALID_USAGE_ROLLUP_RANGE");
  const scanThrough = new Date(to).toISOString();
  const firstCompleteHour = new Date(Math.ceil(from / HOUR) * HOUR).toISOString();
  const endCompleteHour = new Date(Math.floor(to / HOUR) * HOUR).toISOString();
  const months = new Map<string, Map<string, HourlyUsageRow>>();
  for (const { provider, at, model, tokens } of turns) {
    const hour = isoHour(at);
    if (hour < firstCompleteHour || hour >= endCompleteHour) continue;
    const month = hour.slice(0, 7);
    const rows = months.get(month) ?? new Map<string, HourlyUsageRow>();
    months.set(month, rows);
    for (const pool of usePools(provider, model)) {
      const rowKey = key({ hour, provider, pool, model });
      const previous = rows.get(rowKey);
      rows.set(rowKey, {
        deviceId, hour, scanThrough, provider, pool, model,
        input: (previous?.input ?? 0) + tokens.input,
        cacheRead: (previous?.cacheRead ?? 0) + tokens.cacheRead,
        cacheWrite: (previous?.cacheWrite ?? 0) + tokens.cacheWrite,
        output: (previous?.output ?? 0) + tokens.output,
        reasoning: (previous?.reasoning ?? 0) + tokens.reasoning,
      });
    }
  }
  if (months.size === 0) return 0;
  return withJournalLock(directory, async () => {
    requireAccess?.();
    let written = 0;
    for (const [month, rows] of months) {
      const path = join(directory, `usage-rollup-${month}.jsonl`);
      const previous = await readJournalText(path);
      // Local transcript rotation may remove an hour or model from the scan. Keep published rows without a replacement.
      for (const line of previous.trimEnd().split("\n")) {
        if (!line) continue;
        const row = readRow(line, deviceId, month);
        const rowKey = key(row);
        const replacement = rows.get(rowKey);
        // The watermark lives in the row, so the timestamp and counters become visible atomically.
        if (!replacement || (row.scanThrough !== null && row.scanThrough >= scanThrough)) rows.set(rowKey, row);
      }
      const next = [...rows.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([, row]) => JSON.stringify(row) + "\n").join("");
      if (next === previous) continue;
      const temporary = path + "." + randomUUID() + ".tmp";
      try {
        requireAccess?.();
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(next);
          await file.sync();
        } finally {
          await file.close();
        }
        requireAccess?.();
        await rename(temporary, path);
        written += 1;
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return written;
  });
}
