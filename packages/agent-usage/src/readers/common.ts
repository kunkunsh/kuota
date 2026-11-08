/**
 * Shared, allowlisted primitives for local provider log readers.
 * Raw JSON ends at this boundary; outputs contain only validated usage facts and hashed identifiers.
 */
import { createHash } from "node:crypto";
import { Either, Schema } from "effect";
import {
  AgentUsageRecordSchema,
  type AgentCostBasis,
  type AgentLiveSession,
  type AgentProviderId,
  type AgentTokens,
  type AgentUsageRecord,
} from "@kuota/core";
import type { AgentUsageParserStateV1 } from "../store.js";

const MAX_SOURCE_STRING_LENGTH = 4096;
const MAX_USAGE_COUNT = 1_000_000_000_000;
const MAX_RECENT_IDS = 9000;

export type JsonObject = Readonly<Record<string, unknown>>;

export const ZERO_TOKENS: AgentTokens = {
  input: 0,
  cacheWrite: 0,
  cacheRead: 0,
  output: 0,
  reasoning: 0,
};

export type AgentUsageTurnTransition =
  | { readonly kind: "started"; readonly sessionKey: string; readonly at: string }
  | { readonly kind: "activity"; readonly sessionKey: string; readonly at: string }
  | {
      readonly kind: "finished";
      readonly sessionKey: string;
      readonly at: string;
      readonly reason: "complete" | "interrupted";
    };

export interface AgentUsageLineResult {
  readonly state: AgentUsageParserStateV1;
  readonly records: readonly AgentUsageRecord[];
  readonly transition: AgentUsageTurnTransition | null;
  readonly invalidRecords: number;
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonObject(value: unknown): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

export function stringField(source: JsonObject, key: string): string | null {
  const value = source[key];
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SOURCE_STRING_LENGTH) return null;
  return value;
}

export function firstString(source: JsonObject, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = stringField(source, key);
    if (value !== null) return value;
  }
  return null;
}

export function nestedObject(source: JsonObject, key: string): JsonObject | null {
  return jsonObject(source[key]);
}

export function safeTimestamp(value: unknown, fallback: Date): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = new Date(value).getTime();
    if (Number.isFinite(milliseconds)) return new Date(milliseconds).toISOString();
  }
  if (typeof value === "string" && value.length <= 64) {
    const milliseconds = Date.parse(value);
    if (Number.isFinite(milliseconds)) return new Date(milliseconds).toISOString();
  }
  return Number.isFinite(fallback.getTime()) ? fallback.toISOString() : new Date(0).toISOString();
}

export function projectBasename(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SOURCE_STRING_LENGTH) return fallback;
  const pieces = value.replaceAll("\\", "/").split("/");
  const leaf = pieces.at(-1)?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  if (leaf === "" || leaf === "." || leaf === "..") return fallback;
  return leaf.slice(0, 120);
}

export function modelIdentifier(value: unknown, fallback: string): string {
  if (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(value)
  ) {
    return value;
  }
  return fallback;
}

export function hashOpaque(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function countField(source: JsonObject, key: string, required: boolean): number | null {
  const value = source[key];
  if (value === undefined && !required) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_USAGE_COUNT) return null;
  return value;
}

export function codexTokens(usage: JsonObject): AgentTokens | null {
  const inputTotal = countField(usage, "input_tokens", true);
  const output = countField(usage, "output_tokens", true);
  const cacheRead = countField(usage, "cached_input_tokens", false);
  const cacheWrite = countField(usage, "cache_creation_input_tokens", false);
  const reasoning = countField(usage, "reasoning_output_tokens", false);
  if (inputTotal === null || output === null || cacheRead === null || cacheWrite === null || reasoning === null) {
    return null;
  }
  return {
    input: Math.max(0, inputTotal - cacheRead - cacheWrite),
    cacheWrite,
    cacheRead,
    output,
    reasoning,
  };
}

export function claudeTokens(usage: JsonObject): AgentTokens | null {
  const input = countField(usage, "input_tokens", true);
  const output = countField(usage, "output_tokens", true);
  const cacheWrite = countField(usage, "cache_creation_input_tokens", false);
  const cacheRead = countField(usage, "cache_read_input_tokens", false);
  if (input === null || output === null || cacheWrite === null || cacheRead === null) return null;
  return { input, cacheWrite, cacheRead, output, reasoning: 0 };
}

export function subtractTokens(current: AgentTokens, previous: AgentTokens | null): AgentTokens | null {
  if (previous === null) return current;
  const keys = ["input", "cacheWrite", "cacheRead", "output", "reasoning"] as const;
  if (keys.some((key) => current[key] < previous[key])) return null;
  return {
    input: current.input - previous.input,
    cacheWrite: current.cacheWrite - previous.cacheWrite,
    cacheRead: current.cacheRead - previous.cacheRead,
    output: current.output - previous.output,
    reasoning: current.reasoning - previous.reasoning,
  };
}

