// Reads token and quota metadata from local transcripts without persisting conversation content.
import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  DURABILITY_PROVIDERS,
  type ClaudeResetNotice,
  type DurabilitySource,
  type DurabilityCoverage,
  type DurabilityProvider,
  type DurabilityQuotaSample,
  type DurabilityTurn,
} from "@kuota/core";
import {
  decodeCachedFile, packQuota, packTurns, readDurabilityCache, unpackQuota, unpackTurn, writeDurabilityCache,
  type CachedDurabilityFile,
} from "./durability-cache.js";
import { emptyJsonlCursor, readAppendedJsonl } from "./jsonl-reader.js";
import { discoverAgentUsagePaths } from "./paths.js";
import { mergeClaudeHistoryTurn, readClaudeHistoryTurn, readClaudeResetNotice } from "./readers/claude-history.js";
import { readCodexValue } from "./readers/codex.js";
import { countField, hashOpaque, jsonObject, modelIdentifier, nestedObject } from "./readers/common.js";
import { emptyAgentUsageParserState, type AgentUsageParserStateV1 } from "./store.js";

function timestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function readAntigravityResponse(value: unknown): DurabilityTurn | null {
  const row = jsonObject(value);
  if (row?.type !== "PLANNER_RESPONSE") return null;
  const at = timestamp(row.created_at);
  const input = countField(row, "input_tokens", true);
  const cacheRead = countField(row, "cache_read_tokens", false);
  const output = countField(row, "output_tokens", true);
  if (!at || input === null || cacheRead === null || output === null) return null;
  return {
    provider: "antigravity", at, model: modelIdentifier(row.model, "unknown"),
    tokens: { input, cacheRead, output, cacheWrite: 0, reasoning: 0 },
  };
}

export function readCodexQuotaSamples(value: unknown): DurabilityQuotaSample[] {
  const row = jsonObject(value);
  const payload = jsonObject(row?.payload ?? row?.event);
  const at = timestamp(row?.timestamp ?? payload?.timestamp);
  if (!at || payload?.type !== "token_count") return [];
  const info = nestedObject(payload, "info");
  const limits = jsonObject(payload.rate_limits ?? info?.rate_limits);
  if (!limits) return [];

  const limitId = modelIdentifier(limits.limit_id, "codex");
  return ["primary", "secondary"].flatMap((slot): DurabilityQuotaSample[] => {
    const window = nestedObject(limits, slot);
    if (!window) return [];
    const { used_percent: usedPercent, window_minutes: minutes, resets_at: reset } = window;
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) ||
        usedPercent < 0 || usedPercent > 100) return [];
    const durationMs = typeof minutes === "number" && Number.isSafeInteger(minutes) &&
      minutes > 0 && minutes <= 31 * 24 * 60 ? minutes * 60_000 : null;
    const seconds = typeof reset === "number" && Number.isFinite(reset) && reset > 0 &&
      reset <= 8_640_000_000_000 ? new Date(reset * 1000).toISOString() : timestamp(reset);
    const cadence = minutes === 10080 ? "weekly" : minutes === 300 ? "5h"
      : durationMs !== null ? `${minutes}m` : slot;
    return [{
      provider: "codex", source: "codex-session", scope: null, epochId: null,
      windowId: limitId === "codex" ? cadence : `${limitId}.${cadence}`,
      at, usedPercent, resetAt: seconds, startAt: null, durationMs, semantics: "fixed",
    }];
  });
}

type TranscriptFile = { path: string; info: Stats };

async function listFiles(
  root: string,
  provider: DurabilityProvider,
  coverage: DurabilityCoverage,
): Promise<TranscriptFile[]> {
  const pending = [root];
  const files: TranscriptFile[] = [];
  async function add(path: string) {
    try {
      const info = await lstat(path);
      if (info.isFile()) files.push({ path, info });
    } catch (error) {
      if (provider !== "antigravity" || jsonObject(error)?.code !== "ENOENT") coverage.readFailures += 1;
    }
  }
  while (pending.length > 0) {
    const directory = pending.pop()!;
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (provider === "antigravity" && entry.isDirectory()) {
          await add(join(path, ".system_generated", "logs", "transcript.jsonl"));
        } else if (entry.isDirectory()) {
          pending.push(path);
        } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          await add(path);
        }
      }
    } catch (error) {
      if (directory !== root || jsonObject(error)?.code !== "ENOENT") coverage.readFailures += 1;
    }
  }
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

