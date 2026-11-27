/**
 * Parses Codex session JSONL into normalized usage and turn state.
 * Only session metadata, model context, task boundaries, and token counters are inspected.
 */
import type { AgentUsageParserStateV1 } from "../store.js";
import {
  addToActiveSession,
  codexTokens,
  createUsageRecord,
  finishActiveSession,
  firstString,
  hasRememberedId,
  hashOpaque,
  isJsonObject,
  jsonObject,
  modelIdentifier,
  nestedObject,
  projectBasename,
  rememberId,
  safeTimestamp,
  sessionKey,
  startActiveSession,
  subtractTokens,
  tokenTotal,
  type AgentUsageLineResult,
  type AgentUsageTurnTransition,
  type JsonObject,
} from "./common.js";

function eventResult(state: AgentUsageParserStateV1): AgentUsageLineResult {
  return { state, records: [], transition: null, invalidRecords: 0 };
}

function cumulativeUsage(payload: JsonObject): JsonObject | null {
  const info = nestedObject(payload, "info");
  return info === null ? null : nestedObject(info, "total_token_usage");
}

function taskTransition(
  eventType: string | null,
  state: AgentUsageParserStateV1,
  at: string,
): { readonly state: AgentUsageParserStateV1; readonly transition: AgentUsageTurnTransition | null } {
  if (eventType === "task_started" || eventType === "turn_started") {
    const next = startActiveSession(state, "codex", at);
    const id = sessionKey(next);
    return {
      state: next,
      transition: id === null ? null : { kind: "started", sessionKey: id, at },
    };
  }
  if (eventType === "task_complete" || eventType === "turn_complete" || eventType === "task_completed") {
    const id = sessionKey(state);
    const next = finishActiveSession(state, at);
    return {
      state: next,
      transition: id === null || !state.turnOpen ? null : { kind: "finished", sessionKey: id, at, reason: "complete" },
    };
  }
  if (
    eventType === "task_aborted" ||
    eventType === "turn_aborted" ||
    eventType === "task_failed" ||
    eventType === "turn_failed" ||
    eventType === "task_cancelled"
  ) {
    const id = sessionKey(state);
    const next = finishActiveSession(state, at);
    return {
      state: next,
      transition: id === null || !state.turnOpen ? null : { kind: "finished", sessionKey: id, at, reason: "interrupted" },
    };
  }
  return { state, transition: null };
}

function readCumulative(
  payload: JsonObject,
  state: AgentUsageParserStateV1,
  at: string,
  trackUsageIds: boolean,
): AgentUsageLineResult {
  const usage = cumulativeUsage(payload);
  if (usage === null) return { ...eventResult(state), invalidRecords: 1 };
  const current = codexTokens(usage);
  if (current === null) return { ...eventResult(state), invalidRecords: 1 };
  const nextState = { ...state, previousTotals: current };
  if (state.sawUsageRecords) return eventResult(nextState);

  const delta = subtractTokens(current, state.previousTotals);
  if (delta === null || tokenTotal(delta) === 0) return eventResult(nextState);
  const identity = sessionKey(state);
  if (identity === null) return { ...eventResult(nextState), invalidRecords: 1 };
  const resultId = `cumulative:${at}:${JSON.stringify(current)}`;
  const dedupeKey = `codex:${identity}:${resultId}`;
  if (trackUsageIds && hasRememberedId(state, dedupeKey)) return eventResult(nextState);
  const record = createUsageRecord("codex", state, resultId, at, delta);
  if (record === null) return { ...eventResult(nextState), invalidRecords: 1 };
  const withId = trackUsageIds ? rememberId(nextState, dedupeKey) : nextState;
  return {
    state: addToActiveSession(withId, record),
    records: [record],
    transition: null,
    invalidRecords: 0,
  };
}

