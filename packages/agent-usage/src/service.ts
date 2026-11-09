/**
 * Coordinates local agent log scans, retention, source isolation, and snapshots.
 * It is the only layer that commits provider cursors and normalized usage records.
 */
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Either, Schema } from "effect";
import {
  AGENT_PROVIDER_IDS,
  AgentUsageSnapshotV1Schema,
  summarizeAgentUsage,
  type AgentProviderId,
  type AgentSourceErrorCode,
  type AgentUsageRecord,
  type AgentUsageSnapshotV1,
  type AgentUsageSourceStatus,
} from "@kuota/core";
import {
  AgentJsonlReadError,
  emptyJsonlCursor,
  readAppendedJsonl,
  type JsonlFileCursor,
} from "./jsonl-reader.js";
import { discoverAgentUsagePaths } from "./paths.js";
import { priceAgentUsageRecord } from "./prices.js";
import { AgentOpenCodeSqliteError } from "./readers/sqlite.js";
import {
  createAgentUsageStore,
  AGENT_USAGE_RETENTION_DAYS,
  emptyAgentUsageArchive,
  emptyAgentUsageParserState,
  type AgentUsageArchiveV1,
  type AgentUsageCursorV1,
  type AgentUsageParserStateV1,
} from "./store.js";
import { readClaudeLine } from "./readers/claude.js";
import { readCodexLine } from "./readers/codex.js";
import { readCopilotLine } from "./readers/copilot.js";
import { readOpenCodeRows } from "./readers/opencode.js";

const MAX_SOURCE_FILES = 10_000;
const MAX_SOURCE_DIRECTORIES = 20_000;
const MAX_SOURCE_DEPTH = 8;
const MAX_COPILOT_DEPTH = 1;
const IDLE_CLOSE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

