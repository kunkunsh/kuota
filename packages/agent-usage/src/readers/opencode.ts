/**
 * Normalizes OpenCode v1/v2 session database rows into local usage facts.
 * Session and message text never leaves SQLite's scalar JSON extraction boundary.
 */
import type { AgentLiveSession, AgentTokens } from "@kuota/core";
import type { AgentUsageParserStateV1 } from "../store.js";
import {
  createUsageRecord,
  hashOpaque,
  modelIdentifier,
  projectBasename,
  type AgentUsageLineResult,
} from "./common.js";
import {
  readOpenCodeSqliteRows,
  type AgentOpenCodeSqliteMessageRow,
  type AgentOpenCodeSqliteSessionRow,
} from "./sqlite.js";

const MAX_USAGE_COUNT = 1_000_000_000_000;
const LIVE_IDLE_MS = 5 * 60_000;
const MAX_ACTIVE_SESSIONS = 1000;

export interface AgentOpenCodeReadResult extends AgentUsageLineResult {
  readonly schemaVersion: "v1" | "v2";
  readonly truncated: boolean;
}

type TokenReadResult =
  | { readonly kind: "incomplete" }
  | { readonly kind: "invalid" }
  | { readonly kind: "ok"; readonly tokens: AgentTokens };

function count(value: unknown, optional: boolean): number | null {
  if ((value === null || value === undefined) && optional) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_USAGE_COUNT) return null;
  return value;
}

function tokenFields(
  inputValue: unknown,
  outputValue: unknown,
  reasoningValue: unknown,
  cacheReadValue: unknown,
  cacheWriteValue: unknown,
): TokenReadResult {
  const hasUsage = [inputValue, outputValue, reasoningValue, cacheReadValue, cacheWriteValue]
    .some((value) => value !== null && value !== undefined);
  if (!hasUsage) return { kind: "incomplete" };
  if (inputValue === null || inputValue === undefined || outputValue === null || outputValue === undefined) {
    return { kind: "incomplete" };
  }
  const input = count(inputValue, false);
  const output = count(outputValue, false);
  const reasoning = count(reasoningValue, true);
  const cacheRead = count(cacheReadValue, true);
  const cacheWrite = count(cacheWriteValue, true);
  if (input === null || output === null || reasoning === null || cacheRead === null || cacheWrite === null) {
    return { kind: "invalid" };
  }
  return { kind: "ok", tokens: { input, output, reasoning, cacheRead, cacheWrite } };
}

function timestamp(value: unknown, fallback: Date): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return fallback.toISOString();
}

function localSessionKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 4096
    ? hashOpaque(`opencode:${value}`)
    : null;
}

function modelName(modelId: unknown, providerId: unknown): string {
  if (typeof modelId !== "string") return "unknown";
  const name = typeof providerId === "string" && providerId.length > 0
    ? `${providerId}/${modelId}`
    : modelId;
  return modelIdentifier(name, "unknown");
}

function sessionTokens(row: AgentOpenCodeSqliteSessionRow): AgentTokens | null {
  const result = tokenFields(
    row.inputTokens,
    row.outputTokens,
    row.reasoningTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
  );
  return result.kind === "ok" ? result.tokens : null;
}

function isFreshActivity(updatedAt: string, now: Date): boolean {
  const time = Date.parse(updatedAt);
  return time <= now.getTime() + 60_000 && now.getTime() - time <= LIVE_IDLE_MS;
}

function activeSession(
  row: AgentOpenCodeSqliteSessionRow,
  schemaVersion: "v1" | "v2",
  now: Date,
): AgentLiveSession | null {
  const ownKey = localSessionKey(row.sessionId);
  if (ownKey === null) return null;
  const updatedAt = timestamp(row.timeUpdated, now);
  if (!isFreshActivity(updatedAt, now)) return null;
  if (schemaVersion === "v2" && row.timeIdle !== null && row.timeIdle !== undefined) return null;

  const tokens = sessionTokens(row);
  if (tokens === null) return null;
  const cost = typeof row.costUsd === "number" && Number.isFinite(row.costUsd) && row.costUsd >= 0
    ? row.costUsd
    : null;
  return {
    id: ownKey,
    provider: "opencode",
    startedAt: timestamp(row.timeCreated, now),
    lastActivityAt: updatedAt,
    model: modelName(row.modelId, row.providerId),
    project: projectBasename(row.directory, ""),
    tokens,
    estimatedUsd: null,
    reportedUsd: cost,
    unpricedRecords: 0,
  };
}

