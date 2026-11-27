// Correlates local token counters and quota observations without accessing the host.
import type { AgentTokens } from "./agent-usage.js";
import type { QuotaHistoryEventV1, WindowSemantics } from "./history/schema.js";
import { windowPace } from "./metrics/pace.js";

const DAY = 86_400_000;
const EARLIEST_DATE = "0000-01-01T00:00:00.000Z";
const HOUR = 3_600_000;
const CODEX_RESET_JITTER_MS = 20_000;
export const DURABILITY_PROVIDERS = ["codex", "claude", "antigravity"] as const;
export type DurabilityProvider = (typeof DURABILITY_PROVIDERS)[number];
export type DurabilityConfidence = "none" | "low" | "moderate";

export interface DurabilityTurn {
  provider: DurabilityProvider;
  at: string;
  model: string;
  tokens: AgentTokens;
  /** Internal opaque key, used only to count distinct sessions. */
  sessionKey?: string;
}

export interface DurabilityQuotaSample {
  provider: DurabilityProvider;
  source: "journal" | "codex-session" | "codex-archive";
  windowId: string;
  scope: string | null;
  /** Journal adapter identity used only to keep measurements separate. */
  seriesKey?: string;
  mirrorsSession?: boolean;
  foreignDevice?: boolean;
  unverifiedScope?: boolean;
  at: string;
  usedPercent: number;
  resetAt: string | null;
  startAt: string | null;
  epochId: string | null;
  durationMs: number | null;
  semantics: WindowSemantics;
}

export const MULTI_MACHINE_CAVEAT =
  "Token counters come from this machine. Account quota can include other machines, clients and accounts. Implied capacity reflects the observed mix and is not a provider limit or a dollar ROI.";

export type DurabilityRange = number | "all";

export function normalizeDurabilityDays(value: string | number | null): DurabilityRange | null {
  if (value === null) return 7;
  if (value === "all") return value;
  if (typeof value === "string" && !/^\d+$/.test(value)) return null;
  const days = Number(value);
  return Number.isSafeInteger(days) && days >= 1 && days <= 90 ? days : null;
}

export function durabilityRangeStart(days: DurabilityRange, now: Date): Date {
  return days === "all" ? new Date(EARLIEST_DATE) : new Date(now.getTime() - days * DAY);
}

export function quotaSampleFromHistory(
  event: QuotaHistoryEventV1,
  localDeviceId?: string,
  unverifiedScope = false,
): DurabilityQuotaSample | null {
  const provider = DURABILITY_PROVIDERS.find((id) => id === event.provider);
  if (provider === undefined || event.kind !== "quota_observed" || event.usedPercent === null ||
      (event.state !== "ok" && event.state !== "partial")) return null;

  const desktopEstimate = provider === "claude" &&
    ["claude-desktop-history", "claude-local-storage"].includes(event.source);
  let durationMs = !desktopEstimate && event.startAt && event.resetAt
    ? Date.parse(event.resetAt) - Date.parse(event.startAt) : null;
  // Older journal entries inferred Codex primary/secondary durations from their slot.
  // A sample outside the resulting epoch cannot establish that inferred duration.
  if (provider === "codex" && event.startAt && Date.parse(event.observedAt) < Date.parse(event.startAt)) {
    durationMs = null;
  }
  return {
    provider, scope: event.accountScope, source: "journal",
    seriesKey: JSON.stringify([event.source, event.deviceId]),
    mirrorsSession: provider === "codex" && event.source === "codex-session-log",
    foreignDevice: localDeviceId !== undefined && event.deviceId !== localDeviceId,
    unverifiedScope, windowId: event.windowId,
    at: new Date(event.observedAt).toISOString(), usedPercent: event.usedPercent, epochId: event.epochId,
    resetAt: event.resetAt, startAt: durationMs === null ? null : event.startAt,
    durationMs, semantics: desktopEstimate ? "unknown" : event.semantics,
  };
}

const zeroTokens = (): AgentTokens => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });

function add(left: AgentTokens, right: AgentTokens): AgentTokens {
  return {
    input: left.input + right.input, cacheRead: left.cacheRead + right.cacheRead,
    cacheWrite: left.cacheWrite + right.cacheWrite, output: left.output + right.output,
    reasoning: left.reasoning + right.reasoning,
  };
}

function scale(value: AgentTokens, factor: number): AgentTokens {
  return {
    input: value.input * factor, cacheRead: value.cacheRead * factor,
    cacheWrite: value.cacheWrite * factor, output: value.output * factor,
    reasoning: value.reasoning * factor,
  };
}

/** Cache reads and reasoning are excluded from mix weighting. Reasoning is part of output. */
function uncachedWork(tokens: AgentTokens): number {
  return tokens.input + tokens.cacheWrite + tokens.output;
}

