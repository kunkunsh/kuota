// Composes the local journal and transcript readers for the CLI, file report and Web App.
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import { readLocalDurabilityInputs } from "@kuota/agent-usage";
import { buildDurabilityReport, claudeDesktopQuota, decodeDurabilityInsights, durabilityRangeStart, quotaSampleFromHistory, type DurabilityInsights, type DurabilityProvider, type DurabilityRange, type DurabilitySource, type DurabilityTurn } from "@kuota/core";
import { defaultHistoryDirectory } from "@kuota/history";
import { queryHistory } from "./history-service.js";

const MAX_INSIGHTS_BYTES = 256 * 1024;
const MAX_CLAUDE_HISTORY_BYTES = 16 * 1024 * 1024;

async function readBoundedJson(path: string, maxBytes: number): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Invalid local JSON file");
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("Local JSON changed while reading");
    const value: unknown = JSON.parse(buffer.toString("utf8", 0, offset));
    return value;
  } finally {
    await file.close();
  }
}

function latestAt(samples: readonly { at: string }[]) {
  return samples.reduce<string | null>((latest, row) => latest === null || row.at > latest ? row.at : latest, null);
}

function sourceDisplayPath(path: string, home: string): string {
  const pathFromHome = relative(home, path);
  return pathFromHome !== ".." && !pathFromHome.startsWith(`..${sep}`) && !isAbsolute(pathFromHome)
    ? `~/${pathFromHome}` : path;
}

export async function loadDurability(days: DurabilityRange, options: {
  directory?: string;
  homeDirectory?: string;
  now?: Date;
  onLocalTurns?: (turns: readonly DurabilityTurn[]) => void;
  insights?: DurabilityInsights | null;
  planTierOverrides?: Partial<Record<DurabilityProvider, string | number>>;
} = {}) {
  const now = options.now ?? new Date();
  const from = durabilityRangeStart(days, now);
  const directory = options.directory ?? defaultHistoryDirectory();
  const home = options.homeDirectory ?? homedir();
  const desktopPath = join(home, "Library", "Application Support", "Claude", "plan-usage-history.json");
  const insightsPromise = options.insights !== undefined
    ? Promise.resolve({ insights: options.insights })
    : loadDurabilityInsights(defaultInsightsPath(directory)).catch(() => ({ insights: null }));
  const [local, history, device, desktop, insightsRes] = await Promise.all([
    readLocalDurabilityInputs({ homeDirectory: home, from, now }),
    queryHistory({ directory, from: from.toISOString(), to: now.toISOString() }),
    readFile(join(directory, "device-id"), "utf8").catch(() => ""),
    readBoundedJson(desktopPath, MAX_CLAUDE_HISTORY_BYTES).then(
      (data) => ({ data, readFailures: 0, filesScanned: 1 }),
      (error: NodeJS.ErrnoException) => ({ data: null, readFailures: error.code === "ENOENT" ? 0 : 1, filesScanned: 0 }),
    ),
    insightsPromise,
  ]);
  options.onLocalTurns?.(local.turns);
  const localDevice = device.trim();
  const alternateClaude = Boolean(process.env.CLAUDE_CONFIG_DIR?.trim() || process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim());
  const providerClocks = alternateClaude || !localDevice ? [] : history.events.flatMap((event) =>
    event.provider === "claude" && event.accountScope === null && event.deviceId === localDevice &&
      event.source === "claude-oauth-usage" && event.kind === "quota_observed" && event.resetAt &&
      (event.state === "ok" || event.state === "partial")
      ? [{ at: event.observedAt, resetAt: event.resetAt, windowId: event.windowId }] : []);
  const desktopSamples = claudeDesktopQuota(desktop.data, alternateClaude ? [] : local.resetNotices, alternateClaude, providerClocks)
    .filter((sample) => sample.at <= now.toISOString());
  const fromIso = from.toISOString();
  const desktopInRange = desktopSamples.filter((sample) => sample.at >= fromIso);
  const desktopObservations = new Set(desktopInRange.map((sample) =>
    JSON.stringify([sample.windowId, sample.at, sample.usedPercent])));
  const journalSamples: typeof local.quota = [];
  for (const event of history.events) {
    if (event.provider === "claude" && localDevice !== "" && event.deviceId === localDevice &&
        event.accountScope === null && ["claude-desktop-history", "claude-local-storage"].includes(event.source) &&
        desktopObservations.has(JSON.stringify([event.windowId, new Date(event.observedAt).toISOString(), event.usedPercent]))) continue;
    // Alternate transcript roots cannot establish the identity of the default journal account.
    const unverifiedScope = !/^[a-f0-9-]{36}$/i.test(localDevice) ||
      (event.provider === "claude" && Boolean(process.env.CLAUDE_CONFIG_DIR?.trim() || process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim())) ||
      (event.provider === "codex" && Boolean(process.env.CODEX_HOME?.trim()));
    const sample = quotaSampleFromHistory(event, localDevice || undefined, unverifiedScope);
    if (sample) journalSamples.push(sample);
  }
  const sources: DurabilitySource[] = [...local.sources, {
    provider: "claude", kind: "quota", path: desktopPath,
    method: "Desktop samples (weekly, five-hour and extra usage), clocked by matching API resets, Code notices or prior boundaries",
    sampleCount: desktopInRange.length, latestObservationAt: latestAt(desktopSamples),
    filesScanned: desktop.filesScanned, readFailures: desktop.readFailures,
  }];
  for (const provider of ["codex", "claude", "antigravity"] as const) {
    const rows = journalSamples.filter((sample) => sample.provider === provider);
    sources.push({ provider, kind: "quota", path: join(directory, "events-*.jsonl"),
      method: "Validated quota journal snapshots and recorded window boundaries",
      sampleCount: rows.length, latestObservationAt: latestAt(rows) });
  }
  return buildDurabilityReport({
    days, now, turns: local.turns, quota: [...local.quota, ...journalSamples, ...desktopInRange],
    coverage: local.coverage, invalidHistoryLines: history.invalidLines,
    sources: sources.map((row) => ({ ...row, path: sourceDisplayPath(row.path, home) })),
    resetNotices: local.resetNotices,
    insights: insightsRes?.insights ?? null,
    planTierOverrides: options.planTierOverrides,
  });
}

export function defaultInsightsPath(directory = defaultHistoryDirectory()): string {
  return join(directory, "..", "ai-insights.json");
}

export async function loadDurabilityInsights(path: string) {
  try {
    const insights = decodeDurabilityInsights(await readBoundedJson(path, MAX_INSIGHTS_BYTES));
    return { insights, state: insights ? "loaded" as const : "invalid" as const };
  } catch (error) {
    const missing = typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
    return { insights: null, state: missing ? "missing" as const : "invalid" as const };
  }
}