function recordForMessage(
  row: AgentOpenCodeSqliteMessageRow,
  state: AgentUsageParserStateV1,
  now: Date,
): { readonly record: ReturnType<typeof createUsageRecord>; readonly invalid: boolean } {
  const tokens = tokenFields(
    row.inputTokens,
    row.outputTokens,
    row.reasoningTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
  );
  if (tokens.kind === "incomplete") return { record: null, invalid: false };
  if (tokens.kind === "invalid") return { record: null, invalid: true };
  const messageId = typeof row.messageId === "string" && row.messageId.length > 0 && row.messageId.length <= 4096
    ? row.messageId
    : null;
  if (messageId === null) return { record: null, invalid: true };
  const costUsd = row.costUsd === null || row.costUsd === undefined
    ? null
    : typeof row.costUsd === "number" && Number.isFinite(row.costUsd) && row.costUsd >= 0
      ? row.costUsd
      : NaN;
  if (typeof costUsd === "number" && !Number.isFinite(costUsd)) return { record: null, invalid: true };

  const sessionId = localSessionKey(row.sessionId);
  if (sessionId === null) return { record: null, invalid: true };
  const parentId = localSessionKey(row.parentId);
  const project = projectBasename(row.directory, "");
  const localState: AgentUsageParserStateV1 = {
    ...state,
    sessionKey: sessionId,
    rootSessionKey: parentId,
    project,
    model: modelName(row.modelId, row.providerId),
  };
  const occurredAt = timestamp(row.messageTimeCreated, now);
  const costBasis = costUsd === null ? "unavailable" : "reported";
  const record = createUsageRecord(
    "opencode",
    localState,
    `message:${messageId}`,
    occurredAt,
    tokens.tokens,
    costUsd,
    costBasis,
  );
  return { record, invalid: record === null };
}

/** Reads a bounded snapshot from an OpenCode v1/v2 SQLite database opened read-only. */
export function readOpenCodeRows(
  databasePath: string,
  state: AgentUsageParserStateV1,
  now: Date,
): AgentOpenCodeReadResult {
  const source = readOpenCodeSqliteRows(databasePath, now);
  const activeById = new Map<string, AgentLiveSession>();
  let invalidRecords = 0;
  for (const row of source.sessions) {
    const active = activeSession(row, source.schemaVersion, now);
    if (active !== null) activeById.set(active.id, active);
    else if (localSessionKey(row.sessionId) === null) invalidRecords += 1;
  }

  const records = source.messages.flatMap((row) => {
    const result = recordForMessage(row, state, now);
    if (result.invalid) invalidRecords += 1;
    return result.record === null ? [] : [result.record];
  });
  const activeSessions = [...activeById.values()]
    .sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt) || left.id.localeCompare(right.id))
    .slice(0, MAX_ACTIVE_SESSIONS);
  const latestActivity = activeSessions.reduce<string | null>(
    (latest, item) => latest === null || Date.parse(item.lastActivityAt) > Date.parse(latest) ? item.lastActivityAt : latest,
    null,
  );
  const nextState: AgentUsageParserStateV1 = {
    ...state,
    activeSessions,
    turnOpen: activeSessions.length > 0,
    ...(activeSessions[0] === undefined ? {} : {
      sessionKey: activeSessions[0].id,
      project: activeSessions[0].project,
      model: activeSessions[0].model,
      startedAt: activeSessions[0].startedAt,
    }),
    ...(latestActivity === null ? {} : { lastActivityAt: latestActivity }),
  };
  return {
    state: nextState,
    records,
    transition: null,
    invalidRecords,
    schemaVersion: source.schemaVersion,
    truncated: source.truncated,
  };
}
