import { collectCredits } from "./credits-service.js";
import {
  CAPABILITY_CATALOG, DURABILITY_PROVIDERS, capacityCheckpointId, compareCapability, evaluateCapacityDrift,
  type CapacityCheckpoint, type DriftBasis, type DurabilityInsights, type DurabilityProvider,
  type DurabilityReport, type DurabilityTurn, type ResetBoundary,
} from "@kuota/core";
import { createCheckpointLedger, defaultHistoryDirectory, localJournalDeviceId, writeUsageRollup } from "@kuota/history";
import { readConfigSync, type CheckpointConfig } from "@kuota/providers";
import { defaultInsightsPath, loadDurability, loadDurabilityInsights } from "./durability-service.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Window = DurabilityReport["windows"][number];
type Model = Window["models"][number];
type RowBody = Omit<CapacityCheckpoint, "checkpointId">;
type TokenPair = NonNullable<CapacityCheckpoint["estimatedWeekly100Pct"]>["raw"];
type Step = { points: number; raw: TokenPair; tierSA: TokenPair; solEq: TokenPair };
type CheckpointWindow = Window;

interface LedgerOptions {
  directory?: string;
  now?: Date;
}

interface TakeOptions extends LedgerOptions {
  homeDirectory?: string;
  deviceId?: string;
  provider?: DurabilityProvider;
  ifDue?: boolean;
  intervalHours?: CheckpointConfig["intervalHours"];
  authorized?: () => boolean;
}

export function parseCheckpointSince(value: string | undefined, now = new Date()): string | undefined {
  if (value === undefined || value === "all") return undefined;
  const count = /^(\d+)d$/.exec(value)?.[1];
  const at = count !== undefined && Number.isSafeInteger(Number(count)) && Number(count) > 0
    ? now.getTime() - Number(count) * DAY : /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(at) || at < -8.64e15) throw new Error("INVALID_CHECKPOINT_SINCE");
  return new Date(at).toISOString();
}

export async function readCheckpoints({ directory, now = new Date(), since }: LedgerOptions & { since?: string } = {}) {
  const { checkpoints, invalidLines } = await createCheckpointLedger(directory).read(parseCheckpointSince(since, now));
  return { schemaVersion: 1 as const, generatedAt: now.toISOString(), checkpoints, invalidLines };
}

export async function readDrift({ directory, now = new Date(), basis }: LedgerOptions & { basis?: DriftBasis } = {}) {
  const { checkpoints } = await createCheckpointLedger(directory).read();
  return evaluateCapacityDrift(checkpoints, { now, basis });
}

// Anchor on the local wall clock; adding an elapsed duration would shift slots through DST.
export function currentCheckpointSlot(now: Date, { intervalHours, anchorLocalTime }: CheckpointConfig): Date {
  const [hour, minute] = anchorLocalTime.split(":").map(Number);
  const result = new Date(now);
  const offset = (now.getHours() * 60 + now.getMinutes() - hour! * 60 - minute! + 1_440) % 1_440;
  const elapsedSlots = Math.floor(offset / (intervalHours * 60));
  const today = hour! * 60 + minute! <= now.getHours() * 60 + now.getMinutes();
  if (!today) result.setDate(result.getDate() - 1);
  result.setHours(hour! + elapsedSlots * intervalHours, minute!, 0, 0);
  // A clock gap can move an otherwise valid wall time forward into the future.
  if (result > now) result.setHours(result.getHours() - intervalHours);
  return result;
}

function apiCost(models: readonly Model[], prices: DurabilityInsights["prices"]): number | null {
  if (!models.length) return null;
  const lookup = new Map(prices.map((entry) => [entry.model.toLowerCase(), entry]));
  let total = 0;
  for (const { model, tokens } of models) {
    const price = lookup.get(model.toLowerCase());
    if (!price || (tokens.cacheRead > 0 && price.cacheReadUsdPerMillion === null) ||
        (tokens.cacheWrite > 0 && price.cacheWriteUsdPerMillion == null)) return null;
    total += (tokens.input * price.inputUsdPerMillion + tokens.cacheWrite * (price.cacheWriteUsdPerMillion ?? 0) +
      tokens.cacheRead * (price.cacheReadUsdPerMillion ?? 0) + tokens.output * price.outputUsdPerMillion) / 1_000_000;
  }
  return total;
}

