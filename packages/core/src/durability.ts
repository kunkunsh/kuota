// Correlates local token counters and quota observations without accessing the host.
import type { AgentTokens } from "./agent-usage.js";
import type { QuotaHistoryEventV1, WindowSemantics } from "./history/schema.js";
import { CAPABILITY_CATALOG, compareCapability, modelCapability } from "./capability.js";
import type { ClaudeResetNotice, ResetBoundary } from "./quota-epochs.js";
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
  source: "journal" | "codex-session" | "codex-archive" | "claude-desktop";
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
  boundary?: ResetBoundary;
  epochBoundary?: ResetBoundary;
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

export interface DurabilitySource {
  provider: DurabilityProvider;
  kind: "tokens" | "quota" | "reset-notices";
  path: string;
  method: string;
  sampleCount: number;
  latestObservationAt: string | null;
  filesScanned?: number;
  readFailures?: number;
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
  capabilityTier: "S" | "A" | "B" | null;
  solWeight: number | null;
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
    capabilityTier: modelCapability(row.model)?.tier ?? null, solWeight: modelCapability(row.model)?.weight ?? null,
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
    if (sample.windowId.startsWith("claude-gpt.")) return /^claude[-.]/.test(model);
    return false;
  }
  if (["session", "session.5h", "five_hour", "5h", "weekly.all"].includes(sample.windowId)) return true;
  const tier = /^weekly\.(opus|sonnet|fable)$/.exec(sample.windowId)?.[1];
  return tier !== undefined && model.split(/[-.]/).includes(tier);
}

function epochContains(sample: DurabilityQuotaSample, at: number): boolean {
  if (sample.source === "claude-desktop") {
    const start = sample.startAt ? Date.parse(sample.startAt) : NaN;
    return sample.durationMs !== null && at >= start && at < start + sample.durationMs;
  }
  if (!sample.resetAt || sample.semantics === "unknown" || sample.semantics === "rolling") return false;
  const reset = Date.parse(sample.resetAt);
  const start = sample.startAt ? Date.parse(sample.startAt)
    : sample.durationMs ? reset - sample.durationMs : NaN;
  return at >= start && at < reset;
}

