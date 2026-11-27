// Parses Claude Desktop observations and describes reset evidence without fabricating quota readings.
import type { DurabilityQuotaSample } from "./durability.js";

export interface ClaudeResetNotice {
  at: string;
  resetAt: string;
  windowId: "weekly.all" | "session.5h";
}

export interface ResetBoundary {
  at: string;
  kind: "standard" | "partial" | "extra" | "overlapping";
  source: "claude-desktop-observed" | "fixed-window-reset" | "fixed-window-start" | "observed-discontinuity";
  beforeRemaining: number | null;
  afterRemaining: number;
  corroborationAt?: string;
  corroborationSource?: "provider-api" | "limit-notice" | "previous-clock";
  impliedRatio?: number;
}

const HOUR = 3_600_000;
const CLOCK_TOLERANCE_MS = 2 * HOUR;
const fields = { sd: "weekly.all", fh: "session.5h", xu: "extra.usage" } as const;

export interface ClaudeQuotaClock {
  at: string;
  resetAt: string;
  windowId: string;
}

type ClockEvidence = ClaudeQuotaClock & { source: NonNullable<ResetBoundary["corroborationSource"]> };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : null;
}

export function claudeDesktopQuota(
  value: unknown,
  notices: readonly ClaudeResetNotice[] = [],
  unverifiedScope = false,
  providerClocks: readonly ClaudeQuotaClock[] = [],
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
    let resetAt: string | null = null;
    let epochBoundary: ResetBoundary | undefined;
    let epochId: string | null = null;
    const observations = ordered.filter(([, usage]) => typeof usage[key] === "number");
    const byNewest = (a: ClaudeQuotaClock, b: ClaudeQuotaClock) => b.at.localeCompare(a.at);
    const clockEvidence: ClockEvidence[] = [
      ...providerClocks.filter((clock) => clock.windowId === windowId).sort(byNewest)
        .map((clock) => ({ ...clock, source: "provider-api" as const })),
      ...notices.filter((notice) => notice.windowId === windowId).sort(byNewest)
        .map((clock) => ({ ...clock, source: "limit-notice" as const })),
    ];
    for (const [index, [time, usage]] of observations.entries()) {
      const usedPercent = usage[key];
      if (typeof usedPercent !== "number") continue;
      const at = new Date(time).toISOString();
      const previous = history.at(-1);
      let boundary: ResetBoundary | undefined;
      if (durationMs !== null) {
        const expected: string | null = resetAt;
        const available: ClockEvidence[] = clockEvidence.filter((clock) => clock.at <= at);
        const candidates: ClockEvidence[] = expected === null ? available : [
          ...available, { at, resetAt: expected, windowId, source: "previous-clock" },
        ];
        const previousTime = previous ? Date.parse(previous.at) : -Infinity;
        const nextTime = observations[index + 1]?.[0] ?? Infinity;
        const matching = candidates.find((clock) => {
          const scheduled = Date.parse(clock.resetAt);
          return scheduled > previousTime && Math.abs(scheduled - time) <= CLOCK_TOLERANCE_MS &&
            (scheduled <= time || Math.abs(scheduled - nextTime) > scheduled - time);
        });
        const drop = (previous?.usedPercent ?? usedPercent) - usedPercent;
        if (previous && drop > 0 && (matching || usedPercent === 0 || drop >= 5)) {
          const kind = matching || (usedPercent === 0 && expected === null) ? "standard"
            : usedPercent === 0 ? "extra" : "partial";
          boundary = {
            at, kind, source: "claude-desktop-observed",
            beforeRemaining: 100 - previous.usedPercent, afterRemaining: 100 - usedPercent,
            ...(matching ? { corroborationAt: matching.resetAt, corroborationSource: matching.source } : {}),
            ...(kind !== "standard" && usedPercent > 0 ? { impliedRatio: previous.usedPercent / usedPercent } : {}),
          };
          startAt = at;
          epochId = at;
          epochBoundary = boundary;
          if (kind === "standard") resetAt = new Date(Date.parse(matching?.resetAt ?? at) + durationMs).toISOString();
        } else if (expected && time >= Date.parse(expected)) {
          const periods = Math.floor((time - Date.parse(expected)) / durationMs);
          startAt = new Date(Date.parse(expected) + periods * durationMs).toISOString();
          resetAt = new Date(Date.parse(startAt) + durationMs).toISOString();
          epochBoundary = undefined;
          epochId = startAt;
        }
        const nextClock = available.find((clock) => Date.parse(clock.resetAt) > time &&
          Date.parse(clock.resetAt) - time <= durationMs && clock !== matching);
        if (nextClock) {
          resetAt = nextClock.resetAt;
          startAt ??= new Date(Date.parse(nextClock.resetAt) - durationMs).toISOString();
          epochId ??= startAt;
        }
      }
      history.push({
        provider: "claude", source: "claude-desktop", windowId, scope: null, usedPercent, at, startAt,
        epochId, resetAt, durationMs, semantics: key === "xu" ? "unknown" : "fixed",
        boundary, epochBoundary, unverifiedScope,
      });
    }
    return history;
  });
}