function regress(steps: readonly Step[], basis: "raw" | "tierSA" | "solEq", metric: keyof TokenPair) {
  const xMean = steps.reduce((sum, row) => sum + row.points, 0) / steps.length;
  const yMean = steps.reduce((sum, row) => sum + row[basis][metric], 0) / steps.length;
  let xx = 0, xy = 0;
  for (const row of steps) {
    xx += (row.points - xMean) ** 2;
    xy += (row.points - xMean) * (row[basis][metric] - yMean);
  }
  if (xx <= 0 || xy < 0) return null;
  const slope = xy / xx;
  const residual = steps.reduce((sum, row) =>
    sum + (row[basis][metric] - yMean - slope * (row.points - xMean)) ** 2, 0);
  return { estimate: slope * 100, error: 128.155 * Math.sqrt(residual / (steps.length - 2) / xx) };
}

function regression(steps: readonly Step[]) {
  if (steps.length < 8) return null;
  const rawOutput = regress(steps, "raw", "output");
  const tierOutput = regress(steps, "tierSA", "output");
  const solOutput = regress(steps, "solEq", "output");
  const rawInput = regress(steps, "raw", "freshInput");
  const tierInput = regress(steps, "tierSA", "freshInput");
  const solInput = regress(steps, "solEq", "freshInput");
  if (!rawOutput || !tierOutput || !solOutput || !rawInput || !tierInput || !solInput) return null;
  return {
    raw: { output: rawOutput.estimate, freshInput: rawInput.estimate },
    tierSA: { output: tierOutput.estimate, freshInput: tierInput.estimate },
    solEq: { output: solOutput.estimate, freshInput: solInput.estimate },
    error: solOutput.error,
  };
}

function bestBasis(window: CheckpointWindow) {
  const full = window.fullEpoch;
  const pairedPoints = window.basisPoints ?? 0;
  const fullPoints = full?.basisPoints ?? 0;
  const useFull = full !== null && fullPoints >= pairedPoints;
  return useFull ? {
    points: fullPoints, models: full.models, totals: full.totals,
    foreignBurnPoints: full.foreignBurnPoints,
    foreignShare: full.foreignShare,
  } : {
    points: pairedPoints, models: window.models, totals: window.totals,
    foreignBurnPoints: window.foreignBurnPoints, foreignShare: window.foreignShare,
  };
}