interface QuotaSeries {
  samples: DurabilityQuotaSample[];
  ambiguousOverlap: boolean;
  ambiguousFullEpoch: boolean;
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

function windowSummary({ samples, ambiguousOverlap, ambiguousFullEpoch }: QuotaSeries, turns: readonly DurabilityTurn[], from: string) {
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
  const epochStart = observation.provider === "antigravity" && durationMs === 7 * DAY &&
    ["gemini.weekly", "claude-gpt.weekly"].includes(observation.windowId) &&
    observation.semantics === "fixed" && observation.resetAt
      ? new Date(Date.parse(observation.resetAt) - durationMs).toISOString()
      : observation.source === "claude-desktop" && observation.epochBoundary?.kind === "standard"
        ? observation.startAt : null;
  const fullTurns = epochStart && epochStart >= from && durationMs === 7 * DAY && latest &&
    latest.at > epochStart && latest.usedPercent > 0 && !ambiguousOverlap && !ambiguousFullEpoch &&
    (observation.source !== "claude-desktop" || Date.parse(latest.at) - Date.parse(epochStart) <= 7 * DAY)
    ? turns.slice(afterTimestamp(turns, epochStart), afterTimestamp(turns, latest.at))
        .filter((turn) => poolMatches(observation, turn))
    : [];
  const full = rollup(fullTurns);
  const fullEpoch = fullTurns.length && latest && epochStart ? {
    startAt: epochStart,
    lastAt: latest.at,
    usedPercent: latest.usedPercent,
    basis: observation.provider === "antigravity" ? "inferred-fixed-window-zero" as const : "observed-zero-sample" as const,
    confidence: "low" as const,
    pairedEvents: fullTurns.length,
    totals: full.totals,
    projectedWeeklyTokens: scale(full.totals, 100 / latest.usedPercent),
    capability: compareCapability(full.models, 100 / latest.usedPercent),
  } : null;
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
    scopedAccount: first.scope !== null, unverifiedScope: first.unverifiedScope === true, foreignDevice: first.foreignDevice === true, ambiguousOverlap, ambiguousFullEpoch, resetAt: observation.resetAt, durationMs,
    firstAt: baseline?.at ?? first.at, lastAt: observation.at,
    firstUsedPercent: baseline?.usedPercent ?? first.usedPercent, usedPercent: observation.usedPercent,
    sampleCount: samples.length, ignoredRegressions, deltaPoints, burnRatePctPerHour: deltaPoints === null ? null : deltaPoints / hours,
    whitePaceDeltaPoints: pace?.deltaPoints ?? null,
    confidence, totals, models, pairedEvents: paired.length, tokensPer1Pct,
    projectedWeeklyTokens: durationMs === 7 * DAY && tokensPer1Pct ? scale(tokensPer1Pct, 100) : null,
    observedInterval: {
      from: baseline?.at ?? first.at, to: observation.at, pairedEvents: paired.length,
      capability: compareCapability(models),
      weeklyCapacityCapability: durationMs === 7 * DAY && tokensPer1Pct !== null && deltaPoints !== null
        ? compareCapability(models, 100 / deltaPoints) : null,
    },
    fullEpoch,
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
      sample.semantics, sample.durationMs, sample.provider === "codex" && sample.source !== "journal" && sample.resetAt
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
      const latest = valid.at(-1);
      const fullRange = latest?.provider === "antigravity" && latest.resetAt && latest.durationMs === 7 * DAY
        ? { from: new Date(Date.parse(latest.resetAt) - latest.durationMs).toISOString(), to: latest.at }
        : latest?.source === "claude-desktop" && latest.startAt && latest.epochBoundary?.kind === "standard"
          ? { from: latest.startAt, to: latest.at } : null;
      return [{
        samples: points, representative, anchor, fullRange,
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
  const pool = (sample: DurabilityQuotaSample) => `${sample.provider}:${canonicalPool(sample)}`;
  const knownLocal = (sample: DurabilityQuotaSample) =>
    sample.scope === null && !sample.foreignDevice && !sample.unverifiedScope;
  const overlaps = (a: { from: string; to: string } | null, b: { from: string; to: string } | null) =>
    a !== null && b !== null && a.from < b.to && b.from < a.to;
  return series.map(({ samples, representative, movingRange, fullRange }, index) => {
    const competing = knownLocal(representative)
      ? series.filter((other, candidate) => candidate !== index && knownLocal(other.representative) &&
          pool(representative) === pool(other.representative))
      : [];
    return {
      samples,
      ambiguousOverlap: competing.some((other) => overlaps(movingRange, other.movingRange)),
      ambiguousFullEpoch: competing.some((other) => overlaps(fullRange, other.fullRange ?? other.movingRange)),
    };
  });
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
  sources?: readonly DurabilitySource[];
  resetNotices?: readonly ClaudeResetNotice[];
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
  const windows = series.map((series) => windowSummary(series, turns, rangeStart))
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
  const usage = rollup(turns);
  return {
    schemaVersion: 1 as const, generatedAt, from, days,
    capabilityCatalog: CAPABILITY_CATALOG,
    capability: compareCapability(usage.models),
    sources: input.sources ?? [],
    resetNotices: input.resetNotices?.filter((notice) => within(notice.at)) ?? [],
    resetTimelines: quotaResetTimelines(series, from),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    attribution: "local-machine" as const, multiMachineCaveat: MULTI_MACHINE_CAVEAT,
    mixBasis: "uncached input + cache writes + output",
    coverage: input.coverage ?? [], invalidHistoryLines: input.invalidHistoryLines ?? 0,
    ...usage, events: turns.length,
    daily: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, events: entries.length, ...rollup(entries),
        quotaSnapshots: [...(dailyQuotas.get(date)?.values() ?? [])],
      })),
    windows,
  };
}

