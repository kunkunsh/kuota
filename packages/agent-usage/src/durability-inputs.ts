// Reads token and quota metadata from local transcripts without persisting conversation content.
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
import { emptyJsonlCursor, readAppendedJsonl } from "./jsonl-reader.js";
import { discoverAgentUsagePaths } from "./paths.js";
import { mergeClaudeHistoryTurn, readClaudeHistoryTurn, readClaudeResetNotice } from "./readers/claude-history.js";
import { readCodexValue } from "./readers/codex.js";
import { countField, hashOpaque, jsonObject, modelIdentifier, nestedObject } from "./readers/common.js";
import { emptyAgentUsageParserState } from "./store.js";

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

async function listFiles(
  root: string,
  provider: DurabilityProvider,
  from: number,
  coverage: DurabilityCoverage,
): Promise<string[]> {
  const pending = [root];
  const files: string[] = [];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (provider === "antigravity" && entry.isDirectory()) {
          const transcript = join(path, ".system_generated", "logs", "transcript.jsonl");
          const stat = await lstat(transcript).catch((error: unknown) => {
            if (jsonObject(error)?.code !== "ENOENT") coverage.readFailures += 1;
            return null;
          });
          if (stat?.isFile() && stat.mtimeMs >= from) files.push(transcript);
        } else if (entry.isDirectory()) {
          pending.push(path);
        } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          const stat = await lstat(path).catch(() => null);
          if (stat === null) coverage.readFailures += 1;
          else if (stat.mtimeMs >= from) files.push(path);
        }
      }
    } catch (error) {
      if (directory !== root || jsonObject(error)?.code !== "ENOENT") coverage.readFailures += 1;
    }
  }
  return files.sort();
}

function codexEventType(value: unknown): unknown {
  const row = jsonObject(value);
  return jsonObject(row?.payload ?? row?.event)?.type;
}

/** Scans only recently modified files. Reads each from the start to retain cumulative counter context. */
export async function readLocalDurabilityInputs(options: {
  homeDirectory: string;
  from: Date;
  now: Date;
  environment?: Readonly<Record<string, string | undefined>>;
}): Promise<{ turns: DurabilityTurn[]; quota: DurabilityQuotaSample[]; coverage: DurabilityCoverage[]; resetNotices: ClaudeResetNotice[]; sources: DurabilitySource[] }> {
  const { homeDirectory, from, now } = options;
  const paths = discoverAgentUsagePaths(homeDirectory, options.environment);
  const roots = {
    codex: paths.codexSessionDirectories,
    claude: [paths.claudeProjectsDirectory],
    antigravity: ["antigravity-cli", "antigravity"].map((name) => join(homeDirectory, ".gemini", name, "brain")),
  };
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
    for (const root of roots[provider]) {
      const rootStart = { ...coverage };
      const files = await listFiles(root, provider, from.getTime(), coverage);
      const rootTurnKeys = new Set<string>();
      const rootQuotaStart = quota.length;
      const archived = provider === "codex" && root !== roots.codex[0];
      for (const file of files) {
        const fileTurns = new Map<string, DurabilityTurn>();
        const cumulativeTurns = new Map<string, DurabilityTurn>();
        const fileQuota: DurabilityQuotaSample[] = [];
        const fileNotices: ClaudeResetNotice[] = [];
        const session = hashOpaque(`${provider}:${file}`);
        const antiSession = basename(dirname(dirname(dirname(file))));
        let state = { ...emptyAgentUsageParserState(), sessionKey: session };
        let sawCumulative = false;
        try {
          const result = await readAppendedJsonl(file, emptyJsonlCursor(), (value) => {
            const row = jsonObject(value);
            if (provider === "antigravity") {
              const turn = readAntigravityResponse(value);
              if (turn && inRange(turn.at)) {
                const key = JSON.stringify([antiSession, row?.step_index ?? null, turn.at, turn.model, turn.tokens]);
                fileTurns.set(key, { ...turn, sessionKey: hashOpaque(antiSession) });
              } else if (!turn && row?.type === "PLANNER_RESPONSE") coverage.invalidLines += 1;
              return;
            }
            const at = timestamp(row?.timestamp ?? jsonObject(row?.payload ?? row?.event)?.timestamp);
            if (provider === "claude") {
              if (!row || !at || !inRange(at)) return;
              if (row.isApiErrorMessage === true) {
                const notice = readClaudeResetNotice(row, at);
                if (notice) fileNotices.push(notice);
              }
              const usage = readClaudeHistoryTurn(row, at, session);
              if (usage) fileTurns.set(usage.key, mergeClaudeHistoryTurn(fileTurns.get(usage.key), usage.turn));
              return;
            }
            if (at && inRange(at)) {
              fileQuota.push(...readCodexQuotaSamples(value));
            }
            // Reject missing timestamps for usage. Metadata still establishes session and model context.
            if (!at && row?.type !== "session_meta" && row?.type !== "turn_context" &&
                row?.type !== "model_context") return;
            const cumulative = codexEventType(value) === "token_count";
            const parsed = readCodexValue(value, cumulative ? { ...state, sawUsageRecords: false } : state, now);
            state = { ...parsed.state, sessionKey: parsed.state.sessionKey ?? session };
            if (!at || at > toIso) return;
            if (cumulative && parsed.records.length > 0) sawCumulative = true;
            if (!inRange(at)) return;
            coverage.invalidLines += parsed.invalidRecords;
            for (const record of parsed.records) {
              const target = cumulative ? cumulativeTurns : fileTurns;
              target.set(record.id, { provider, at, model: record.model, tokens: record.tokens, sessionKey: state.sessionKey });
            }
          });
          coverage.invalidLines += result.invalidLines;
          if (result.restarted) {
            coverage.readFailures += 1;
            continue;
          }
          coverage.filesScanned += 1;
          // Choose one counter format for the file, including evidence before the lookback.
          // Exact and cumulative entries may describe the same response.
          if (sawCumulative && fileTurns.size > 0) coverage.mixedCodexFiles += 1;
          for (const [id, turn] of (sawCumulative ? cumulativeTurns : fileTurns)) {
            rootTurnKeys.add(id);
            turns.set(id, provider === "claude" ? mergeClaudeHistoryTurn(turns.get(id), turn) : turn);
          }
          for (const notice of fileNotices) notices.set(JSON.stringify(notice), notice);
          for (const sample of fileQuota) {
            const key = JSON.stringify([sample.at, sample.windowId, sample.durationMs, sample.resetAt, sample.usedPercent]);
            if (directQuota.has(key)) continue;
            if (!archived) directQuota.add(key);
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
        method: provider === "claude" ? "Assistant usage, deduped across project and subagent files by request + message ID"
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