function makeEstimate(window: CheckpointWindow, prices: DurabilityInsights["prices"]) {
  const { points, models, totals, foreignBurnPoints, foreignShare } = bestBasis(window);
  const capability = compareCapability(models);
  const scaled = (bucket: TokenPair, ratio: number): TokenPair => ({
    output: bucket.output * ratio, freshInput: bucket.freshInput * ratio,
  });
  const weighted = models.map(({ model, tokens, solWeight }) => ({ model, output: tokens.output * (solWeight ?? 0) }));
  const mixTop = weighted.filter(({ output }) => output > 0).sort((a, b) => b.output - a.output).slice(0, 6)
    .map(({ model, output }) => ({ model, solShare: Math.min(1, output / capability.solEquivalent.output) }));
  const cost = apiCost(models, prices);
  const observedTokensSinceReset = {
    uncachedInput: totals.input, cacheWrite: totals.cacheWrite, freshInput: totals.input + totals.cacheWrite,
    cacheRead: totals.cacheRead, output: totals.output, reasoning: totals.reasoning,
    tierSAOutput: capability.tierSA.output, solEqOutput: capability.solEquivalent.output, apiEqUsd: cost,
  };
  const insufficient = points < 10 || models.length === 0 || window.ambiguousOverlap || window.unverifiedScope ||
    window.foreignDevice || window.scopedAccount;
  const saturated = window.firstSaturationAt != null || window.usedPercent >= 99.5;
  let estimatedWeekly100Pct: CapacityCheckpoint["estimatedWeekly100Pct"] = null;
  if (!insufficient) {
    const fit = window.provider === "codex" ? regression(window.capacitySteps) : null;
    const ratio = 100 / points;
    const solEq = fit?.solEq ?? scaled(capability.solEquivalent, ratio);
    const error = Math.max(fit?.error ?? 0, solEq.output / points);
    estimatedWeekly100Pct = {
      method: fit ? "step_regression" : "ratio", basisPoints: points,
      raw: fit?.raw ?? scaled(capability.raw, ratio), tierSA: fit?.tierSA ?? scaled(capability.tierSA, ratio), solEq,
      apiEqUsd: cost === null ? null : cost * ratio,
      ci80: { solEqOutput: [Math.max(0, solEq.output - error), solEq.output + error] },
    };
  }
  return { points, observedTokensSinceReset, estimatedWeekly100Pct, foreignBurnPoints, foreignShare, mixTop, saturated };
}

function resetEvidence(boundary: ResetBoundary | undefined): Pick<RowBody, "resetKind" | "resetEvidence"> {
  if (!boundary || boundary.source === "fixed-window-start") return { resetKind: "inferred", resetEvidence: "window_minus_duration" };
  if (boundary.kind !== "standard") return { resetKind: "extra_or_partial",
    resetEvidence: boundary.source === "fixed-window-reset" ? "provider_reset_at" : "observed_drop" };
  if (boundary.corroborationSource === "limit-notice") return { resetKind: "official_weekly", resetEvidence: "limit_notice" };
  if (boundary.corroborationSource === "provider-api") return { resetKind: "official_weekly", resetEvidence: "provider_reset_at" };
  if (boundary.source === "fixed-window-reset") return { resetKind: "official_weekly", resetEvidence: "provider_reset_at" };
  return { resetKind: "official_weekly", resetEvidence: "schedule" };
}