export type DurabilityReport = ReturnType<typeof buildDurabilityReport>;

function quotaResetTimelines(series: readonly QuotaSeries[], from: string) {
  const groups = new Map<string, DurabilityQuotaSample[][]>();
  for (const { samples } of series) {
    const first = samples[0];
    if (!first || first.scope !== null || first.foreignDevice) continue;
    const pool = canonicalPool(first);
    if (!(first.provider === "codex" && pool === "weekly") &&
        !(first.provider === "claude" && pool === "weekly.all") &&
        !(first.provider === "antigravity" && ["gemini.weekly", "claude-gpt.weekly"].includes(pool))) continue;
    const key = JSON.stringify([first.provider, pool, first.source, first.seriesKey, first.unverifiedScope]);
    const group = groups.get(key) ?? [];
    group.push(samples);
    groups.set(key, group);
  }
  return [...groups.values()].map((epochs) => {
    epochs.sort((a, b) => a[0]!.at.localeCompare(b[0]!.at));
    const source = epochs[0]![0]!;
    const fixedSamples = epochs.map((samples) => {
      const comparable = samples.filter((sample) => epochContains(sample, Date.parse(sample.at)));
      return comparable.length ? comparable : samples;
    });
    const resets = new Map<string, ResetBoundary>();
    const traces = fixedSamples.map((samples) => {
      const first = samples[0]!;
      if (first.boundary) resets.set(first.boundary.at, first.boundary);
      else if (first.provider !== "claude" && first.resetAt && first.semantics === "fixed" &&
          first.durationMs === 7 * DAY && epochContains(first, Date.parse(first.at))) {
        const start = Date.parse(first.resetAt) - first.durationMs;
        const previous = fixedSamples.flatMap((candidate) => {
          const last = candidate.at(-1);
          if (!last?.resetAt || last.resetAt === first.resetAt || !epochContains(last, Date.parse(last.at))) return [];
          const reset = Date.parse(last.resetAt);
          return reset <= Date.parse(first.at) && Math.abs(reset - start) <= 2 * HOUR ? [{ last, reset }] : [];
        }).sort((a, b) => Math.abs(a.reset - start) - Math.abs(b.reset - start))[0];
        if (previous) {
          const at = new Date(previous.reset).toISOString();
          if (at >= from) resets.set(at, {
            at, kind: "standard", source: "fixed-window-reset",
            beforeRemaining: 100 - previous.last.usedPercent, afterRemaining: 100,
          });
        } else if (first.provider === "antigravity") {
          const at = new Date(start).toISOString();
          if (at >= from && !resets.has(at)) resets.set(at, {
            at, kind: "standard", source: "fixed-window-start", beforeRemaining: null, afterRemaining: 100,
          });
        }
      }
      let peak = first.usedPercent;
      const points: { at: string; remainingPercent: number }[] = [];
      for (const sample of samples) {
        if (sample.usedPercent < peak && sample.provider !== "claude") continue;
        peak = sample.usedPercent;
        const point = { at: sample.at, remainingPercent: 100 - sample.usedPercent };
        if (points.at(-1)?.remainingPercent === point.remainingPercent &&
            points.at(-2)?.remainingPercent === point.remainingPercent) points[points.length - 1] = point;
        else points.push(point);
      }
      return points;
    });
    return {
      provider: source.provider, windowId: canonicalPool(source), source: source.source,
      unverifiedScope: source.unverifiedScope === true, traces,
      resets: [...resets.values()].sort((a, b) => a.at.localeCompare(b.at)),
    };
  }).sort((a, b) => b.resets.length - a.resets.length || a.provider.localeCompare(b.provider));
}
