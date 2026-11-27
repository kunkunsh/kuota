// Extracts sanitized Claude usage and rate-limit evidence from project and subagent files.
import type { ClaudeResetNotice, DurabilityTurn } from "@kuota/core";
import { claudeTokens, firstString, hashOpaque, jsonObject, modelIdentifier, type JsonObject } from "./common.js";

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const noticePattern = /^You['’]ve hit your (weekly|5[- ]hour|session) limit\s*[·-]\s*resets\s+(?:([a-z]{3})\s+(\d{1,2})\s+at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z0-9_+\-/]+)\)/i;

function civil(formatter: Intl.DateTimeFormat, time: number) {
  const parts = new Map(formatter.formatToParts(time).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.get("year")!, parts.get("month")! - 1, parts.get("day")!,
    parts.get("hour"), parts.get("minute"));
}

function parseResetTime(match: RegExpExecArray, observed: number): number | null {
  const [, , month, day, clock, minutes, meridiem, zone] = match;
  const hour = Number(clock);
  const minute = Number(minutes ?? 0);
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", hourCycle: "h23",
    });
  } catch {
    return null;
  }
  const date = new Date(civil(formatter, observed));
  const localHour = hour % 12 + (meridiem?.toLowerCase() === "pm" ? 12 : 0);
  const year = date.getUTCFullYear();
  const monthIndex = month ? months.indexOf(month.toLowerCase()) : date.getUTCMonth();
  const monthDay = day ? Number(day) : date.getUTCDate();
  if (monthIndex < 0 || monthDay < 1 || monthDay > 31) return null;
  const candidates = month
    ? [year - 1, year, year + 1].flatMap((y) => {
        const target = Date.UTC(y, monthIndex, monthDay, localHour, minute);
        return new Date(target).getUTCDate() === monthDay ? [target] : [];
      })
    : [Date.UTC(year, monthIndex, monthDay, localHour, minute),
      Date.UTC(year, monthIndex, monthDay, localHour, minute) + DAY];
  for (const target of candidates) {
    let guess = target;
    for (let i = 0; i < 3; i += 1) guess += target - civil(formatter, guess);
    if (civil(formatter, guess) === target && guess >= observed - HOUR && guess <= observed + 8 * DAY) return guess;
  }
  return null;
}

export function readClaudeResetNotice(row: JsonObject, at: string): ClaudeResetNotice | null {
  if (row.type !== "assistant" || row.isApiErrorMessage !== true) return null;
  const content = jsonObject(row.message)?.content;
  const chunks: readonly unknown[] = typeof content === "string" ? [content] : Array.isArray(content) ? content : [];
  for (const chunk of chunks) {
    const node = jsonObject(chunk);
    const text = typeof chunk === "string" ? chunk : node?.type === "text" ? node.text : null;
    if (typeof text !== "string") continue;
    const match = noticePattern.exec(text.trimStart().slice(0, 220));
    if (!match) continue;
    const reset = parseResetTime(match, Date.parse(at));
    if (reset !== null) {
      return { at, resetAt: new Date(reset).toISOString(), windowId: match[1]?.toLowerCase() === "weekly" ? "weekly.all" : "session.5h" };
    }
  }
  return null;
}

export function readClaudeHistoryTurn(row: JsonObject, at: string, fileSession: string) {
  if (row.type !== "assistant" || row.isApiErrorMessage === true) return null;
  const message = jsonObject(row.message);
  const usage = jsonObject(message?.usage);
  if (!message || !usage) return null;
  const tokens = claudeTokens(usage);
  if (!tokens || Object.values(tokens).every((count) => count === 0)) return null;
  const session = firstString(row, ["sessionId"]);
  const sessionKey = session ? hashOpaque(`claude:${session}`) : fileSession;
  const messageId = firstString(message, ["id"]);
  const requestId = firstString(row, ["requestId", "request_id"]);
  const event = messageId ? ["message", messageId] : requestId
    ? ["request", sessionKey, requestId] : ["event", sessionKey, firstString(row, ["uuid"]) ?? at];
  const turn: DurabilityTurn = { provider: "claude", model: modelIdentifier(message.model, "unknown"), sessionKey, at, tokens };
  return { key: hashOpaque(JSON.stringify(event)), turn };
}

export function mergeClaudeHistoryTurn(previous: DurabilityTurn | undefined, next: DurabilityTurn): DurabilityTurn {
  if (!previous) return next;
  const latest = next.at >= previous.at ? next : previous;
  const other = latest === next ? previous : next;
  return {
    ...latest,
    model: latest.model === "unknown" ? other.model : latest.model,
    tokens: {
      input: Math.max(previous.tokens.input, next.tokens.input),
      cacheRead: Math.max(previous.tokens.cacheRead, next.tokens.cacheRead),
      cacheWrite: Math.max(previous.tokens.cacheWrite, next.tokens.cacheWrite),
      output: Math.max(previous.tokens.output, next.tokens.output),
      reasoning: Math.max(previous.tokens.reasoning, next.tokens.reasoning),
    },
  };
}