function fromWindow(context: {
  report: DurabilityReport; window: CheckpointWindow; prices: DurabilityInsights["prices"]; deviceId: string;
  now: Date; slot: string; trigger: CapacityCheckpoint["trigger"]; lastReset?: ResetBoundary; previous?: CheckpointWindow;
}): CapacityCheckpoint {
  const { report, window, prices, deviceId, now, slot, trigger, lastReset, previous } = context;
  const reset = trigger === "reset" ? window.timeline[0] : undefined;
  const quotaObservedAt = reset?.at ?? window.lastAt;
  const usedPercent = reset?.usedPercent ?? window.usedPercent;
  const observation = Date.parse(quotaObservedAt);
  const at = now.toISOString();
  const confidenceTime = trigger === "epoch_close" ? Date.parse(slot) : trigger === "reset" ? observation : now.getTime();
  const ageHours = Math.max(0, (confidenceTime - observation) / HOUR);
  const estimate = makeEstimate(window, prices);
  const distinct = window.distinctReadings;
  const factors = [
    [Math.min(1, estimate.points / 40), "Less than 24 points of usable quota movement"],
    [Math.min(1, distinct / 8), "Fewer than five distinct quota readings"],
    [1 - Math.min(1, estimate.foreignShare / 0.5), "Foreign-device quota movement"],
    [Math.max(0, 1 - Math.max(0, ageHours - 2) / 20), "Stale quota observation"],
  ] as const;
  const reasons = factors.filter(([factor]) => factor < 0.6).map<string>(([, reason]) => reason);
  if (estimate.saturated) reasons.push("Quota saturation limits observable token attribution");
  if (window.unverifiedScope || window.scopedAccount || window.foreignDevice) reasons.push("Quota account is unverified for local tokens");
  if (window.ambiguousOverlap) reasons.push("Overlapping quota windows");
  const confidenceScore = estimate.estimatedWeekly100Pct === null || reset ? 0
    : factors.reduce((product, [factor]) => product * factor, 1) ** (1 / factors.length) * (estimate.saturated ? 0.7 : 1);
  const level = confidenceScore === 0 ? "none" : confidenceScore < 0.35 ? "low" : confidenceScore < 0.65 ? "moderate" : "high";
  const start = lastReset?.at ?? window.epochStartAt ?? window.fullEpoch?.startAt ??
    (window.resetAt && window.durationMs ? new Date(Date.parse(window.resetAt) - window.durationMs).toISOString() : null);
  const partial = lastReset?.kind !== undefined && lastReset.kind !== "standard";
  const expected = window.whitePaceDeltaPoints === null ? null : Math.max(0, Math.min(100, window.usedPercent - window.whitePaceDeltaPoints));
  const discontinuities: RowBody["confounders"]["discontinuities"][number][] = [];
  if (partial && lastReset && lastReset.beforeRemaining !== null && lastReset.afterRemaining < 100) {
    const usedBefore = 100 - lastReset.beforeRemaining;
    const usedAfter = 100 - lastReset.afterRemaining;
    const ratio = usedBefore / usedAfter;
    const earlier = previous ? makeEstimate(previous, []).estimatedWeekly100Pct : null;
    const after = estimate.estimatedWeekly100Pct;
    const stepRatio = earlier && earlier.raw.output > 0 && after ? after.raw.output / earlier.raw.output : null;
    discontinuities.push({ at: lastReset.at, usedBefore, usedAfter, impliedRatio: ratio,
      ...(stepRatio !== null && ratio >= 1.2 && Math.abs(stepRatio / ratio - 1) <= 0.15 ? { confirmedRerate: true } : {}),
    });
  }
  const row: RowBody = {
    schemaVersion: 1, checkpointAt: at, slot, trigger, deviceId, devicesMerged: [deviceId],
    provider: window.provider, pool: window.windowId, accountScope: window.accountScope ?? null,
    epochId: window.epochId ?? window.resetAt ?? start ?? window.firstAt,
    lastResetAt: start, ...resetEvidence(lastReset),
    elapsedSinceResetHours: start ? Math.max(0, (observation - Date.parse(start)) / HOUR) : null,
    nextResetAt: window.resetAt, nextResetBasis: window.resetAt ?
      window.source === "claude-desktop" ? lastReset?.corroborationAt ? "notice" : "schedule" : "provider" : null,
    usedPercent, remainingPercent: 100 - usedPercent, quotaObservedAt,
    idealUsedPercent: reset ? null : expected, observedTokensSinceReset: reset ? {
      uncachedInput: 0, cacheWrite: 0, freshInput: 0, cacheRead: 0, output: 0, reasoning: 0,
      tierSAOutput: 0, solEqOutput: 0, apiEqUsd: null,
    } : estimate.observedTokensSinceReset,
    estimatedWeekly100Pct: reset ? null : estimate.estimatedWeekly100Pct,
    confidence: { score: confidenceScore, level, reasons: reset ? ["First observation of the segment"] : reasons },
    confounders: {
      foreignBurnPoints: reset ? 0 : estimate.foreignBurnPoints, foreignShare: reset ? 0 : estimate.foreignShare, devicesKnown: 1,
      devicesReporting: 1, mixTop: reset ? [] : estimate.mixTop, saturated: reset ? false : estimate.saturated, discontinuities,
    },
    catalogVersion: report.capabilityCatalog.version ?? CAPABILITY_CATALOG.version, kuotaVersion: "0.1.0",
  };
  return { ...row, checkpointId: capacityCheckpointId(row) };
}

