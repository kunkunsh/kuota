// Correlates local token counters and quota observations without accessing the host.
import type { AgentTokens } from "./agent-usage.js";
import type { QuotaHistoryEventV1, WindowSemantics } from "./history/schema.js";
import { CAPABILITY_CATALOG, compareCapability, freshInput, modelCapability } from "./capability.js";
import type { ClaudeResetNotice, ResetBoundary } from "./quota-epochs.js";
import { windowPace } from "./metrics/pace.js";
import { sha256Hex } from "./hash.js";
import { detectActualPlanTier, type ActualPlanTier } from "./plan-tiers.js";
import type { DurabilityInsights } from "./durability-insights.js";

const DAY = 86_400_000;
const EARLIEST_DATE = "0000-01-01T00:00:00.000Z";
const HOUR = 3_600_000;
const RESET_JITTER_MS = 60_000;
const SATURATION = 99.5;
const MIN_CAPACITY_POINTS = 10;
const IDLE_GAP_MS = 10 * 60_000;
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
  "Token counters come from this machine. Account quota can include other machines, clients and accounts. Idle gaps estimate some of that burn. Overlapping activity is unmeasured. Capacity is an estimate for the observed model mix.";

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

function withFreshInput(tokens: AgentTokens) {
  return { ...tokens, freshInput: freshInput(tokens), uncachedInput: tokens.input };
}

/** Cache reads and reasoning are excluded from mix weighting. Reasoning is part of output. */
function uncachedWork(tokens: AgentTokens): number {
  return freshInput(tokens) + tokens.output;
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
  freshInput: number;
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
    freshInput: freshInput(row.tokens), uncachedInput: row.tokens.input,
    cacheRead: row.tokens.cacheRead, cacheCreate: row.tokens.cacheWrite,
    output: row.tokens.output, reasoning: row.tokens.reasoning,
    capabilityTier: modelCapability(row.model)?.tier ?? null, solWeight: modelCapability(row.model)?.weight ?? null,
    modelMixShare: work === 0 ? 0 : uncachedWork(row.tokens) / work,
  })).sort((a, b) => b.modelMixShare - a.modelMixShare || a.model.localeCompare(b.model));
  return { totals: withFreshInput(totals), models, turns: turns.length, sessions: sessions.size };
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
    if (sample.windowId.startsWith("claude-gpt.")) return /^(claude|gpt)[-.]/.test(model);
    return false;
  }
  if (["session", "session.5h", "five_hour", "5h", "weekly.all"].includes(sample.windowId)) return true;
  const tier = /^weekly\.(opus|sonnet|fable)$/.exec(sample.windowId)?.[1];
  return tier !== undefined && model.split(/[-.]/).includes(tier);
}