const NOTICE_LOOKBACK_MS = 7 * 86_400_000;
const relevantRecord = {
  claude: /"(?:usage|isApiErrorMessage)"|\\u00/,
  codex: /"(?:session_meta|turn_context|model_context|token_usage_record|token_count|rate_limits)"|\\u00/,
  antigravity: /"PLANNER_RESPONSE"|\\u00/,
};

async function readTranscript(
  provider: DurabilityProvider,
  { path, info }: TranscriptFile,
  key: string,
  now: Date,
  cached: CachedDurabilityFile | undefined,
): Promise<CachedDurabilityFile> {
  const identity = `${info.dev}:${info.ino}`;
  const sameFile = cached?.cursor.identity === identity;
  if (sameFile && cached.size === info.size && cached.modifiedMs === info.mtimeMs) return cached;

  // A same-size rewrite is a replacement even if a quick boundary fingerprint happens to match.
  const previous = sameFile && cached.size < info.size ? cached : undefined;
  const antiSession = provider === "antigravity" ? hashOpaque(basename(dirname(dirname(dirname(path))))) : key;
  const initialState: AgentUsageParserStateV1 = { ...emptyAgentUsageParserState(), sessionKey: key };
  let state = { ...initialState, ...previous?.codexState };
  const restore = (records: CachedDurabilityFile["exactTurns"]): Map<string, DurabilityTurn> =>
    new Map(records.map((record) => [record[0], unpackTurn(provider, previous?.names ?? [], record)]));
  const exactTurns = restore(previous?.exactTurns ?? []);
  const cumulativeTurns = restore(previous?.cumulativeTurns ?? []);
  let quota = [...(previous?.quota ?? [])];
  let notices = [...(previous?.notices ?? [])];
  let invalidLines = previous?.invalidLines ?? 0;
  const result = await readAppendedJsonl(path, previous?.cursor ?? emptyJsonlCursor(), (value) => {
    const row = jsonObject(value);
    if (provider === "antigravity") {
      const turn = readAntigravityResponse(value);
      if (turn) {
        const id = hashOpaque(JSON.stringify([antiSession, row?.step_index ?? null, turn.at, turn.model, turn.tokens]));
        exactTurns.set(id, { ...turn, sessionKey: antiSession });
      } else if (row?.type === "PLANNER_RESPONSE") invalidLines += 1;
      return;
    }
    const payload = jsonObject(row?.payload ?? row?.event);
    const at = timestamp(row?.timestamp ?? payload?.timestamp);
    if (provider === "claude") {
      if (!row || !at) return;
      if (row.isApiErrorMessage === true) {
        const notice = readClaudeResetNotice(row, at);
        if (notice) notices.push(notice);
      }
      const usage = readClaudeHistoryTurn(row, at, key);
      if (usage) exactTurns.set(usage.key, mergeClaudeHistoryTurn(exactTurns.get(usage.key), usage.turn));
      return;
    }
    if (at && payload?.type === "token_count" && (payload.rate_limits ?? jsonObject(payload.info)?.rate_limits)) {
      quota.push(...readCodexQuotaSamples(value).map(packQuota));
    }
    if (!at && row?.type !== "session_meta" && row?.type !== "turn_context" && row?.type !== "model_context") return;
    const cumulative = payload?.type === "token_count";
    const parsed = readCodexValue(value, cumulative ? { ...state, sawUsageRecords: false } : state, now,
      { trackUsageIds: false });
    state = { ...parsed.state, sessionKey: parsed.state.sessionKey ?? key };
    if (!at) return;
    invalidLines += parsed.invalidRecords;
    for (const record of parsed.records) {
      const target = cumulative ? cumulativeTurns : exactTurns;
      // Forks can replay the same cumulative events with a new session ID.
      const id = cumulative ? hashOpaque(JSON.stringify([at, state.previousTotals])) : record.id;
      if (!target.has(id)) target.set(id, {
        provider, at, model: record.model, tokens: record.tokens, sessionKey: state.sessionKey ?? key,
      });
    }
  }, {
    includeLine: (line) => relevantRecord[provider].test(line),
    onRestart: () => {
      state = initialState;
      exactTurns.clear();
      cumulativeTurns.clear();
      quota = [];
      notices = [];
      invalidLines = 0;
    },
  });
  if (result.cursor.identity !== identity) throw new Error("Transcript changed during read");
  const { sessionKey, rootSessionKey, model, previousTotals } = state;
  const codexState = provider === "codex" ? { sessionKey, rootSessionKey, model, previousTotals } : null;
  return {
    key, size: info.size, modifiedMs: info.mtimeMs, cursor: result.cursor, codexState,
    ...packTurns(exactTurns, cumulativeTurns), quota, notices,
    invalidLines: invalidLines + result.invalidLines,
  };
}