// After a partial credit, quota can move by more than 100 points across one
// calendar epoch. Compare rates by weighting each measured segment by its usable movement.
function combinedCheckpoint(current: CapacityCheckpoint, earlier: readonly CapacityCheckpoint[]): CapacityCheckpoint {
  if (earlier.length === 0 || !current.estimatedWeekly100Pct ||
      current.confounders.discontinuities.some(({ confirmedRerate }) => confirmedRerate)) return current;
  const segments = [...earlier, current].flatMap((row) =>
    row.estimatedWeekly100Pct ? [{ row, estimate: row.estimatedWeekly100Pct }] : []);
  if (segments.length < 2) return current;
  const points = segments.reduce((sum, { estimate }) => sum + estimate.basisPoints, 0);
  const weighted = (read: (value: NonNullable<CapacityCheckpoint["estimatedWeekly100Pct"]>) => number) =>
    segments.reduce((sum, { estimate }) => sum + read(estimate) * estimate.basisPoints, 0) / points;
  const sumCounter = (key: Exclude<keyof RowBody["observedTokensSinceReset"], "apiEqUsd">) =>
    segments.reduce((sum, { row }) => sum + row.observedTokensSinceReset[key], 0);
  const sumApiCost = segments.every(({ row }) => row.observedTokensSinceReset.apiEqUsd !== null)
    ? segments.reduce((sum, { row }) => sum + row.observedTokensSinceReset.apiEqUsd!, 0) : null;
  const mix = new Map<string, number>();
  const solTotal = sumCounter("solEqOutput");
  for (const { row } of segments) {
    for (const { model, solShare } of row.confounders.mixTop) {
      mix.set(model, (mix.get(model) ?? 0) + row.observedTokensSinceReset.solEqOutput * solShare);
    }
  }
  const mixTop = solTotal > 0 ? [...mix].sort(([, a], [, b]) => b - a).slice(0, 6)
    .map(([model, weight]) => ({ model, solShare: Math.min(1, weight / solTotal) })) : [];
  const foreignBurnPoints = segments.reduce((sum, { row }) => sum + row.confounders.foreignBurnPoints, 0);
  const confidence = segments.reduce((sum, { row, estimate }) => sum + row.confidence.score * estimate.basisPoints, 0) / points;
  const estimate = (key: "raw" | "tierSA" | "solEq") => ({
    output: weighted((row) => row[key].output), freshInput: weighted((row) => row[key].freshInput),
  });
  const first = segments[0]!.row;
  const closed = current.trigger === "epoch_close";
  return {
    ...current,
    ...(closed ? { resetKind: first.resetKind, resetEvidence: first.resetEvidence, lastResetAt: first.lastResetAt,
      elapsedSinceResetHours: first.lastResetAt ? Math.max(0, (Date.parse(current.quotaObservedAt) - Date.parse(first.lastResetAt)) / HOUR) : null } : {}),
    observedTokensSinceReset: {
      uncachedInput: sumCounter("uncachedInput"), cacheWrite: sumCounter("cacheWrite"), freshInput: sumCounter("freshInput"),
      cacheRead: sumCounter("cacheRead"), output: sumCounter("output"), reasoning: sumCounter("reasoning"),
      tierSAOutput: sumCounter("tierSAOutput"), solEqOutput: solTotal, apiEqUsd: sumApiCost,
    },
    estimatedWeekly100Pct: {
      method: "ratio", basisPoints: points, raw: estimate("raw"), tierSA: estimate("tierSA"), solEq: estimate("solEq"),
      apiEqUsd: segments.every(({ estimate }) => estimate.apiEqUsd !== null) ? weighted((row) => row.apiEqUsd!) : null,
      ci80: { solEqOutput: [weighted((row) => row.ci80.solEqOutput[0]), weighted((row) => row.ci80.solEqOutput[1])] },
    },
    confidence: {
      score: confidence, level: confidence === 0 ? "none" : confidence < 0.35 ? "low" : confidence < 0.65 ? "moderate" : "high",
      reasons: [...new Set(["Combined observable segments of one calendar epoch", ...segments.flatMap(({ row }) => row.confidence.reasons)])],
    },
    confounders: {
      ...current.confounders, foreignBurnPoints, foreignShare: foreignBurnPoints / (foreignBurnPoints + points), mixTop,
      discontinuities: [...earlier, current].flatMap((row) => row.confounders.discontinuities),
    },
  };
}