function epochContains(sample: DurabilityQuotaSample, at: number): boolean {
  if (sample.source === "claude-desktop") {
    const start = sample.startAt ? Date.parse(sample.startAt) : NaN;
    const end = sample.resetAt ? Date.parse(sample.resetAt) : start + (sample.durationMs ?? 0);
    return sample.durationMs !== null && at >= start && at < end;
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
  overlapping: boolean;
}

function durationNear(duration: number | null, target: number): boolean {
  return duration !== null && Math.abs(duration - target) <= RESET_JITTER_MS;
}

function epochStartAt(sample: DurabilityQuotaSample): string | null {
  if (sample.source === "claude-desktop") return sample.startAt;
  if (!sample.resetAt || sample.durationMs === null || sample.semantics !== "fixed") return null;
  return new Date(Date.parse(sample.resetAt) - sample.durationMs).toISOString();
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

interface QuotaGap { from: string; to: string; points: number }
type TimeRange = Pick<QuotaGap, "from" | "to">;

function movements(samples: readonly DurabilityQuotaSample[]) {
  return samples.slice(1).flatMap((sample, index) => {
    const previous = samples[index]!;
    const points = sample.usedPercent - previous.usedPercent;
    return points > 0 ? [{ from: previous.at, to: sample.at, points,
      beforeRemaining: 100 - previous.usedPercent, afterRemaining: 100 - sample.usedPercent }] : [];
  });
}

function foreignBurnGaps(gains: ReturnType<typeof movements>, turns: readonly DurabilityTurn[]) {
  const gaps = gains.map((gap) => {
    const work = turns.slice(afterTimestamp(turns, gap.from), afterTimestamp(turns, gap.to))
      .reduce((sum, turn) => sum + uncachedWork(turn.tokens), 0);
    return { ...gap, work, elapsed: Date.parse(gap.to) - Date.parse(gap.from) };
  });
  const activeRates = gaps.filter(({ work }) => work > 0).map(({ work, points }) => work / points)
    .sort((a, b) => a - b);
  const activeRate = activeRates[Math.floor(activeRates.length / 2)] ?? 0;
  return gaps.filter(({ elapsed, work, points }) =>
    elapsed > IDLE_GAP_MS && (work === 0 || work < 0.1 * points * activeRate))
    .map(({ from, to, points, beforeRemaining, afterRemaining }) => ({ from, to, points, beforeRemaining, afterRemaining }));
}

function capacitySteps(samples: readonly DurabilityQuotaSample[], turns: readonly DurabilityTurn[],
  excluded: readonly QuotaGap[]) {
  const first = samples[0];
  if (!first) return [];
  const excludedByAt = new Map(excluded.map(({ to, points }) => [to, points]));
  const models = new Map<string, AgentTokens>();
  let previousPoints = first.usedPercent;
  let excludedPoints = 0;
  let cursor = 0;
  const steps = [];
  for (const sample of samples.slice(1)) {
    excludedPoints += excludedByAt.get(sample.at) ?? 0;
    for (; cursor < turns.length && turns[cursor]!.at <= sample.at; cursor++) {
      const turn = turns[cursor]!;
      models.set(turn.model, add(models.get(turn.model) ?? zeroTokens(), turn.tokens));
    }
    const points = sample.usedPercent - excludedPoints;
    if (points <= previousPoints) continue;
    previousPoints = points;
    const totals = compareCapability([...models].map(([model, tokens]) => ({ model, tokens })));
    steps.push({ points: points - first.usedPercent, raw: totals.raw, tierSA: totals.tierSA, solEq: totals.solEquivalent });
  }
  return steps;
}

function windowSummary({ samples, ambiguousOverlap, ambiguousFullEpoch, overlapping }: QuotaSeries,
  turns: readonly DurabilityTurn[], from: string, fiveHourSaturation: readonly TimeRange[],
  actualPlanTier: ActualPlanTier = detectActualPlanTier(samples[0]!.provider)) {
  const first = samples[0]!;
  const tail = samples.at(-1)!;
  const comparable = samples.filter((sample) => epochContains(sample, Date.parse(sample.at)));
  const baseline = comparable[0];
  let latest = baseline;
  let ignoredRegressions = 0;
  const accepted: DurabilityQuotaSample[] = [];
  const timeline: { at: string; usedPercent: number }[] = [];
  for (const sample of comparable) {
    if (latest && sample.usedPercent < latest.usedPercent) {
      ignoredRegressions += 1;
      continue;
    }
    accepted.push(sample);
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
  const saturation = accepted.findIndex((sample) => sample.usedPercent >= SATURATION);
  const end = saturation < 0 ? latest : accepted[saturation]!;
  const estimateSamples = saturation < 0 ? accepted : accepted.slice(0, saturation + 1);
  const hours = baseline && end ? (Date.parse(end.at) - Date.parse(baseline.at)) / HOUR : 0;
  const deltaPoints = hours > 0 && end && baseline ? end.usedPercent - baseline.usedPercent : null;
  const canPair = !overlapping && !ambiguousOverlap && !first.unverifiedScope && !first.foreignDevice && first.scope === null;
  const candidates = !canPair || deltaPoints === null || !baseline || !end ? [] :
    turns.slice(afterTimestamp(turns, baseline.at), afterTimestamp(turns, end.at))
      .filter((turn) => poolMatches(first, turn));
  const gains = movements(estimateSamples);
  const intersects = (gap: TimeRange) => fiveHourSaturation.some((range) => gap.from < range.to && gap.to > range.from);
  const blockedGaps = canPair ? gains.filter(intersects) : [];
  const excludedFiveHourPoints = blockedGaps.reduce((sum, gap) => sum + gap.points, 0);
  const foreignBurn = canPair ? foreignBurnGaps(gains.filter((gap) => !intersects(gap)), candidates) : [];
  const foreignBurnPoints = foreignBurn.reduce((sum, gap) => sum + gap.points, 0);
  const basisPoints = deltaPoints === null ? null : Math.max(0, deltaPoints - excludedFiveHourPoints - foreignBurnPoints);
  const excluded = [...blockedGaps, ...foreignBurn];
  const excludedTimes = [...excluded, ...fiveHourSaturation];
  const omitted = (turn: DurabilityTurn) => excludedTimes.some(({ from, to }) => turn.at > from && turn.at <= to);
  const paired = candidates.filter((turn) => !omitted(turn));
  const { totals, models } = rollup(paired);
  const tokensPer1Pct = basisPoints !== null && basisPoints >= MIN_CAPACITY_POINTS && paired.length > 0
    ? withFreshInput(scale(totals, 1 / basisPoints)) : null;
  const durationMs = observation.durationMs;
  const isWeekly = durationNear(durationMs, 7 * DAY);
  const distinctReadings = new Set(estimateSamples.map((sample) => sample.usedPercent)).size;
  const attributablePoints = (deltaPoints ?? 0) - excludedFiveHourPoints;
  const foreignShare = attributablePoints > 0 ? foreignBurnPoints / attributablePoints : 0;
  const confidence: DurabilityConfidence = tokensPer1Pct === null ? "none"
    : distinctReadings >= 3 && foreignShare < 0.15 && ignoredRegressions === 0 && saturation < 0 ? "moderate" : "low";

  const fullStart = isWeekly && !first.epochBoundary?.impliedRatio && (
    (observation.provider === "antigravity" && ["gemini.weekly", "claude-gpt.weekly"].includes(observation.windowId)) ||
    (observation.source === "claude-desktop" && observation.epochBoundary?.kind === "standard" &&
      observation.epochBoundary.afterRemaining === 100))
    ? epochStartAt(observation) : null;
  const fullPoints = end ? end.usedPercent - foreignBurnPoints - excludedFiveHourPoints : 0;
  const fullTurns = fullStart && fullStart >= from && end && end.at > fullStart &&
    fullPoints >= MIN_CAPACITY_POINTS && canPair && !ambiguousFullEpoch
    && (!baseline || !intersects({ from: fullStart, to: baseline.at }))
    ? turns.slice(afterTimestamp(turns, fullStart), afterTimestamp(turns, end.at))
        .filter((turn) => poolMatches(observation, turn) && !omitted(turn))
    : [];
  const full = rollup(fullTurns);
  const fullEpoch = fullTurns.length && end && fullStart ? {
    startAt: fullStart,
    lastAt: end.at,
    usedPercent: end.usedPercent,
    basisPoints: fullPoints,
    basis: observation.provider === "antigravity" ? "inferred-fixed-window-zero" as const : "observed-zero-sample" as const,
    confidence: "low" as const,
    pairedEvents: fullTurns.length,
    totals: full.totals, models: full.models, foreignBurnPoints,
    foreignShare: end.usedPercent > excludedFiveHourPoints ? foreignBurnPoints / (end.usedPercent - excludedFiveHourPoints) : 0,
    saturated: saturation >= 0,
    projectedWeeklyTokens: withFreshInput(scale(full.totals, 100 / fullPoints)),
    capability: compareCapability(full.models, 100 / fullPoints),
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
  const epochStart = epochStartAt(observation);
  return {
    provider: first.provider, windowId: canonicalPool(first), source: first.source,
    scopedAccount: first.scope !== null, accountScope: first.scope === null ? null : sha256Hex(first.scope),
    unverifiedScope: first.unverifiedScope === true,
    foreignDevice: first.foreignDevice === true, ambiguousOverlap, ambiguousFullEpoch, overlapping,
    resetAt: observation.resetAt, durationMs, epochStartAt: epochStart,
    epochId: observation.resetAt ?? observation.epochId ?? epochStart ?? first.at,
    segmentId: first.epochBoundary?.at ?? first.boundary?.at ?? epochStart ?? first.at,
    boundary: first.epochBoundary ?? first.boundary ?? null,
    firstAt: baseline?.at ?? first.at, lastAt: observation.at,
    firstUsedPercent: baseline?.usedPercent ?? first.usedPercent, usedPercent: observation.usedPercent,
    sampleCount: samples.length, distinctReadings, ignoredRegressions,
    deltaPoints, basisPoints, foreignBurn, foreignBurnPoints, foreignShare, excludedFiveHourPoints,
    capacitySteps: first.provider === "codex" && isWeekly && canPair
      ? capacitySteps(estimateSamples, paired, excluded) : [],
    firstSaturationAt: saturation < 0 ? null : end!.at,
    burnRatePctPerHour: deltaPoints === null ? null : deltaPoints / hours,
    whitePaceDeltaPoints: pace?.deltaPoints ?? null,
    confidence, totals, models, pairedEvents: paired.length, tokensPer1Pct,
    projectedWeeklyTokens: isWeekly && tokensPer1Pct ? withFreshInput(scale(tokensPer1Pct, 100)) : null,
    observedInterval: {
      from: baseline?.at ?? first.at, to: end?.at ?? observation.at, pairedEvents: paired.length,
      capability: compareCapability(models),
      weeklyCapacityCapability: isWeekly && tokensPer1Pct !== null && basisPoints !== null
        ? compareCapability(models, 100 / basisPoints) : null,
    },
    fullEpoch,
    actualPlanTier,
    timeline: timeline.length ? timeline : samples.map(({ at, usedPercent }) => ({ at, usedPercent })),
  };
}

function canonicalPool(sample: DurabilityQuotaSample): string {
  if (sample.provider !== "codex" || !["primary", "secondary"].includes(sample.windowId)) {
    return sample.windowId;
  }
  if (durationNear(sample.durationMs, 7 * DAY)) return "weekly";
  if (durationNear(sample.durationMs, 5 * HOUR)) return "5h";
  if (sample.durationMs && sample.durationMs % 60_000 === 0) return `${sample.durationMs / 60_000}m`;
  return sample.windowId;
}

function splitDiscontinuities(points: DurabilityQuotaSample[]): DurabilityQuotaSample[][] {
  if (points[0]?.semantics !== "fixed" || points[0].source === "claude-desktop") return [points];
  const segments: DurabilityQuotaSample[][] = [];
  let start = 0;
  let lowStart = 0;
  let lowCount = 0;
  let peak = points[0].usedPercent;
  for (const [index, point] of points.entries()) {
    if (point.usedPercent > peak - 5) {
      peak = Math.max(peak, point.usedPercent);
      lowCount = 0;
      continue;
    }
    if (lowCount === 0) lowStart = index;
    if (point.at === points[index - 1]?.at) continue;
    lowCount += 1;
    if (lowCount !== 3) continue;
    const first = points[lowStart]!;
    const boundary: ResetBoundary = {
      at: first.at, kind: first.usedPercent === 0 ? "extra" : "partial", source: "observed-discontinuity",
      beforeRemaining: 100 - peak, afterRemaining: 100 - first.usedPercent,
      ...(first.usedPercent > 0 ? { impliedRatio: peak / first.usedPercent } : {}),
    };
    segments.push(points.slice(start, lowStart));
    points[lowStart] = { ...first, boundary, epochBoundary: boundary, epochId: first.at };
    start = lowStart;
    peak = Math.max(...points.slice(lowStart, index + 1).map((sample) => sample.usedPercent));
    lowCount = 0;
  }
  if (start < points.length) segments.push(points.slice(start));
  return segments;
}

function groupQuotaSeries(quota: readonly DurabilityQuotaSample[]): QuotaSeries[] {
  const groups = new Map<string, DurabilityQuotaSample[]>();
  for (const sample of quota) {
    const key = JSON.stringify([
      sample.provider, canonicalPool(sample), sample.source, sample.seriesKey, sample.scope,
      sample.semantics, durationNear(sample.durationMs, 7 * DAY) ? 7 * DAY
        : durationNear(sample.durationMs, 5 * HOUR) ? 5 * HOUR : sample.durationMs,
      sample.source === "claude-desktop" || !sample.resetAt ? sample.epochId : "reset-timeline",
    ]);
    const group = groups.get(key) ?? [];
    group.push(sample);
    groups.set(key, group);
  }
  const allSeries = [...groups.values()].flatMap((samples) => {
    const clusters: { anchor: number; samples: DurabilityQuotaSample[] }[] = [];
    for (const sample of samples.sort((a, b) => Date.parse(a.resetAt ?? "") - Date.parse(b.resetAt ?? ""))) {
      const reset = sample.resetAt ? Date.parse(sample.resetAt) : 0;
      const last = clusters.at(-1);
      if (last && reset - last.anchor <= RESET_JITTER_MS) last.samples.push(sample);
      else clusters.push({ anchor: reset, samples: [sample] });
    }
    return clusters.flatMap(({ samples, anchor }) => {
      const atAscending = samples.sort((a, b) => a.at.localeCompare(b.at) || a.usedPercent - b.usedPercent);
      const resetAt = anchor > 0 ? new Date(anchor).toISOString() : null;
      const points = [...new Map(atAscending.map((sample) => [sample.at, { ...sample,
        resetAt: sample.source === "claude-desktop" ? sample.resetAt : resetAt,
        windowId: canonicalPool(sample),
      }])).values()];
      return splitDiscontinuities(points).flatMap((points) => {
      const representative = points[0];
      if (!representative) return [];
      const valid = points.filter((sample) => epochContains(sample, Date.parse(sample.at)));
      const first = valid[0];
      const lastIncrease = first && valid.reduce<DurabilityQuotaSample | undefined>(
        (previous, sample) => sample.usedPercent > first.usedPercent ? sample : previous, undefined,
      );
      const latest = valid.at(-1);
      const start = latest && epochStartAt(latest);
      const fullRange = latest?.provider === "antigravity" && start && durationNear(latest.durationMs, 7 * DAY)
        ? { from: start, to: latest.at }
        : latest?.source === "claude-desktop" && latest.startAt && latest.epochBoundary?.kind === "standard"
          ? { from: latest.startAt, to: latest.at } : null;
      return [{
        samples: points, representative, anchor, fullRange,
        movingRange: first && lastIncrease ? { from: first.at, to: lastIncrease.at } : null,
      }];
      });
    });
  });
  const native = allSeries.filter((entry) => entry.representative.source === "codex-session");
  const series = allSeries.filter(({ representative, anchor }) =>
    representative.provider !== "codex" || !representative.mirrorsSession ||
    representative.scope !== null || representative.foreignDevice || !representative.resetAt ||
    !native.some((entry) => canonicalPool(entry.representative) === canonicalPool(representative) &&
      Math.abs(entry.anchor - anchor) <= RESET_JITTER_MS && entry.samples[0]?.at !== entry.samples.at(-1)?.at),
  );
  const pool = (sample: DurabilityQuotaSample) => `${sample.provider}:${canonicalPool(sample)}`;
  const knownLocal = (sample: DurabilityQuotaSample) =>
    sample.scope === null && !sample.foreignDevice && !sample.unverifiedScope;
  const overlaps = (a: { from: string; to: string } | null, b: { from: string; to: string } | null) =>
    a !== null && b !== null && a.from < b.to && b.from < a.to;
  const byPool = new Map<string, typeof series>();
  for (const entry of series) {
    if (!knownLocal(entry.representative)) continue;
    const name = pool(entry.representative);
    const rows = byPool.get(name) ?? [];
    rows.push(entry);
    byPool.set(name, rows);
  }
  const isolated = ({ samples, representative, anchor }: typeof series[number]) => {
    const last = samples.at(-1)!;
    return representative.provider === "codex" && durationNear(representative.durationMs, 7 * DAY) &&
      !representative.boundary && anchor > 0 && Date.parse(last.at) - Date.parse(representative.at) <= 2 * HOUR &&
      (byPool.get(pool(representative)) ?? []).some((other) => other.anchor > 0 && other.anchor !== anchor &&
        other.representative.source === representative.source && other.representative.seriesKey === representative.seriesKey &&
        other.representative.at < representative.at && other.anchor > Date.parse(last.at) &&
        (other.samples.at(-1)!.at >= last.at || other.samples.at(-1)!.usedPercent >= SATURATION));
  };
  const isolatedSeries = new Set(series.filter(isolated));
  return series.map((entry) => {
    const { samples, representative, movingRange, fullRange } = entry;
    const competing = knownLocal(representative)
      ? (byPool.get(pool(representative)) ?? []).filter((other) => other !== entry && !isolatedSeries.has(other))
      : [];
    return {
      samples, overlapping: isolatedSeries.has(entry),
      ambiguousOverlap: competing.some((other) => overlaps(movingRange, other.movingRange)),
      ambiguousFullEpoch: competing.some((other) => overlaps(fullRange, other.fullRange ?? other.movingRange)),
    };
  });
}

function quotaFamily(sample: DurabilityQuotaSample) {
  return sample.provider === "antigravity" ? sample.windowId.split(".")[0] : sample.provider;
}

function sessionSaturation(series: readonly QuotaSeries[]) {
  const ranges = new Map<string, TimeRange[]>();
  for (const entry of series) {
    const first = entry.samples[0]!;
    if (!durationNear(first.durationMs, 5 * HOUR) || first.scope !== null || first.foreignDevice || first.unverifiedScope ||
        (first.provider === "antigravity" && !["gemini", "claude-gpt"].includes(quotaFamily(first))) ||
        (first.provider === "claude" && !["session", "session.5h", "five_hour", "5h"].includes(first.windowId)) ||
        entry.ambiguousOverlap || entry.overlapping) continue;
    const saturation = entry.samples.find((sample) => sample.usedPercent >= SATURATION && epochContains(sample, Date.parse(sample.at)));
    if (!saturation) continue;
    const laterLow = series.find((candidate) => candidate.samples[0]?.boundary &&
      candidate.samples[0].source === first.source && candidate.samples[0].seriesKey === first.seriesKey &&
      candidate.samples[0].provider === first.provider && candidate.samples[0].windowId === first.windowId &&
      candidate.samples[0].scope === first.scope && candidate.samples[0].resetAt === first.resetAt &&
      candidate.samples[0].at > saturation.at)?.samples[0]?.at;
    const to = laterLow && (!saturation.resetAt || laterLow < saturation.resetAt) ? laterLow : saturation.resetAt;
    if (!to || to <= saturation.at) continue;
    const family = quotaFamily(first);
    const samples = ranges.get(family) ?? [];
    samples.push({ from: saturation.at, to });
    ranges.set(family, samples);
  }
  return ranges;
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
  insights?: DurabilityInsights | null;
  planTierOverrides?: Partial<Record<DurabilityProvider, string | number | Partial<ActualPlanTier>>>;
  providerMetadata?: Partial<Record<DurabilityProvider, {
    rateLimitTier?: string | null;
    planType?: string | null;
    serviceTier?: string | null;
    monthlyPriceUsd?: number | null;
  }>>;
}) {
  const { days, now } = input;
  const actualPlanTiers: Record<DurabilityProvider, ActualPlanTier> = {
    codex: detectActualPlanTier("codex", {
      insights: input.insights,
      override: input.planTierOverrides?.codex,
      localMetadata: input.providerMetadata?.codex,
      configOverrides: input.planTierOverrides as Record<string, string | number | null>,
    }),
    claude: detectActualPlanTier("claude", {
      insights: input.insights,
      override: input.planTierOverrides?.claude,
      localMetadata: input.providerMetadata?.claude,
      configOverrides: input.planTierOverrides as Record<string, string | number | null>,
    }),
    antigravity: detectActualPlanTier("antigravity", {
      insights: input.insights,
      override: input.planTierOverrides?.antigravity,
      localMetadata: input.providerMetadata?.antigravity,
      configOverrides: input.planTierOverrides as Record<string, string | number | null>,
    }),
  };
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
  const saturation = sessionSaturation(series);
  const summaries = series.map((entry) => {
    const first = entry.samples[0]!;
    const excluded = durationNear(first.durationMs, 7 * DAY) ? saturation.get(quotaFamily(first)) ?? [] : [];
    return windowSummary(entry, turns, rangeStart, excluded, actualPlanTiers[first.provider]);
  });
  const windows = [...summaries].sort((a, b) => Number(b.tokensPer1Pct !== null) - Number(a.tokensPer1Pct !== null) ||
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
    schemaVersion: 2 as const, generatedAt, from, days,
    capabilityCatalog: CAPABILITY_CATALOG,
    capability: compareCapability(usage.models),
    sources: input.sources ?? [],
    resetNotices: input.resetNotices?.filter((notice) => notice.at <= generatedAt &&
      (within(notice.at) || within(notice.resetAt))) ?? [],
    resetTimelines: quotaResetTimelines(series.map((entry, index) => ({ ...entry, foreignBurn: summaries[index]!.foreignBurn })), from),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    attribution: "local-machine" as const, multiMachineCaveat: MULTI_MACHINE_CAVEAT,
    mixBasis: "fresh input (uncached input + cache writes) + output",
    coverage: input.coverage ?? [], invalidHistoryLines: input.invalidHistoryLines ?? 0,
    ...usage, events: turns.length,
    daily: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, events: entries.length, ...rollup(entries),
        quotaSnapshots: [...(dailyQuotas.get(date)?.values() ?? [])],
      })),
    actualPlanTiers,
    windows,
  };
}

