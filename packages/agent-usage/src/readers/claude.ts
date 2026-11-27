/**
 * Parses Claude Code project JSONL into normalized usage and turn state.
 * Prompt, reply, tool-result, and error bodies are never copied into the returned state.
 */
import type { AgentUsageParserStateV1 } from "../store.js";
import {
  addToActiveSession,
  claudeTokens,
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

function eventResult(state: AgentUsageParserStateV1): AgentUsageLineResult {
  return { state, records: [], transition: null, invalidRecords: 0 };
}

function withSessionMetadata(source: JsonObject, state: AgentUsageParserStateV1): AgentUsageParserStateV1 {
  const rawSessionId = firstString(source, ["sessionId", "session_id"]);
  const cwd = source.cwd;
  const sidechain = source.isSidechain === true;
  const sessionId = rawSessionId === null ? null : hashOpaque(`claude:${rawSessionId}`);
  const rootSessionId = sidechain && sessionId !== null ? sessionId : state.rootSessionKey;
  return {
    ...state,
    ...(sessionId === null ? {} : { sessionKey: sessionId }),
    ...(rootSessionId === null ? {} : { rootSessionKey: rootSessionId }),
    project: projectBasename(cwd, state.project),
  };
}

function hasHumanText(message: JsonObject): boolean {
  const content = message.content;
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  return content.some((part: unknown) => {
    if (!isJsonObject(part)) return false;
    return part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0;
  });
}

function startTurn(state: AgentUsageParserStateV1, at: string): AgentUsageLineResult {
  const next = startActiveSession(state, "claude", at);
  const id = sessionKey(next);
  return {
    ...eventResult(next),
    transition: id === null ? null : { kind: "started", sessionKey: id, at },
  };
}

function interruptTurn(
  state: AgentUsageParserStateV1,
  at: string,
): AgentUsageLineResult {
  const id = sessionKey(state);
  const next = finishActiveSession(state, at);
  return {
    ...eventResult(next),
    transition: id === null || !state.turnOpen
      ? null
      : { kind: "finished", sessionKey: id, at, reason: "interrupted" },
  };
}

function readAssistant(
  source: JsonObject,
  message: JsonObject,
  state: AgentUsageParserStateV1,
  at: string,
): AgentUsageLineResult {
  const usage = nestedObject(message, "usage");
  if (usage === null) return eventResult({ ...state, ...(state.turnOpen ? { lastActivityAt: at } : {}) });
  const tokens = claudeTokens(usage);
  if (tokens === null) return { ...eventResult(state), invalidRecords: 1 };

  const model = modelIdentifier(message.model, state.model);
  const stateWithModel = { ...state, model, ...(state.turnOpen ? { lastActivityAt: at } : {}) };
  const stopReason = firstString(message, ["stop_reason"]) ?? firstString(source, ["stop_reason"]);
  const hasStopReason = "stop_reason" in message || "stop_reason" in source;
  const isFinalUpdate = stopReason !== null || !hasStopReason;
  const isInterrupted = stopReason === "max_tokens";
  const isTurnComplete = stopReason === "end_turn" || stopReason === "stop_sequence" || stopReason === "refusal";

  if (!isFinalUpdate) {
    const id = sessionKey(stateWithModel);
    return {
      ...eventResult(stateWithModel),
      transition: state.turnOpen && id !== null ? { kind: "activity", sessionKey: id, at } : null,
    };
  }

  const responseId = firstString(message, ["id"]) ?? firstString(source, ["uuid"]);
  const identity = sessionKey(stateWithModel);
  if (identity === null) return { ...eventResult(stateWithModel), invalidRecords: 1 };
  const recordId = responseId === null
    ? `assistant:${at}:${JSON.stringify(tokens)}`
    : `assistant:${responseId}`;
  const dedupeKey = `claude:${identity}:${recordId}`;
  if (hasRememberedId(stateWithModel, dedupeKey)) {
    return isTurnComplete || isInterrupted
      ? interruptOrCompleteDuplicate(stateWithModel, at, isInterrupted)
      : eventResult(stateWithModel);
  }

  const record = createUsageRecord("claude", stateWithModel, recordId, at, tokens);
  if (record === null) return { ...eventResult(stateWithModel), invalidRecords: 1 };
  const withRecord = addToActiveSession(
    rememberId({ ...stateWithModel, sawUsageRecords: true }, dedupeKey),
    record,
  );
  if (isTurnComplete || isInterrupted) {
    const finished = finishActiveSession(withRecord, at);
    return {
      state: finished,
      records: [record],
      transition: state.turnOpen
        ? {
            kind: "finished",
            sessionKey: identity,
            at,
            reason: isInterrupted ? "interrupted" : "complete",
          }
        : null,
      invalidRecords: 0,
    };
  }
  return {
    state: withRecord,
    records: [record],
    transition: state.turnOpen ? { kind: "activity", sessionKey: identity, at } : null,
    invalidRecords: 0,
  };
}

function interruptOrCompleteDuplicate(
  state: AgentUsageParserStateV1,
  at: string,
  interrupted: boolean,
): AgentUsageLineResult {
  const identity = sessionKey(state);
  const next = finishActiveSession(state, at);
  return {
    ...eventResult(next),
    transition: identity === null || !state.turnOpen
      ? null
      : {
          kind: "finished",
          sessionKey: identity,
          at,
          reason: interrupted ? "interrupted" : "complete",
        },
  };
}

/** Parses one complete Claude Code project-log line without retaining its source strings. */
export function readClaudeLine(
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
  return readClaudeValue(parsed, state, now);
}

/** Parses a decoded JSONL value for readers that already stream JSON. */
export function readClaudeValue(
  parsed: unknown,
  state: AgentUsageParserStateV1,
  now: Date,
): AgentUsageLineResult {
  if (!isJsonObject(parsed)) return { ...eventResult(state), invalidRecords: 1 };

  const source = parsed;
  const at = safeTimestamp(source.timestamp, now);
  const metadataState = withSessionMetadata(source, state);
  const type = firstString(source, ["type"]);
  const message = nestedObject(source, "message");

  if (type === "user") {
    if (message === null || !hasHumanText(message)) return eventResult(metadataState);
    return startTurn(metadataState, at);
  }

  if (type === "assistant") {
    if (message === null) return eventResult(metadataState);
    return readAssistant(source, message, metadataState, at);
  }

  if (type === "system") {
    const subtype = firstString(source, ["subtype"]);
    if (subtype === "turn_interrupted" || subtype === "turn_aborted" || subtype === "interrupt") {
      return interruptTurn(metadataState, at);
    }
  }

  return eventResult(metadataState);
}