export function tokenTotal(tokens: AgentTokens): number {
  return tokens.input + tokens.cacheWrite + tokens.cacheRead + tokens.output;
}

export function sessionKey(state: AgentUsageParserStateV1): string | null {
  return state.rootSessionKey ?? state.sessionKey;
}

export function rememberId(state: AgentUsageParserStateV1, value: string): AgentUsageParserStateV1 {
  const id = hashOpaque(value);
  if (state.pendingIds.includes(id)) return state;
  return { ...state, pendingIds: [...state.pendingIds, id].slice(-MAX_RECENT_IDS) };
}

export function hasRememberedId(state: AgentUsageParserStateV1, value: string): boolean {
  return state.pendingIds.includes(hashOpaque(value));
}

export function createUsageRecord(
  provider: AgentProviderId,
  state: AgentUsageParserStateV1,
  recordId: string,
  occurredAt: string,
  tokens: AgentTokens,
  costUsd: number | null = null,
  costBasis: AgentCostBasis = "unavailable",
): AgentUsageRecord | null {
  const visibleSessionKey = sessionKey(state);
  if (visibleSessionKey === null) return null;
  const decoded = Schema.decodeUnknownEither(AgentUsageRecordSchema, { onExcessProperty: "error" })({
    id: hashOpaque(`${provider}\u0000${visibleSessionKey}\u0000${recordId}`),
    provider,
    occurredAt,
    sessionKey: visibleSessionKey,
    model: state.model,
    project: state.project,
    tokens,
    costUsd,
    costBasis,
  });
  return Either.isRight(decoded) ? decoded.right : null;
}

export function startActiveSession(
  state: AgentUsageParserStateV1,
  provider: AgentProviderId,
  at: string,
): AgentUsageParserStateV1 {
  const id = sessionKey(state);
  if (id === null) return { ...state, turnOpen: true, startedAt: at, lastActivityAt: at };
  const active: AgentLiveSession = {
    id,
    provider,
    startedAt: at,
    lastActivityAt: at,
    model: state.model,
    project: state.project,
    tokens: ZERO_TOKENS,
    estimatedUsd: null,
    reportedUsd: null,
    unpricedRecords: 0,
  };
  return {
    ...state,
    turnOpen: true,
    startedAt: at,
    lastActivityAt: at,
    activeSessions: [...state.activeSessions.filter((item) => item.id !== id), active],
  };
}

export function addToActiveSession(
  state: AgentUsageParserStateV1,
  record: AgentUsageRecord,
): AgentUsageParserStateV1 {
  const active = state.activeSessions.find((item) => item.id === record.sessionKey);
  if (active === undefined) return { ...state, lastActivityAt: record.occurredAt };
  const nextTokens: AgentTokens = {
    input: active.tokens.input + record.tokens.input,
    cacheWrite: active.tokens.cacheWrite + record.tokens.cacheWrite,
    cacheRead: active.tokens.cacheRead + record.tokens.cacheRead,
    output: active.tokens.output + record.tokens.output,
    reasoning: active.tokens.reasoning + record.tokens.reasoning,
  };
  const withinBounds = Object.values(nextTokens).every(
    (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_USAGE_COUNT,
  );
  const nextReportedUsd = record.costBasis === "reported" && record.costUsd !== null
    ? (active.reportedUsd ?? 0) + record.costUsd
    : active.reportedUsd;
  const reportedWithinBounds = nextReportedUsd === null || Number.isFinite(nextReportedUsd);
  return {
    ...state,
    lastActivityAt: record.occurredAt,
    activeSessions: state.activeSessions.map((item) =>
      item.id === record.sessionKey
        ? {
            ...item,
            model: record.model,
            project: record.project,
            lastActivityAt: record.occurredAt,
            ...(withinBounds ? { tokens: nextTokens } : {}),
            ...(reportedWithinBounds ? { reportedUsd: nextReportedUsd } : {}),
            unpricedRecords: Math.min(
              MAX_USAGE_COUNT,
              item.unpricedRecords + (record.costBasis === "unavailable" ? 1 : 0),
            ),
          }
        : item,
    ),
  };
}

export function finishActiveSession(
  state: AgentUsageParserStateV1,
  at: string,
): AgentUsageParserStateV1 {
  const id = sessionKey(state);
  return {
    ...state,
    turnOpen: false,
    lastActivityAt: at,
    activeSessions: id === null ? state.activeSessions : state.activeSessions.filter((item) => item.id !== id),
  };
}