export interface AgentUsageServiceOptions {
  readonly homeDirectory: string;
  readonly dataDirectory: string;
  readonly now?: () => Date;
  readonly enabled: boolean;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

export interface AgentUsageService {
  read(): Promise<AgentUsageSnapshotV1>;
  clear(): Promise<void>;
}

interface FileDiscovery {
  readonly files: readonly string[];
  readonly rootsAvailable: boolean;
  readonly failures: number;
  readonly truncated: boolean;
}

interface ProviderScan {
  readonly status: AgentUsageSourceStatus;
  readonly records: readonly AgentUsageRecord[];
  readonly cursors: readonly AgentUsageCursorV1[];
}

type JsonlLineReader = (
  line: string,
  state: AgentUsageParserStateV1,
  now: Date,
) => {
  readonly state: AgentUsageParserStateV1;
  readonly records: readonly AgentUsageRecord[];
  readonly invalidRecords: number;
};

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function stableSourceKey(provider: AgentProviderId, path: string): string {
  return createHash("sha256").update(`${provider}\u0000${resolve(path)}`).digest("hex");
}

function sourceStatus(
  provider: AgentProviderId,
  state: AgentUsageSourceStatus["state"],
  checkedAt: string | null,
  error: AgentSourceErrorCode | null,
  invalidRecords = 0,
): AgentUsageSourceStatus {
  return { provider, state, checkedAt, errorCode: error, invalidRecords };
}

async function discoverFiles(
  roots: readonly string[],
  copilotEventsOnly: boolean,
): Promise<FileDiscovery> {
  const files: string[] = [];
  const pending: { readonly directory: string; readonly depth: number }[] = [];
  let rootsAvailable = false;
  let failures = 0;
  let truncated = false;

  for (const root of roots) {
    try {
      const info = await stat(root);
      if (info.isDirectory()) {
        rootsAvailable = true;
        pending.push({ directory: root, depth: 0 });
      }
    } catch (error) {
      if (errorCode(error) !== "ENOENT") failures += 1;
    }
  }

  let visitedDirectories = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    visitedDirectories += 1;
    if (visitedDirectories > MAX_SOURCE_DIRECTORIES) {
      truncated = true;
      break;
    }
    let entries;
    try {
      entries = await readdir(current.directory, { withFileTypes: true });
    } catch {
      failures += 1;
      continue;
    }
    for (const entry of entries) {
      const entryPath = `${current.directory}/${entry.name}`;
      if (entry.isDirectory() && current.depth < (copilotEventsOnly ? MAX_COPILOT_DEPTH : MAX_SOURCE_DEPTH)) {
        pending.push({ directory: entryPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const accepted = copilotEventsOnly ? entry.name === "events.jsonl" : entry.name.endsWith(".jsonl");
      if (!accepted) continue;
      files.push(entryPath);
      if (files.length >= MAX_SOURCE_FILES) {
        truncated = true;
        pending.length = 0;
        break;
      }
    }
  }
  return { files: files.sort(), rootsAvailable, failures, truncated };
}

function readCursor(cursor: AgentUsageCursorV1 | undefined): JsonlFileCursor {
  return cursor === undefined
    ? emptyJsonlCursor()
    : {
        identity: cursor.identity,
        offset: cursor.offset,
        fingerprint: cursor.fingerprint,
        discardingOversize: cursor.discardingOversize,
      };
}

function applyEstimatedPriceToLiveSession(
  state: AgentUsageParserStateV1,
  sourceRecord: AgentUsageRecord,
  pricedRecord: AgentUsageRecord,
): AgentUsageParserStateV1 {
  const amount = pricedRecord.costUsd;
  if (
    sourceRecord.costBasis !== "unavailable" ||
    pricedRecord.costBasis !== "api_estimate" ||
    amount === null
  ) {
    return state;
  }
  return {
    ...state,
    activeSessions: state.activeSessions.map((session) => {
      if (session.id !== pricedRecord.sessionKey) return session;
      const estimatedUsd = (session.estimatedUsd ?? 0) + amount;
      return Number.isFinite(estimatedUsd)
        ? { ...session, estimatedUsd, unpricedRecords: Math.max(0, session.unpricedRecords - 1) }
        : session;
    }),
  };
}

interface FileScanResult {
  readonly cursor: AgentUsageCursorV1;
  readonly records: readonly AgentUsageRecord[];
  readonly invalidRecords: number;
}

async function scanJsonlFile(
  provider: AgentProviderId,
  path: string,
  previous: AgentUsageCursorV1 | undefined,
  reader: JsonlLineReader,
  now: Date,
): Promise<FileScanResult> {
  const sourceKey = stableSourceKey(provider, path);
  const existingCursor = readCursor(previous);

  const scanFrom = async (
    cursor: JsonlFileCursor,
    initialState: AgentUsageParserStateV1,
  ): Promise<{
    readonly result: Awaited<ReturnType<typeof readAppendedJsonl>>;
    readonly parserState: AgentUsageParserStateV1;
    readonly records: readonly AgentUsageRecord[];
    readonly invalidRecords: number;
  }> => {
    let parserState = initialState;
    const records: AgentUsageRecord[] = [];
    const retainAfter = now.getTime() - AGENT_USAGE_RETENTION_DAYS * DAY_MS;
    let invalidRecords = 0;
    const result = await readAppendedJsonl(path, cursor, (value) => {
      const line = JSON.stringify(value);
      if (line === undefined) {
        invalidRecords += 1;
        return;
      }
      const parsed = reader(line, parserState, now);
      parserState = parsed.state;
      for (const record of parsed.records) {
        const pricedRecord = priceAgentUsageRecord(record);
        parserState = applyEstimatedPriceToLiveSession(parserState, record, pricedRecord);
        if (Date.parse(pricedRecord.occurredAt) >= retainAfter) records.push(pricedRecord);
      }
      invalidRecords += parsed.invalidRecords;
    });
    return { result, parserState, records, invalidRecords: invalidRecords + result.invalidLines };
  };

  let scanned = await scanFrom(existingCursor, previous?.parserState ?? emptyAgentUsageParserState());
  if (scanned.result.restarted) scanned = await scanFrom(emptyJsonlCursor(), emptyAgentUsageParserState());
  const info = await stat(path).catch(() => null);
  const modifiedAt = info === null ? now.toISOString() : new Date(info.mtimeMs).toISOString();
  const fileCursor = scanned.result.cursor;
  const parserState = scanned.parserState;
  return {
    records: scanned.records,
    invalidRecords: scanned.invalidRecords,
    cursor: {
      sourceKey,
      provider,
      identity: fileCursor.identity ?? "unknown",
      offset: fileCursor.offset,
      modifiedAt,
      fingerprint: fileCursor.fingerprint ?? createHash("sha256").update(String(fileCursor.offset)).digest("hex"),
      discardingOversize: fileCursor.discardingOversize,
      parserState,
    },
  };
}

async function scanJsonlProvider(
  provider: "codex" | "claude" | "copilot",
  roots: readonly string[],
  previousCursors: readonly AgentUsageCursorV1[],
  reader: JsonlLineReader,
  now: Date,
): Promise<ProviderScan> {
  const discovery = await discoverFiles(roots, provider === "copilot");
  const cursorsByKey = new Map(previousCursors.map((cursor) => [cursor.sourceKey, cursor]));
  const records: AgentUsageRecord[] = [];
  const cursors: AgentUsageCursorV1[] = [];
  let invalidRecords = 0;
  let failures = discovery.failures;
  let successfulFiles = 0;
  let expiredFilesSkipped = 0;
  let hasActive = false;
  let readFailure = false;
  const retentionCutoff = now.getTime() - AGENT_USAGE_RETENTION_DAYS * DAY_MS;

  for (const path of discovery.files) {
    const sourceKey = stableSourceKey(provider, path);
    const fileInfo = await stat(path).catch(() => null);
    if (fileInfo === null) {
      failures += 1;
      readFailure = true;
      continue;
    }
    if (fileInfo.mtimeMs < retentionCutoff) {
      expiredFilesSkipped += 1;
      continue;
    }
    try {
      const scanned = await scanJsonlFile(provider, path, cursorsByKey.get(sourceKey), reader, now);
      records.push(...scanned.records);
      cursors.push(scanned.cursor);
      invalidRecords += scanned.invalidRecords;
      successfulFiles += 1;
      hasActive ||= scanned.cursor.parserState.activeSessions.length > 0;
    } catch (error) {
      failures += 1;
      readFailure = true;
    }
  }

  const checkedAt = now.toISOString();
  const partial = discovery.truncated || invalidRecords > 0 || failures > 0 || expiredFilesSkipped > 0;
  const state: AgentUsageSourceStatus["state"] = !discovery.rootsAvailable && discovery.files.length === 0
    ? "unavailable"
    : failures > 0 && successfulFiles === 0
      ? "error"
      : partial
        ? "partial"
        : records.length > 0 || hasActive
          ? "ok"
          : "empty";
  const error: AgentSourceErrorCode | null = invalidRecords > 0
    ? "INVALID_DATA"
    : readFailure || failures > 0
      ? "READ_FAILED"
      : null;
  return {
    status: sourceStatus(provider, state, checkedAt, error, invalidRecords),
    records,
    cursors,
  };
}

function openCodeStatusError(error: unknown): {
  readonly state: AgentUsageSourceStatus["state"];
  readonly code: AgentSourceErrorCode | null;
} {
  if (errorCode(error) === "ENOENT") return { state: "unavailable", code: null };
  if (!(error instanceof AgentOpenCodeSqliteError)) return { state: "error", code: "READ_FAILED" };
  if (error.code === "DATABASE_MISSING") return { state: "unavailable", code: null };
  if (error.code === "UNSUPPORTED_SCHEMA") return { state: "error", code: "UNSUPPORTED_SCHEMA" };
  return { state: "error", code: "READ_FAILED" };
}

async function scanOpenCode(
  path: string | null,
  previousCursors: readonly AgentUsageCursorV1[],
  now: Date,
): Promise<ProviderScan> {
  if (path === null) {
    return { status: sourceStatus("opencode", "unavailable", now.toISOString(), null), records: [], cursors: [] };
  }
  const sourceKey = stableSourceKey("opencode", path);
  const previous = previousCursors.find((cursor) => cursor.sourceKey === sourceKey);
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new AgentOpenCodeSqliteError("READ_FAILED");
    const result = readOpenCodeRows(path, previous?.parserState ?? emptyAgentUsageParserState(), now);
    const modifiedAt = new Date(info.mtimeMs).toISOString();
    const cursor: AgentUsageCursorV1 = {
      sourceKey,
      provider: "opencode",
      identity: `${info.dev}:${info.ino}`,
      offset: 0,
      modifiedAt,
      fingerprint: createHash("sha256").update(`${info.size}:${info.mtimeMs}`).digest("hex"),
      discardingOversize: false,
      parserState: result.state,
    };
    const hasActive = result.state.activeSessions.length > 0;
    const state: AgentUsageSourceStatus["state"] = result.truncated || result.invalidRecords > 0
      ? "partial"
      : result.records.length > 0 || hasActive
        ? "ok"
        : "empty";
    return {
      status: sourceStatus(
        "opencode",
        state,
        now.toISOString(),
        result.invalidRecords > 0 ? "INVALID_DATA" : null,
        result.invalidRecords,
      ),
      records: result.records,
      cursors: [cursor],
    };
  } catch (error) {
    const mapped = openCodeStatusError(error);
    return { status: sourceStatus("opencode", mapped.state, now.toISOString(), mapped.code), records: [], cursors: [] };
  }
}

function closeIdleParserState(cursor: AgentUsageCursorV1, now: Date): AgentUsageCursorV1 {
  const activeSessions = cursor.parserState.activeSessions.filter((session) => {
    const activityAt = Date.parse(session.lastActivityAt);
    return Number.isFinite(activityAt) && now.getTime() - activityAt <= IDLE_CLOSE_MS;
  });
  const isIdle = cursor.parserState.turnOpen && activeSessions.length === 0;
  if (activeSessions.length === cursor.parserState.activeSessions.length && !isIdle) return cursor;
  return {
    ...cursor,
    parserState: {
      ...cursor.parserState,
      activeSessions,
      turnOpen: cursor.parserState.turnOpen && activeSessions.length > 0,
    },
  };
}

function buildSnapshot(
  archive: AgentUsageArchiveV1,
  statuses: readonly AgentUsageSourceStatus[],
  enabled: boolean,
  now: Date,
): AgentUsageSnapshotV1 {
  const summary = summarizeAgentUsage(archive.records, now);
  const liveById = new Map<string, AgentUsageSnapshotV1["live"][number]>();
  for (const cursor of archive.cursors) {
    for (const session of cursor.parserState.activeSessions) {
      const elapsed = now.getTime() - Date.parse(session.lastActivityAt);
      if (elapsed < 0 || elapsed > IDLE_CLOSE_MS) continue;
      liveById.set(`${session.provider}:${session.id}`, session);
    }
  }
  const snapshot = {
    schemaVersion: 1 as const,
    generatedAt: now.toISOString(),
    trackingEnabled: enabled,
    sources: statuses,
    live: [...liveById.values()].sort(
      (left, right) => Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt),
    ),
    periods: summary.periods,
    days: summary.days,
    hours: summary.hours,
    historyFrom: archive.records[0]?.occurredAt ?? null,
  };
  const decoded = Schema.decodeUnknownEither(AgentUsageSnapshotV1Schema, { onExcessProperty: "error" })(snapshot);
  if (Either.isRight(decoded)) return decoded.right;

  const emptySummary = summarizeAgentUsage([], now);
  const fallback: AgentUsageSnapshotV1 = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    trackingEnabled: enabled,
    sources: AGENT_PROVIDER_IDS.map((provider) => sourceStatus(provider, "error", now.toISOString(), "STORE_ERROR")),
    live: [],
    periods: emptySummary.periods,
    days: emptySummary.days,
    hours: emptySummary.hours,
    historyFrom: null,
  };
  const fallbackDecoded = Schema.decodeUnknownEither(AgentUsageSnapshotV1Schema, { onExcessProperty: "error" })(fallback);
  return Either.isRight(fallbackDecoded) ? fallbackDecoded.right : fallback;
}

