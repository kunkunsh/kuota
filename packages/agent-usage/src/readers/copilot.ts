/**
 * Parses allowlisted GitHub Copilot session-state events into local usage facts.
 * Workspace JSONL and conversational event bodies are intentionally ignored.
 */
import type { AgentTokens } from "@kuota/core";
import type { AgentUsageParserStateV1 } from "../store.js";
import {
  addToActiveSession,
  createUsageRecord,
  finishActiveSession,
  firstString,
  hasRememberedId,
  hashOpaque,
  isJsonObject,
  modelIdentifier,
  nestedObject,
  projectBasename,
  rememberId,
  safeTimestamp,
  sessionKey,
  startActiveSession,
  type AgentUsageLineResult,
  type AgentUsageTurnTransition,
  type JsonObject,
} from "./common.js";

const MAX_USAGE_COUNT = 1_000_000_000_000;

function eventResult(state: AgentUsageParserStateV1): AgentUsageLineResult {
  return { state, records: [], transition: null, invalidRecords: 0 };
}

function aliasedCount(source: JsonObject, keys: readonly string[], required: boolean): number | null {
  let value: unknown;
  let found = false;
  for (const key of keys) {
    if (source[key] !== undefined) {
      value = source[key];
      found = true;
      break;
    }
  }
  if (!found && !required) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_USAGE_COUNT) return null;
  return value;
}