function weeklyPools(report: DurabilityReport, selected?: DurabilityProvider) {
  const groups = new Map<string, CheckpointWindow[]>();
  for (const window of report.windows as CheckpointWindow[]) {
    if ((selected && window.provider !== selected) || window.foreignDevice || window.overlapping ||
        (window.durationMs === null || Math.abs(window.durationMs - 7 * DAY) > 60_000)) continue;
    const key = JSON.stringify([window.provider, window.windowId, window.accountScope ?? null]);
    const group = groups.get(key) ?? [];
    group.push(window);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const segments: CheckpointWindow[] = [];
    const quality = (row: CheckpointWindow) => Number(!row.unverifiedScope) * 8 +
      Number(!row.ambiguousOverlap) * 4 + Number(row.pairedEvents > 0) * 2;
    const close = (a: string, b: string) => a === b || Math.abs(Date.parse(a) - Date.parse(b)) <= 60_000;
    for (const window of group) {
      const index = segments.findIndex((row) => close(row.epochId, window.epochId) &&
        close(row.segmentId, window.segmentId) &&
        (row.boundary?.kind === "partial" || row.boundary?.kind === "extra") ===
          (window.boundary?.kind === "partial" || window.boundary?.kind === "extra"));
      if (index < 0) { segments.push(window); continue; }
      const previous = segments[index]!;
      if (quality(window) > quality(previous) || quality(window) === quality(previous) &&
          (window.lastAt > previous.lastAt || window.lastAt === previous.lastAt && window.sampleCount > previous.sampleCount)) {
        segments[index] = window;
      }
    }
    return segments.sort((a, b) => a.firstAt.localeCompare(b.firstAt));
  });
}