interface DurabilityModel {
  provider: DurabilityProvider;
  model: string;
  tokens: AgentTokens;
  events: number;
  turns: number;
  sessions: number;
  input: number;
  uncachedInput: number;
  cacheRead: number;
  cacheCreate: number;
  output: number;
  reasoning: number;
  modelMixShare: number;
}

function rollup(turns: readonly DurabilityTurn[]) {
  let totals = zeroTokens();
  const grouped = new Map<string, {
    provider: DurabilityProvider; model: string; tokens: AgentTokens; events: number; sessions: Set<string>;
  }>();
  const sessions = new Set<string>();
  for (const { provider, model, tokens, sessionKey } of turns) {
    totals = add(totals, tokens);
    const key = JSON.stringify([provider, model]);
    const row = grouped.get(key) ?? { provider, model, tokens: zeroTokens(), events: 0, sessions: new Set<string>() };
    row.tokens = add(row.tokens, tokens);
    row.events += 1;
    if (sessionKey) {
      row.sessions.add(sessionKey);
      sessions.add(`${provider}:${sessionKey}`);
    }
    grouped.set(key, row);
  }
  const work = uncachedWork(totals);
  const models: DurabilityModel[] = [...grouped.values()].map((row) => ({
    ...row, turns: row.events, sessions: row.sessions.size,
    input: row.tokens.input + row.tokens.cacheRead + row.tokens.cacheWrite,
    uncachedInput: row.tokens.input, cacheRead: row.tokens.cacheRead, cacheCreate: row.tokens.cacheWrite,
    output: row.tokens.output, reasoning: row.tokens.reasoning,
    modelMixShare: work === 0 ? 0 : uncachedWork(row.tokens) / work,
  })).sort((a, b) => b.modelMixShare - a.modelMixShare || a.model.localeCompare(b.model));
  return { totals, models, turns: turns.length, sessions: sessions.size };
}

function poolMatches(sample: DurabilityQuotaSample, turn: DurabilityTurn): boolean {
  if (sample.provider !== turn.provider || sample.scope !== null || sample.foreignDevice || sample.unverifiedScope) return false;
  if (sample.provider === "codex") {
    return ["primary", "secondary", "weekly", "5h"].includes(sample.windowId) ||
      /^\d+m$/.test(sample.windowId);
  }
  const model = turn.model.toLowerCase();
  if (sample.provider === "antigravity") {
    if (sample.windowId.startsWith("gemini.")) return /^gemini[-.]/.test(model);
    if (sample.windowId.startsWith("claude-gpt.")) return /^(claude|gpt)[-.]|^o[1-9](?:-|$)/.test(model);
    return false;
  }
  if (["session", "session.5h", "five_hour", "5h", "weekly.all"].includes(sample.windowId)) return true;
  const tier = /^weekly\.(opus|sonnet|fable)$/.exec(sample.windowId)?.[1];
  return tier !== undefined && model.split(/[-.]/).includes(tier);
}

function epochContains(sample: DurabilityQuotaSample, at: number): boolean {
  if (!sample.resetAt || sample.semantics === "unknown" || sample.semantics === "rolling") return false;
  const reset = Date.parse(sample.resetAt);
  const start = sample.startAt ? Date.parse(sample.startAt)
    : sample.durationMs ? reset - sample.durationMs : NaN;
  return at >= start && at < reset;
}

interface QuotaSeries {
  samples: DurabilityQuotaSample[];
  ambiguousOverlap: boolean;
}

function afterTimestamp(turns: readonly DurabilityTurn[], at: string): number {
  let lower = 0;
  let upper = turns.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (turns[middle]!.at <= at) lower = middle + 1;
    else upper = middle;
  }
  return lower;
}