export type DurabilityReport = ReturnType<typeof buildDurabilityReport>;

function quotaResetTimelines(series: readonly (QuotaSeries & { foreignBurn: ReturnType<typeof foreignBurnGaps> })[], from: string) {
  const groups = new Map<string, (typeof series)[number][]>();
  for (const entry of series) {
    const { samples } = entry;
    const first = samples[0];
    if (!first || first.scope !== null || first.foreignDevice) continue;
    const pool = canonicalPool(first);
    if (!(first.provider === "codex" && pool === "weekly") &&
        !(first.provider === "claude" && pool === "weekly.all") &&
        !(first.provider === "antigravity" && ["gemini.weekly", "claude-gpt.weekly"].includes(pool))) continue;
    const key = JSON.stringify([first.provider, pool, first.source, first.seriesKey, first.unverifiedScope]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()].map((epochs) => {
    epochs.sort((a, b) => a.samples[0]!.at.localeCompare(b.samples[0]!.at));
    const source = epochs[0]!.samples[0]!;
    const fixedSamples = epochs.map(({ samples }) => {
      const comparable = samples.filter((sample) => epochContains(sample, Date.parse(sample.at)));
      return comparable.length ? comparable : samples;
    });
    const resets = new Map<string, ResetBoundary>();
    const traces = fixedSamples.flatMap((samples, index) => {
      const first = samples[0]!;
      if (epochs[index]!.overlapping) {
        resets.set(first.at, { at: first.at, kind: "overlapping", source: "fixed-window-start",
          beforeRemaining: null, afterRemaining: 100 - first.usedPercent });
        return [];
      }
      if (first.boundary) resets.set(first.boundary.at, first.boundary);
      else if (first.provider !== "claude" && first.resetAt && first.semantics === "fixed" &&
          durationNear(first.durationMs, 7 * DAY) && epochContains(first, Date.parse(first.at))) {
        const start = Date.parse(epochStartAt(first)!);
        const predecessors = fixedSamples.slice(0, index).flatMap((candidate, candidateIndex) => {
          const last = candidate.at(-1);
          if (!last?.resetAt || last.resetAt === first.resetAt || epochs[candidateIndex]!.overlapping ||
              !epochContains(last, Date.parse(last.at))) return [];
          return [{ last, reset: Date.parse(last.resetAt) }];
        });
        const previous = predecessors.filter(({ reset }) => reset <= Date.parse(first.at) && Math.abs(reset - start) <= 2 * HOUR)
          .sort((a, b) => Math.abs(a.reset - start) - Math.abs(b.reset - start))[0];
        if (previous) {
          const at = new Date(previous.reset).toISOString();
          if (at >= from) resets.set(at, {
            at, kind: "standard", source: "fixed-window-reset",
            beforeRemaining: 100 - previous.last.usedPercent, afterRemaining: 100,
          });
        } else {
          const at = new Date(start).toISOString();
          if (at >= from && !resets.has(at)) resets.set(at, {
            at, kind: predecessors.length ? "extra" : "standard",
            source: predecessors.length ? "fixed-window-reset" : "fixed-window-start",
            beforeRemaining: predecessors.at(-1) ? 100 - predecessors.at(-1)!.last.usedPercent : null,
            afterRemaining: 100,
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
      return [points];
    });
    return {
      provider: source.provider, windowId: canonicalPool(source), source: source.source,
      unverifiedScope: source.unverifiedScope === true, traces, foreignBurn: epochs.flatMap((epoch) => epoch.foreignBurn),
      resets: [...resets.values()].sort((a, b) => a.at.localeCompare(b.at)),
    };
  }).sort((a, b) => b.resets.length - a.resets.length || a.provider.localeCompare(b.provider));
}