function disabledStatuses(): readonly AgentUsageSourceStatus[] {
  return AGENT_PROVIDER_IDS.map((provider) => sourceStatus(provider, "disabled", null, null));
}

function storeFailureStatuses(now: Date, hasPriorData: boolean): readonly AgentUsageSourceStatus[] {
  const state: AgentUsageSourceStatus["state"] = hasPriorData ? "partial" : "error";
  return AGENT_PROVIDER_IDS.map((provider) => sourceStatus(provider, state, now.toISOString(), "STORE_ERROR"));
}

/** Creates the sole lifecycle owner for local source scans and the sanitized archive. */
export function createAgentUsageService(options: AgentUsageServiceOptions): AgentUsageService {
  const now = options.now ?? (() => new Date());
  const paths = discoverAgentUsagePaths(options.homeDirectory, options.environment ?? process.env);
  const store = createAgentUsageStore({ directory: options.dataDirectory, now });

  return {
    async read() {
      const generatedAt = now();
      if (!options.enabled) {
        return buildSnapshot(emptyAgentUsageArchive(generatedAt), disabledStatuses(), false, generatedAt);
      }

      let statuses: readonly AgentUsageSourceStatus[] = [];
      try {
        const archive = await store.transact(async (current) => {
          const scans = [
            await scanJsonlProvider("codex", paths.codexSessionDirectories, current.cursors, readCodexLine, generatedAt),
            await scanJsonlProvider("claude", [paths.claudeProjectsDirectory], current.cursors, readClaudeLine, generatedAt),
            await scanJsonlProvider("copilot", [paths.copilotSessionStateDirectory], current.cursors, readCopilotLine, generatedAt),
            await scanOpenCode(paths.openCodeDatabasePath, current.cursors, generatedAt),
          ];
          statuses = scans.map((scan) => scan.status).sort(
            (left, right) => AGENT_PROVIDER_IDS.indexOf(left.provider) - AGENT_PROVIDER_IDS.indexOf(right.provider),
          );
          const retentionCutoff = generatedAt.getTime() - AGENT_USAGE_RETENTION_DAYS * DAY_MS;
          let archiveChanged = current.records.some((record) => Date.parse(record.occurredAt) < retentionCutoff) ||
            current.cursors.some((cursor) =>
              cursor.modifiedAt === null || Date.parse(cursor.modifiedAt) < retentionCutoff,
            );
          const records = new Map(current.records.map((record) => [record.id, record]));
          for (const scan of scans) {
            for (const record of scan.records) {
              const pricedRecord = priceAgentUsageRecord(record);
              const existing = records.get(pricedRecord.id);
              if (existing === undefined || JSON.stringify(existing) !== JSON.stringify(pricedRecord)) {
                records.set(pricedRecord.id, pricedRecord);
                archiveChanged = true;
              }
            }
          }
          const cursors = new Map(current.cursors.map((cursor) => [cursor.sourceKey, cursor]));
          for (const scan of scans) {
            for (const cursor of scan.cursors) {
              const closedCursor = closeIdleParserState(cursor, generatedAt);
              const existing = cursors.get(closedCursor.sourceKey);
              if (existing === undefined || JSON.stringify(existing) !== JSON.stringify(closedCursor)) {
                cursors.set(closedCursor.sourceKey, closedCursor);
                archiveChanged = true;
              }
            }
          }
          if (!archiveChanged) return current;
          return {
            schemaVersion: 1 as const,
            updatedAt: generatedAt.toISOString(),
            records: [...records.values()],
            cursors: [...cursors.values()],
          };
        });
        return buildSnapshot(archive, statuses, true, generatedAt);
      } catch {
        const previous = await store.load().catch(() => null);
        if (previous !== null) {
          const hasPriorData = previous.records.length > 0 || previous.cursors.length > 0;
          return buildSnapshot(previous, storeFailureStatuses(generatedAt, hasPriorData), true, generatedAt);
        }
        return buildSnapshot(
          emptyAgentUsageArchive(generatedAt),
          storeFailureStatuses(generatedAt, false),
          true,
          generatedAt,
        );
      }
    },
    clear: () => store.clear(),
  };
}