export async function takeCheckpoints({
  directory = defaultHistoryDirectory(), now = new Date(), homeDirectory, deviceId, provider, ifDue, intervalHours, authorized,
}: TakeOptions = {}) {
  const requireAccess = () => { if (authorized && !authorized()) throw new Error("DURABILITY_DISABLED"); };
  requireAccess();
  const config = readConfigSync();
  const interval = intervalHours ?? config.checkpoint?.intervalHours ?? 12;
  const anchorLocalTime = config.checkpoint?.anchorLocalTime ?? "08:00";
  const slotAt = currentCheckpointSlot(now, { intervalHours: interval, anchorLocalTime });
  const slot = ifDue ? slotAt.toISOString() + `/${interval}h` : now.toISOString();
  const ledger = createCheckpointLedger(directory);
  const existing = await ledger.read();
  requireAccess();
  const currentDevice = deviceId ?? await localJournalDeviceId(directory);
  const scheduled = existing.checkpoints.filter((row) => row.deviceId === currentDevice &&
    (!provider || row.provider === provider) && (row.trigger === "12h_scheduled" || row.trigger === "catch_up"));
  const previousSlot = scheduled.reduce((latest, row) => {
    const at = Date.parse(row.slot.split("/")[0]!);
    return at < slotAt.getTime() ? Math.max(latest, at) : latest;
  }, -Infinity);
  let localTurns: readonly DurabilityTurn[] = [];
  const publishRollup = config.ledgerSync?.directory ?? null;

  requireAccess();
  const [report, sidecar] = await Promise.all([
    loadDurability(35, { directory, now, homeDirectory,
      onLocalTurns: publishRollup ? (turns) => { localTurns = turns; } : undefined }),
    loadDurabilityInsights(defaultInsightsPath(directory)),
  ]);
  const gap = slotAt.getTime() - previousSlot;
  const trigger = !ifDue ? "manual" : Number.isFinite(gap) && gap > interval * HOUR * 1.5 ? "catch_up" : "12h_scheduled";
  const prices = sidecar.insights?.prices ?? [];
  const candidates: CapacityCheckpoint[] = [];
  for (const windows of weeklyPools(report, provider)) {
    const latest = windows.at(-1);
    if (!latest) continue;
    const timelines = report.resetTimelines.filter((timeline) =>
      timeline.provider === latest.provider && timeline.windowId === latest.windowId && !timeline.unverifiedScope);
    const resets: ResetBoundary[] = timelines.flatMap((timeline) => timeline.resets);
    const resetsIn = (window: CheckpointWindow, previous?: CheckpointWindow) => resets.filter((boundary) =>
      boundary.at <= window.firstAt && (previous ? boundary.at > previous.lastAt :
        boundary.at >= (window.epochStartAt ?? window.fullEpoch?.startAt ?? new Date(Date.parse(window.firstAt) - 7 * DAY).toISOString())))
      .filter((boundary) => boundary.kind !== "overlapping")
      .sort((a, b) => a.at.localeCompare(b.at));
    const resetFor = (index: number) => {
      const window = windows[index]!;
      return window.boundary ?? resetsIn(window, windows[index - 1]).at(-1);
    };
    const build = (index: number, slot: string, trigger: CapacityCheckpoint["trigger"]) => {
      const window = windows[index]!;
      const row = fromWindow({ report, window, prices, deviceId: currentDevice, now,
        lastReset: resetFor(index), previous: windows[index - 1], slot, trigger });
      if (trigger === "reset") return row;
      const earlier: CapacityCheckpoint[] = [];
      for (let prior = index - 1; prior >= 0 && windows[prior]!.epochId === window.epochId; prior--) {
        const segmentEnd = resetFor(prior + 1)?.at ?? windows[prior + 1]!.firstAt;
        earlier.unshift(fromWindow({ report, window: windows[prior]!, prices, deviceId: currentDevice, now,
          lastReset: resetFor(prior), previous: windows[prior - 1], slot: segmentEnd, trigger: "epoch_close" }));
      }
      return combinedCheckpoint(row, earlier);
    };
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index]!;
      const previous = windows[index - 1];
      const lastReset = resetFor(index);
      if (window === latest) candidates.push(build(index, slot, trigger));
      if (!previous || !lastReset) continue;
      if (lastReset.kind === "standard" && previous.epochId !== window.epochId) {
        candidates.push(build(index - 1, lastReset.at, "epoch_close"));
      }
      candidates.push(build(index, lastReset.at, "reset"));
    }
  }
  requireAccess();
  const result = await ledger.append(candidates, requireAccess);
  let creditState: "recorded" | "error" = "recorded";
  try { await collectCredits(directory, now, requireAccess); } catch { requireAccess(); creditState = "error"; }
  let rollupFilesWritten = 0;
  let rollupState: "disabled" | "incomplete_sources" | "published" | "unchanged" = "disabled";
  if (publishRollup) {
    requireAccess();
    if (report.coverage.some((coverage) => (!provider || provider === coverage.provider) &&
        (coverage.readFailures > 0 || coverage.invalidLines > 0))) {
      rollupState = "incomplete_sources";
    } else {
      const turns = provider ? localTurns.filter((turn) => turn.provider === provider) : localTurns;
      rollupFilesWritten = await writeUsageRollup(publishRollup, currentDevice, turns, {
        from: report.from, to: now.toISOString(),
      }, requireAccess);
      rollupState = rollupFilesWritten > 0 ? "published" : "unchanged";
    }
  }
  return { schemaVersion: 1 as const, generatedAt: now.toISOString(), slot, ...result,
    skipped: !!ifDue && result.written === 0 && candidates.length > 0, rollupFilesWritten, rollupState, creditState };
}

export function isCheckpointProvider(value: string): value is DurabilityProvider {
  return DURABILITY_PROVIDERS.some((provider) => provider === value);
}
