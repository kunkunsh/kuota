// Composes the local journal and transcript readers for the CLI, file report and Web App.
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readLocalDurabilityInputs } from "@kuota/agent-usage";
import { buildDurabilityReport, decodeDurabilityInsights, durabilityRangeStart, quotaSampleFromHistory, type DurabilityRange } from "@kuota/core";
import { defaultHistoryDirectory } from "@kuota/history";
import { queryHistory } from "./history-service.js";

const MAX_INSIGHTS_BYTES = 256 * 1024;

export async function loadDurability(days: DurabilityRange, options: {
  directory?: string;
  homeDirectory?: string;
  now?: Date;
} = {}) {
  const now = options.now ?? new Date();
  const from = durabilityRangeStart(days, now);
  const directory = options.directory ?? defaultHistoryDirectory();
  const [local, history, device] = await Promise.all([
    readLocalDurabilityInputs({ homeDirectory: options.homeDirectory ?? homedir(), from, now }),
    queryHistory({ directory, from: from.toISOString(), to: now.toISOString() }),
    readFile(join(directory, "device-id"), "utf8").catch(() => ""),
  ]);
  const localDevice = device.trim();
  for (const event of history.events) {
    // Alternate transcript roots cannot establish the identity of the default journal account.
    const unverifiedScope = !/^[a-f0-9-]{36}$/i.test(localDevice) ||
      (event.provider === "claude" && Boolean(process.env.CLAUDE_CONFIG_DIR?.trim() || process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim())) ||
      (event.provider === "codex" && Boolean(process.env.CODEX_HOME?.trim()));
    const sample = quotaSampleFromHistory(event, localDevice || undefined, unverifiedScope);
    if (sample) local.quota.push(sample);
  }
  return buildDurabilityReport({
    days, now, turns: local.turns, quota: local.quota,
    coverage: local.coverage, invalidHistoryLines: history.invalidLines,
  });
}

export function defaultInsightsPath(directory = defaultHistoryDirectory()): string {
  return join(directory, "..", "ai-insights.json");
}

export async function loadDurabilityInsights(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_INSIGHTS_BYTES) return { insights: null, state: "invalid" as const };
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length);
      if (bytesRead !== stat.size) return { insights: null, state: "invalid" as const };
      const insights = decodeDurabilityInsights(JSON.parse(buffer.toString("utf8", 0, bytesRead)));
      return { insights, state: insights ? "loaded" as const : "invalid" as const };
    } finally {
      await file.close();
    }
  } catch (error) {
    const missing = typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
    return { insights: null, state: missing ? "missing" as const : "invalid" as const };
  }
}