/** Incrementally reads local counters. Cached metadata is independent of the report lookback. */
export async function readLocalDurabilityInputs(options: {
  homeDirectory: string;
  from: Date;
  now: Date;
  environment?: Readonly<Record<string, string | undefined>>;
  cacheDirectory?: string | null;
}): Promise<{ turns: DurabilityTurn[]; quota: DurabilityQuotaSample[]; coverage: DurabilityCoverage[]; resetNotices: ClaudeResetNotice[]; sources: DurabilitySource[] }> {
  const { homeDirectory, from, now } = options;
  const paths = discoverAgentUsagePaths(homeDirectory, options.environment);
  const roots = {
    codex: paths.codexSessionDirectories,
    claude: [paths.claudeProjectsDirectory],
    antigravity: ["antigravity-cli", "antigravity"].map((name) => join(homeDirectory, ".gemini", name, "brain")),
  };
  const platformData = process.platform === "darwin" ? join(homeDirectory, "Library", "Application Support")
    : (options.environment ?? process.env).XDG_DATA_HOME ?? join(homeDirectory, ".local", "share");
  const cacheDirectory = options.cacheDirectory === undefined ? join(platformData, "kuota", "cache") : options.cacheDirectory;
  const fromIso = from.toISOString();
  const toIso = now.toISOString();
  const inRange = (at: string) => at >= fromIso && at <= toIso;
  const results = await Promise.all(DURABILITY_PROVIDERS.map(async (provider) => {
    const coverage: DurabilityCoverage = { provider, filesScanned: 0, readFailures: 0, invalidLines: 0, mixedCodexFiles: 0 };
    const quota: DurabilityQuotaSample[] = [];
    const directQuota = new Set<string>();
    const turns = new Map<string, DurabilityTurn>();
    const notices = new Map<string, ClaudeResetNotice>();
    const sources: DurabilitySource[] = [];
    const cachePath = cacheDirectory === null ? null : join(cacheDirectory, `durability-${provider}.jsonl`);
    const cachedFiles = await readDurabilityCache(cachePath);
    const seenFiles = new Set<string>();
    let cacheChanged = false;
    for (const root of roots[provider]) {
      const rootStart = { ...coverage };
      const files = await listFiles(root, provider, coverage);
      const minMtime = from.getTime() - (provider === "claude" ? NOTICE_LOOKBACK_MS : 0);
      const rootTurnKeys = new Set<string>();
      const rootQuotaStart = quota.length;
      const archived = provider === "codex" && root !== roots.codex[0];
      for (const file of files) {
        const key = hashOpaque(`${provider}:${file.path}`);
        seenFiles.add(key);
        if (file.info.mtimeMs < minMtime) continue;
        const previous = decodeCachedFile(cachedFiles.get(key));
        try {
          const entry = await readTranscript(provider, file, key, now, previous);
          if (cachePath !== null && entry !== previous) {
            cachedFiles.set(key, entry);
            cacheChanged = true;
          }
          coverage.invalidLines += entry.invalidLines;
          coverage.filesScanned += 1;
          // A file's exact and cumulative entries can describe the same response.
          const cumulative = entry.cumulativeTurns.some((row) => row[1] <= toIso);
          if (cumulative && entry.exactTurns.length > 0) coverage.mixedCodexFiles += 1;
          for (const row of (cumulative ? entry.cumulativeTurns : entry.exactTurns)) {
            const [id, at] = row;
            if (!inRange(at)) continue;
            rootTurnKeys.add(id);
            const existing = turns.get(id);
            if (provider === "claude") turns.set(id, mergeClaudeHistoryTurn(existing, unpackTurn(provider, entry.names, row)));
            else if (!existing) turns.set(id, unpackTurn(provider, entry.names, row));
          }
          for (const notice of entry.notices) {
            if (notice.at <= toIso && (inRange(notice.at) || inRange(notice.resetAt))) {
              notices.set(JSON.stringify(notice), notice);
            }
          }
          for (const row of entry.quota) {
            if (!inRange(row[0])) continue;
            const sample = unpackQuota(row);
            const sampleKey = JSON.stringify([sample.at, sample.windowId, sample.durationMs, sample.resetAt, sample.usedPercent]);
            if (directQuota.has(sampleKey)) continue;
            if (!archived) directQuota.add(sampleKey);
            quota.push(archived ? { ...sample, source: "codex-archive", unverifiedScope: true } : sample);
          }
        } catch {
          coverage.readFailures += 1;
        }
      }
      const path = provider === "antigravity" ? join(root, "*", ".system_generated", "logs", "transcript.jsonl")
        : join(root, "**", "*.jsonl");
      const source = {
        provider, path, filesScanned: coverage.filesScanned - rootStart.filesScanned,
        readFailures: coverage.readFailures - rootStart.readFailures,
      };
      const latest = (rows: Iterable<{ at: string } | undefined>) => {
        let at: string | null = null;
        for (const row of rows) if (row && (at === null || row.at > at)) at = row.at;
        return at;
      };
      sources.push({ ...source, kind: "tokens", sampleCount: rootTurnKeys.size,
        latestObservationAt: latest([...rootTurnKeys].map((key) => turns.get(key))),
        method: provider === "claude" ? "Assistant usage, deduped across project and subagent files by message ID"
          : provider === "codex" ? "Token counters per response or cumulative deltas per transcript"
          : "Planner response token counters",
      });
      if (provider === "codex") {
        const rows = quota.slice(rootQuotaStart);
        sources.push({ ...source, kind: "quota", sampleCount: rows.length, latestObservationAt: latest(rows),
          method: archived ? "Archived rate_limits, account scope unverified" : "Transcript rate_limits snapshots" });
      }
      if (provider === "claude") sources.push({ ...source, kind: "reset-notices", sampleCount: notices.size,
        latestObservationAt: latest(notices.values()), method: "API rate-limit notices with explicit time zone" });
    }
    if (cachePath !== null) {
      if (coverage.readFailures === 0) {
        for (const key of cachedFiles.keys()) if (!seenFiles.has(key)) {
          cachedFiles.delete(key);
          cacheChanged = true;
        }
      }
      if (cacheChanged) await writeDurabilityCache(cachePath, cachedFiles);
    }
    return { turns: [...turns.values()], quota, coverage, notices: [...notices.values()], sources };
  }));
  return {
    turns: results.flatMap((result) => result.turns),
    quota: results.flatMap((result) => result.quota),
    coverage: results.map((result) => result.coverage),
    resetNotices: results.flatMap((result) => result.notices),
    sources: results.flatMap((result) => result.sources),
  };
}