function windowSummary({ samples, ambiguousOverlap }: QuotaSeries, turns: readonly DurabilityTurn[]) {
  const first = samples[0]!;
  const tail = samples.at(-1)!;
  const comparable = samples.filter((sample) => epochContains(sample, Date.parse(sample.at)));
  const baseline = comparable[0];
  let latest = baseline;
  let ignoredRegressions = 0;
  const timeline: { at: string; usedPercent: number }[] = [];
  for (const sample of comparable) {
    if (latest && sample.usedPercent < latest.usedPercent) {
      ignoredRegressions += 1;
      continue;
    }
    const point = { at: sample.at, usedPercent: sample.usedPercent };
    const length = timeline.length;
    if (length >= 2 && timeline[length - 1]?.usedPercent === point.usedPercent &&
        timeline[length - 2]?.usedPercent === point.usedPercent) {
      timeline[length - 1] = point;
    } else {
      timeline.push(point);
    }
    latest = sample;
  }
  const observation = latest ?? tail;
  const hours = baseline && latest ? (Date.parse(latest.at) - Date.parse(baseline.at)) / HOUR : 0;
  const deltaPoints = hours > 0 && latest && baseline ? latest.usedPercent - baseline.usedPercent : null;
  const paired = ambiguousOverlap || deltaPoints === null || !baseline || !latest ? [] : turns.slice(afterTimestamp(turns, baseline.at), afterTimestamp(turns, latest.at))
    .filter((turn) => poolMatches(first, turn));
  const { totals, models } = rollup(paired);
  const tokensPer1Pct = deltaPoints !== null && deltaPoints > 0 && paired.length > 0
    ? scale(totals, 1 / deltaPoints) : null;
  const durationMs = observation.durationMs;
  const confidence: DurabilityConfidence = tokensPer1Pct === null ? "none"
    : new Set(timeline.map((point) => point.usedPercent)).size >= 3 && deltaPoints !== null && deltaPoints >= 5 && ignoredRegressions === 0 &&
        first.provider !== "codex" ? "moderate" : "low";
  const pace = observation.source !== "codex-archive" &&
    epochContains(observation, Date.parse(observation.at)) && durationMs !== null
    ? windowPace({
        windowId: observation.windowId, resetAt: observation.resetAt,
        cadence: "other", usedPercent: observation.usedPercent,
        remainingPercent: 100 - observation.usedPercent, windowSeconds: durationMs / 1000,
        durationSource: observation.source === "journal" ? "inferred" : "provider",
      }, new Date(observation.at))
    : null;
  return {
    provider: first.provider, windowId: first.windowId, source: first.source,
    scopedAccount: first.scope !== null, unverifiedScope: first.unverifiedScope === true, foreignDevice: first.foreignDevice === true, ambiguousOverlap, resetAt: observation.resetAt, durationMs,
    firstAt: baseline?.at ?? first.at, lastAt: observation.at,
    firstUsedPercent: baseline?.usedPercent ?? first.usedPercent, usedPercent: observation.usedPercent,
    sampleCount: samples.length, ignoredRegressions, deltaPoints, burnRatePctPerHour: deltaPoints === null ? null : deltaPoints / hours,
    whitePaceDeltaPoints: pace?.deltaPoints ?? null,
    confidence, totals, models, pairedEvents: paired.length, tokensPer1Pct,
    projectedWeeklyTokens: durationMs === 7 * DAY && tokensPer1Pct ? scale(tokensPer1Pct, 100) : null,
    timeline: timeline.length ? timeline : samples.map(({ at, usedPercent }) => ({ at, usedPercent })),
  };
}

function canonicalPool(sample: DurabilityQuotaSample): string {
  if (sample.provider !== "codex" || !["primary", "secondary"].includes(sample.windowId)) {
    return sample.windowId;
  }
  if (sample.durationMs === 7 * DAY) return "weekly";
  if (sample.durationMs === 5 * HOUR) return "5h";
  if (sample.durationMs && sample.durationMs % 60_000 === 0) return `${sample.durationMs / 60_000}m`;
  return sample.windowId;
}

function groupQuotaSeries(quota: readonly DurabilityQuotaSample[]): QuotaSeries[] {
  const groups = new Map<string, DurabilityQuotaSample[]>();
  for (const sample of quota) {
    const key = JSON.stringify([
      sample.provider, canonicalPool(sample), sample.source, sample.seriesKey, sample.scope,
      sample.semantics, sample.durationMs, sample.source !== "journal" && sample.resetAt
        ? "reset-timeline" : sample.resetAt ?? sample.epochId,
    ]);
    const group = groups.get(key) ?? [];
    group.push(sample);
    groups.set(key, group);
  }
  const allSeries = [...groups.values()].flatMap((samples) => {
    const clusters: { anchor: number; samples: DurabilityQuotaSample[] }[] = [];
    for (const sample of samples.sort((a, b) => (a.resetAt ?? "").localeCompare(b.resetAt ?? ""))) {
      const reset = sample.resetAt ? Date.parse(sample.resetAt) : 0;
      const last = clusters.at(-1);
      if (last && reset - last.anchor <= CODEX_RESET_JITTER_MS) last.samples.push(sample);
      else clusters.push({ anchor: reset, samples: [sample] });
    }
    return clusters.flatMap(({ samples, anchor }) => {
      const points = [...new Map(samples.map(
        (sample) => [JSON.stringify([sample.at, sample.usedPercent]), sample],
      )).values()].sort((a, b) => a.at.localeCompare(b.at) || b.usedPercent - a.usedPercent);
      const representative = points[0];
      if (!representative) return [];
      const valid = points.filter((sample) => epochContains(sample, Date.parse(sample.at)));
      const first = valid[0];
      const lastIncrease = first && valid.reduce<DurabilityQuotaSample | undefined>(
        (previous, sample) => sample.usedPercent > first.usedPercent ? sample : previous, undefined,
      );
      return [{
        samples: points, representative, anchor,
        movingRange: first && lastIncrease ? { from: first.at, to: lastIncrease.at } : null,
      }];
    });
  });
  const native = allSeries.filter((entry) => entry.representative.source === "codex-session");
  const series = allSeries.filter(({ representative, anchor }) =>
    representative.provider !== "codex" || !representative.mirrorsSession ||
    representative.scope !== null || representative.foreignDevice || !representative.resetAt ||
    !native.some((entry) => canonicalPool(entry.representative) === canonicalPool(representative) &&
      Math.abs(entry.anchor - anchor) <= CODEX_RESET_JITTER_MS && entry.samples[0]?.at !== entry.samples.at(-1)?.at),
  );
  return series.map(({ samples, representative, movingRange }, index) => ({
    samples,
    ambiguousOverlap: movingRange !== null && series.some((other, candidate) =>
      candidate !== index && other.movingRange !== null &&
      representative.provider === other.representative.provider &&
      canonicalPool(representative) === canonicalPool(other.representative) &&
      representative.scope === null && other.representative.scope === null &&
      !representative.foreignDevice && !other.representative.foreignDevice &&
      !representative.unverifiedScope && !other.representative.unverifiedScope &&
      other.movingRange.from < movingRange.to && other.movingRange.to > movingRange.from),
  }));
}

