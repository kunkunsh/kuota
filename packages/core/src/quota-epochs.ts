// Parses Claude Desktop observations and describes reset evidence without fabricating quota readings.
import type { DurabilityQuotaSample } from "./durability.js";

export interface ClaudeResetNotice {
  at: string;
  resetAt: string;
  windowId: "weekly.all" | "session.5h";
}

export interface ResetBoundary {
  at: string;
  kind: "standard" | "partial";
  source: "claude-desktop-observed" | "fixed-window-reset" | "fixed-window-start";
  beforeRemaining: number | null;
  afterRemaining: number;
  corroborationAt?: string;
}

const HOUR = 3_600_000;
const fields = { sd: "weekly.all", fh: "session.5h", xu: "extra.usage" } as const;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : null;
}

export function claudeDesktopQuota(
  value: unknown,
  notices: readonly ClaudeResetNotice[] = [],
  unverifiedScope = false,
): DurabilityQuotaSample[] {
  const entries = record(value)?.samples;
  if (!Array.isArray(entries)) return [];
  const samples = new Map<number, Record<string, unknown>>();
  for (const item of entries) {
    const row = record(item);
    const usage = record(row?.u);
    const t = row?.t;
    if (typeof t !== "number" || !Number.isFinite(new Date(t).getTime()) || !usage) continue;
    const values = samples.get(t) ?? {};
    for (const key of Object.keys(fields)) {
      const percent = usage[key];
      if (typeof percent === "number" && Number.isFinite(percent) && percent >= 0 && percent <= 100) {
        values[key] = percent;
      }
    }
    samples.set(t, values);
  }
  const ordered = [...samples.entries()].sort(([a], [b]) => a - b);
  return Object.entries(fields).flatMap(([key, windowId]) => {
    const history: DurabilityQuotaSample[] = [];
    const durationMs = key === "sd" ? 168 * HOUR : key === "fh" ? 5 * HOUR : null;
    let startAt: string | null = null;
    let epochBoundary: ResetBoundary | undefined;
    let epochId: string | null = null;
    for (const [time, usage] of ordered) {
      const usedPercent = usage[key];
      if (typeof usedPercent !== "number") continue;
      const at = new Date(time).toISOString();
      const previous = history.at(-1);
      let boundary: ResetBoundary | undefined;
      if (startAt && durationMs !== null && time >= Date.parse(startAt) + durationMs) {
        startAt = null;
        epochBoundary = undefined;
        epochId = at;
      }
      if (key !== "xu" && previous && previous.usedPercent > usedPercent &&
          (usedPercent === 0 || previous.usedPercent - usedPercent >= 5)) {
        const kind = usedPercent === 0 ? "standard" : "partial";
        const matching = notices.filter((notice) => notice.windowId === windowId && notice.at <= at &&
          Date.parse(notice.resetAt) >= Date.parse(previous.at) - 2 * HOUR &&
          Math.abs(Date.parse(notice.resetAt) - time) <= 2 * HOUR)
          .sort((a, b) => Math.abs(Date.parse(a.resetAt) - time) - Math.abs(Date.parse(b.resetAt) - time))[0];
        boundary = {
          at, kind, source: "claude-desktop-observed",
          beforeRemaining: 100 - previous.usedPercent, afterRemaining: 100 - usedPercent,
          ...(matching && kind === "standard" ? { corroborationAt: matching.resetAt } : {}),
        };
        startAt = at;
        epochId = at;
        epochBoundary = boundary;
      }
      history.push({
        provider: "claude", source: "claude-desktop", windowId, scope: null, usedPercent, at, startAt,
        epochId, resetAt: null, durationMs, semantics: key === "xu" ? "unknown" : "fixed",
        boundary, epochBoundary, unverifiedScope,
      });
    }
    return history;
  });
}