function readResponseUsage(
  source: JsonObject,
  payload: JsonObject,
  state: AgentUsageParserStateV1,
  at: string,
  trackUsageIds: boolean,
): AgentUsageLineResult {
  const usage = nestedObject(payload, "token_usage") ?? payload;
  const tokens = codexTokens(usage);
  if (tokens === null) return { ...eventResult(state), invalidRecords: 1 };
  const identity = sessionKey(state);
  if (identity === null) return { ...eventResult(state), invalidRecords: 1 };
  const responseId = firstString(payload, ["response_id", "responseId", "id"]) ??
    firstString(source, ["response_id", "responseId", "id"]);
  const resultId = responseId === null
    ? `response:${at}:${JSON.stringify(tokens)}`
    : `response:${responseId}`;
  const dedupeKey = `codex:${identity}:${resultId}`;
  if (trackUsageIds && hasRememberedId(state, dedupeKey)) return eventResult(state);

  const record = createUsageRecord("codex", state, resultId, at, tokens);
  if (record === null) return { ...eventResult(state), invalidRecords: 1 };
  const withUsage = { ...state, sawUsageRecords: true };
  const nextState = trackUsageIds ? rememberId(withUsage, dedupeKey) : withUsage;
  return {
    state: addToActiveSession(nextState, record),
    records: [record],
    transition: null,
    invalidRecords: 0,
  };
}

/** Parses one complete Codex session-log line without retaining its source strings. */
export function readCodexLine(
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
  return readCodexValue(parsed, state, now);
}

/** Parses a decoded JSONL value for readers that already stream JSON. */
export function readCodexValue(
  parsed: unknown,
  state: AgentUsageParserStateV1,
  now: Date,
  options: { trackUsageIds?: boolean } = {},
): AgentUsageLineResult {
  if (!isJsonObject(parsed)) return { ...eventResult(state), invalidRecords: 1 };

  const source = parsed;
  const payload = nestedObject(source, "payload");
  const type = firstString(source, ["type"]);
  const payloadType = payload === null ? null : firstString(payload, ["type"]);
  const at = safeTimestamp(source.timestamp ?? payload?.timestamp, now);
  const trackUsageIds = options.trackUsageIds ?? true;

  if (type === "session_meta") {
    if (payload === null) return eventResult(state);
    const rawId = firstString(payload, ["id", "session_id"]);
    const rawRootId = firstString(payload, ["root_session_id", "rootSessionId", "parent_session_id"]);
    return eventResult({
      ...state,
      ...(rawId === null ? {} : { sessionKey: hashOpaque(`codex:${rawId}`) }),
      ...(rawRootId === null ? {} : { rootSessionKey: hashOpaque(`codex:${rawRootId}`) }),
      project: projectBasename(payload.cwd, state.project),
    });
  }

  if (type === "turn_context" || type === "model_context") {
    if (payload === null) return eventResult(state);
    return eventResult({
      ...state,
      model: modelIdentifier(payload.model, state.model),
      project: projectBasename(payload.cwd, state.project),
    });
  }

  if (type === "event_msg" && payload !== null && payloadType === "token_usage_record") {
    return readResponseUsage(source, payload, state, at, trackUsageIds);
  }
  if (type === "event_msg" && payload !== null && payloadType === "token_count") {
    return readCumulative(payload, state, at, trackUsageIds);
  }

  if (type === "event_msg") {
    const changed = taskTransition(payloadType, state, at);
    if (changed.transition !== null) return { ...eventResult(changed.state), transition: changed.transition };
    return eventResult(changed.state);
  }

  const alternatePayload = jsonObject(source.event);
  if (alternatePayload !== null) {
    const alternateType = firstString(alternatePayload, ["type"]);
    if (alternateType === "token_usage_record") return readResponseUsage(source, alternatePayload, state, at, trackUsageIds);
    if (alternateType === "token_count") return readCumulative(alternatePayload, state, at, trackUsageIds);
    const changed = taskTransition(alternateType, state, at);
    return changed.transition === null
      ? eventResult(changed.state)
      : { ...eventResult(changed.state), transition: changed.transition };
  }

  return eventResult(state);
}