export interface DurabilityCoverage {
  provider: DurabilityProvider;
  filesScanned: number;
  readFailures: number;
  invalidLines: number;
  mixedCodexFiles: number;
}

export const durabilityLocalDate = (date: Date) => [
  date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"),
  String(date.getDate()).padStart(2, "0"),
].join("-");

export function buildDurabilityReport(input: {
  days: DurabilityRange;
  now: Date;
  turns: readonly DurabilityTurn[];
  quota: readonly DurabilityQuotaSample[];
  coverage?: readonly DurabilityCoverage[];
  invalidHistoryLines?: number;
}) {
  const { days, now } = input;
  const generatedAt = now.toISOString();
  const rangeStart = durabilityRangeStart(days, now).toISOString();
  const within = (at: string) => at >= rangeStart && at <= generatedAt;
  const turns = input.turns.filter(({ at }) => within(at)).sort((a, b) => a.at.localeCompare(b.at));
  const quota = input.quota.filter(({ at }) => within(at));
  const series = groupQuotaSeries(quota);
  const firstTurn = turns[0]?.at ?? generatedAt;
  const from = days === "all"
    ? quota.reduce((earliest, sample) => sample.at < earliest ? sample.at : earliest, firstTurn)
    : rangeStart;
  const windows = series.map((series) => windowSummary(series, turns))
    .sort((a, b) => Number(b.tokensPer1Pct !== null) - Number(a.tokensPer1Pct !== null) ||
      b.lastAt.localeCompare(a.lastAt));
  const byDay = new Map<string, DurabilityTurn[]>();
  for (const turn of turns) {
    const date = durabilityLocalDate(new Date(turn.at));
    const entries = byDay.get(date) ?? [];
    entries.push(turn);
    byDay.set(date, entries);
  }
  type DailyQuota = Pick<DurabilityQuotaSample,
    "provider" | "windowId" | "source" | "at" | "usedPercent" | "resetAt"> &
    { scopedAccount: boolean; foreignDevice: boolean; unverifiedScope: boolean };
  const dailyQuotas = new Map<string, Map<number, DailyQuota>>();
  for (const [index, { samples }] of series.entries()) {
    for (const sample of samples) {
      const day = durabilityLocalDate(new Date(sample.at));
      if (!byDay.has(day)) byDay.set(day, []);
      const rows = dailyQuotas.get(day) ?? new Map<number, DailyQuota>();
      const { provider, windowId, source, at, usedPercent, resetAt, scope } = sample;
      const previous = rows.get(index);
      if (!previous || previous.at < at) {
        rows.set(index, { provider, windowId, source, at, usedPercent, resetAt,
          scopedAccount: scope !== null, foreignDevice: sample.foreignDevice === true,
          unverifiedScope: sample.unverifiedScope === true,
        });
      }
      dailyQuotas.set(day, rows);
    }
  }
  return {
    schemaVersion: 1 as const, generatedAt, from, days,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    attribution: "local-machine" as const, multiMachineCaveat: MULTI_MACHINE_CAVEAT,
    mixBasis: "uncached input + cache writes + output",
    coverage: input.coverage ?? [], invalidHistoryLines: input.invalidHistoryLines ?? 0,
    ...rollup(turns), events: turns.length,
    daily: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, events: entries.length, ...rollup(entries),
        quotaSnapshots: [...(dailyQuotas.get(date)?.values() ?? [])],
      })),
    windows,
  };
}

export type DurabilityReport = ReturnType<typeof buildDurabilityReport>;