function copilotTokens(usage: JsonObject): AgentTokens | null {
  const inputTotal = aliasedCount(
    usage,
    ["inputTokens", "input_tokens", "prompt_tokens", "total_input_tokens", "prompt"],
    true,
  );
  const output = aliasedCount(
    usage,
    ["outputTokens", "output_tokens", "completion_tokens", "total_output_tokens", "completion"],
    true,
  );
  const cacheRead = aliasedCount(
    usage,
    ["cacheReadTokens", "cache_read_input_tokens", "cache_read_tokens", "cached_tokens"],
    false,
  );
  const cacheWrite = aliasedCount(
    usage,
    ["cacheWriteTokens", "cache_creation_input_tokens", "cache_write_tokens"],
    false,
  );
  const reasoning = aliasedCount(usage, ["reasoningTokens", "reasoning_output_tokens", "reasoning_tokens"], false);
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

function updateMetadata(source: JsonObject, data: JsonObject, state: AgentUsageParserStateV1): AgentUsageParserStateV1 {
  const usage = nestedObject(data, "usage");
  const rawSessionId = firstString(data, ["sessionId", "session_id", "sourceSessionId", "source_session_id"]) ??
    firstString(source, ["sessionId", "session_id", "sourceSessionId", "source_session_id"]);
  const model = firstString(data, ["model"]) ??
    (usage === null ? null : firstString(usage, ["model"])) ??
    firstString(source, ["model"]);
  const directory = data.cwd ?? data.directory ?? source.cwd;
  return {
    ...state,
    ...(rawSessionId === null ? {} : { sessionKey: hashOpaque(`copilot:${rawSessionId}`) }),
    model: modelIdentifier(model, state.model),
    project: projectBasename(directory, state.project),
  };
}

function transitionFor(
  eventType: string,
  state: AgentUsageParserStateV1,
  at: string,
): { readonly state: AgentUsageParserStateV1; readonly transition: AgentUsageTurnTransition | null } | null {
  if (eventType === "assistant.turn_start" || eventType === "assistant.turn_started" || eventType === "turn.start") {
    const next = startActiveSession(state, "copilot", at);
    const id = sessionKey(next);
    return {
      state: next,
      transition: id === null ? null : { kind: "started", sessionKey: id, at },
    };
  }
  if (
    eventType === "assistant.turn_end" ||
    eventType === "assistant.turn_complete" ||
    eventType === "turn.complete" ||
    eventType === "session.task_complete" ||
    eventType === "session.idle" ||
    eventType === "session.end" ||
    eventType === "session.shutdown"
  ) {
    const id = sessionKey(state);
    const next = finishActiveSession(state, at);
    return {
      state: next,
      transition: id === null || !state.turnOpen
        ? null
        : { kind: "finished", sessionKey: id, at, reason: "complete" },
    };
  }
  if (
    eventType === "assistant.turn_aborted" ||
    eventType === "session.abort" ||
    eventType === "session.interrupt" ||
    eventType === "session.error"
  ) {
    const id = sessionKey(state);
    const next = finishActiveSession(state, at);
    return {
      state: next,
      transition: id === null || !state.turnOpen
        ? null
        : { kind: "finished", sessionKey: id, at, reason: "interrupted" },
    };
  }
  return null;
}

/** Parses one Copilot `events.jsonl` line; unsupported event types carry no state into Kuota. */
export function readCopilotLine(
  line: string,
  state: AgentUsageParserStateV1,
  now: Date,
): AgentUsageLineResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ...eventResult(state), invalidRecords: 1 };
  }
  if (!isJsonObject(parsed)) return { ...eventResult(state), invalidRecords: 1 };

  const source = parsed;
  const data = nestedObject(source, "data") ?? nestedObject(source, "payload") ?? source;
  const eventType = firstString(source, ["type", "eventType", "event"]);
  if (eventType === null) return eventResult(state);
  const at = safeTimestamp(source.timestamp ?? data.timestamp, now);
  const metadataState = updateMetadata(source, data, state);

  if (eventType === "session.start" || eventType === "session_start") return eventResult(metadataState);

  const usageEvent =
    eventType === "assistant.usage" ||
    eventType === "session.usage_record" ||
    eventType === "token_usage" ||
    eventType === "usage" ||
    eventType === "session.checkpoint" ||
    eventType === "assistant.checkpoint";
  if (usageEvent) {
    const usage = nestedObject(data, "usage") ?? nestedObject(data, "tokens");
    if (usage === null) return eventResult(metadataState);
    const tokens = copilotTokens(usage);
    if (tokens === null) return { ...eventResult(metadataState), invalidRecords: 1 };
    const identity = sessionKey(metadataState);
    if (identity === null) return { ...eventResult(metadataState), invalidRecords: 1 };
    const accounting = nestedObject(data, "accounting");
    const responseId = firstString(data, ["responseId", "response_id", "requestId", "request_id", "apiCallId"]) ??
      (accounting === null ? null : firstString(accounting, ["usageId", "usage_id"]));
    const eventId = firstString(source, ["eventId", "event_id"]);
    const recordId = responseId !== null
      ? `event:${responseId}`
      : eventId !== null
        ? `event:${eventId}`
        : `event:${at}:${JSON.stringify(tokens)}`;
    const dedupeKey = `copilot:${identity}:${recordId}`;
    if (hasRememberedId(metadataState, dedupeKey)) return eventResult(metadataState);
    const record = createUsageRecord("copilot", metadataState, recordId, at, tokens);
    if (record === null) return { ...eventResult(metadataState), invalidRecords: 1 };
    const next = addToActiveSession(rememberId(metadataState, dedupeKey), record);
    return {
      state: next,
      records: [record],
      transition: metadataState.turnOpen ? { kind: "activity", sessionKey: identity, at } : null,
      invalidRecords: 0,
    };
  }

  if (eventType === "session.usage_checkpoint") {
    const id = sessionKey(metadataState);
    const activeSessions = metadataState.activeSessions.map((session) => ({ ...session, lastActivityAt: at }));
    return {
      ...eventResult({ ...metadataState, lastActivityAt: at, activeSessions }),
      transition: metadataState.turnOpen && id !== null ? { kind: "activity", sessionKey: id, at } : null,
    };
  }

  const changed = transitionFor(eventType, metadataState, at);
  if (changed !== null) return { ...eventResult(changed.state), transition: changed.transition };

  if (eventType === "session.checkpoint") return eventResult(metadataState);
  return eventResult(metadataState);
}
