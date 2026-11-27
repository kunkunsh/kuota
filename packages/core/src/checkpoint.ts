import { Schema } from "effect";
import { DURABILITY_PROVIDERS } from "./durability.js";
import { sha256Hex } from "./hash.js";

const IsoDate = Schema.String.pipe(
  Schema.filter((value) => Number.isFinite(Date.parse(value)) || "must be an ISO timestamp"),
);
const Nonnegative = Schema.Number.pipe(Schema.finite(), Schema.nonNegative());
const Fraction = Nonnegative.pipe(Schema.lessThanOrEqualTo(1));
const Percent = Nonnegative.pipe(Schema.lessThanOrEqualTo(100));
const TokenPair = Schema.Struct({ output: Nonnegative, freshInput: Nonnegative });

export const CHECKPOINT_TRIGGERS = ["12h_scheduled", "catch_up", "manual", "reset", "epoch_close"] as const;
export const CAPACITY_DRIFT_THRESHOLDS = { warnPct: 15, alertPct: 25, minConfidence: 0.5, minBasisPoints: 20, consecutive: 2 } as const;

export const CapacityCheckpointSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  checkpointId: Schema.String.pipe(Schema.pattern(/^[a-f0-9]{64}$/)),
  supersedes: Schema.optional(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{64}$/))),
  checkpointAt: IsoDate,
  slot: Schema.String,
  trigger: Schema.Literal(...CHECKPOINT_TRIGGERS),
  deviceId: Schema.String,
  devicesMerged: Schema.Array(Schema.String),
  provider: Schema.Literal(...DURABILITY_PROVIDERS),
  pool: Schema.String,
  accountScope: Schema.NullOr(Schema.String),
  epochId: Schema.String,
  lastResetAt: Schema.NullOr(IsoDate),
  resetKind: Schema.Literal("official_weekly", "extra_or_partial", "inferred"),
  resetEvidence: Schema.Literal("provider_reset_at", "limit_notice", "schedule", "observed_drop", "window_minus_duration"),
  elapsedSinceResetHours: Schema.NullOr(Nonnegative),
  nextResetAt: Schema.NullOr(IsoDate),
  nextResetBasis: Schema.NullOr(Schema.Literal("provider", "notice", "schedule")),
  usedPercent: Percent,
  remainingPercent: Percent,
  quotaObservedAt: IsoDate,
  idealUsedPercent: Schema.NullOr(Percent),
  observedTokensSinceReset: Schema.Struct({
    uncachedInput: Nonnegative, cacheWrite: Nonnegative, freshInput: Nonnegative,
    cacheRead: Nonnegative, output: Nonnegative, reasoning: Nonnegative,
    tierSAOutput: Nonnegative, solEqOutput: Nonnegative, apiEqUsd: Schema.NullOr(Nonnegative),
  }),
  estimatedWeekly100Pct: Schema.NullOr(Schema.Struct({
    method: Schema.Literal("ratio", "step_regression"), basisPoints: Nonnegative,
    raw: TokenPair, tierSA: TokenPair, solEq: TokenPair, apiEqUsd: Schema.NullOr(Nonnegative),
    ci80: Schema.Struct({ solEqOutput: Schema.Tuple(Nonnegative, Nonnegative) }),
  })),
  confidence: Schema.Struct({
    score: Fraction, level: Schema.Literal("none", "low", "moderate", "high"),
    reasons: Schema.Array(Schema.String),
  }),
  confounders: Schema.Struct({
    foreignBurnPoints: Nonnegative, foreignShare: Fraction, devicesKnown: Nonnegative,
    devicesReporting: Nonnegative, mixTop: Schema.Array(Schema.Struct({ model: Schema.String, solShare: Fraction })),
    saturated: Schema.Boolean,
    discontinuities: Schema.Array(Schema.Struct({
      at: IsoDate, usedBefore: Percent, usedAfter: Percent, impliedRatio: Nonnegative,
      confirmedRerate: Schema.optional(Schema.Boolean),
    })),
  }),
  catalogVersion: Nonnegative,
  kuotaVersion: Schema.String,
});

export type CapacityCheckpoint = typeof CapacityCheckpointSchema.Type;
export type CapacityCheckpointV1 = CapacityCheckpoint;
export const decodeCapacityCheckpoint = Schema.decodeUnknownEither(CapacityCheckpointSchema, { onExcessProperty: "error" });

export function capacityCheckpointId(row: Pick<CapacityCheckpoint, "deviceId" | "provider" | "pool" | "accountScope" | "slot" | "trigger">): string {
  return sha256Hex(JSON.stringify([row.deviceId, row.provider, row.pool, row.accountScope, row.slot, row.trigger]));
}

export type DriftBasis = "sol" | "sa" | "usd";
export type CapacityDriftLevel = "stable" | "warning" | "alert" | "insufficient" | "confounded";
type Estimate = NonNullable<CapacityCheckpoint["estimatedWeekly100Pct"]>;
type Mix = CapacityCheckpoint["confounders"]["mixTop"];

export interface CapacityDriftPoint {
  checkpointAt: string;
  epochId: string;
  currentEpoch: boolean;
  index: number | null;
  tierSAIndex: number | null;
  rawIndex: number | null;
  usdIndex: number | null;
  confidence: number;
  solEqOutput: number | null;
  tierSAOutput: number | null;
  rawOutput: number | null;
}

export interface CapacityDriftPool {
  provider: CapacityCheckpoint["provider"];
  pool: string;
  accountScope: string | null;
  level: CapacityDriftLevel;
  verdict: string;
  baseline: null | {
    solEqOutput: number; tierSAOutput: number; rawOutput: number; apiEqUsd: number | null;
    bandPct: number; epochCount: number;
  };
  weekOverWeek: null | { solEqPct: number | null; tierSAPct: number | null; rawPct: number | null; apiEqPct: number | null };
  baselineDelta: CapacityDriftPool["weekOverWeek"];
  mix: { distance: number | null; rawLogChange: number | null; solLogChange: number | null; mixLogChange: number | null };
  points: CapacityDriftPoint[];
}
export interface CapacityDriftReport {
  schemaVersion: 1;
  generatedAt: string;
  thresholds: typeof CAPACITY_DRIFT_THRESHOLDS;
  basis: DriftBasis;
  pools: CapacityDriftPool[];
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return ((sorted[middle] ?? 0) + (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0)) / 2;
};
const pct = (value: number | null, reference: number | null) =>
  value === null || reference === null || reference <= 0 ? null : (value / reference - 1) * 100;
const eligible = (row: CapacityCheckpoint): row is CapacityCheckpoint & { estimatedWeekly100Pct: Estimate } =>
  row.estimatedWeekly100Pct !== null && row.confidence.score >= CAPACITY_DRIFT_THRESHOLDS.minConfidence &&
  row.estimatedWeekly100Pct.basisPoints >= CAPACITY_DRIFT_THRESHOLDS.minBasisPoints;
const confounded = (row: CapacityCheckpoint) => row.confounders.foreignShare >= 0.15 ||
  row.confounders.devicesReporting < row.confounders.devicesKnown;

function mixture(rows: readonly Mix[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows) {
    let represented = 0;
    for (const { model, solShare } of row) {
      result.set(model, (result.get(model) ?? 0) + solShare / rows.length);
      represented += solShare;
    }
    result.set("", (result.get("") ?? 0) + Math.max(0, 1 - represented) / rows.length);
  }
  return result;
}

function mixDistance(current: Mix, baseline: readonly Mix[]): number | null {
  if (current.length === 0 || baseline.every((row) => row.length === 0)) return null;
  const a = mixture([current]);
  const b = mixture(baseline);
  let distance = 0;
  for (const model of new Set([...a.keys(), ...b.keys()])) {
    const p = a.get(model) ?? 0;
    const q = b.get(model) ?? 0;
    const mean = (p + q) / 2;
    if (p > 0) distance += p * Math.log2(p / mean) / 2;
    if (q > 0) distance += q * Math.log2(q / mean) / 2;
  }
  return distance;
}

function evaluatePool(rows: CapacityCheckpoint[]): CapacityDriftPool {
  rows.sort((a, b) => a.checkpointAt.localeCompare(b.checkpointAt) || a.slot.localeCompare(b.slot));
  const observations = rows.filter((row) => row.trigger !== "epoch_close" && row.trigger !== "reset");
  const current = observations.at(-1) ?? rows.at(-1)!;
  const byEpoch = new Map<string, CapacityCheckpoint & { estimatedWeekly100Pct: Estimate }>();
  for (const row of rows) {
    if (row.trigger === "epoch_close" && row.catalogVersion === current.catalogVersion &&
        row.epochId !== current.epochId && row.quotaObservedAt < current.quotaObservedAt &&
        row.resetKind !== "extra_or_partial" && eligible(row) && !confounded(row)) byEpoch.set(row.epochId, row);
  }
  const closed = [...byEpoch.values()].sort((a, b) => a.quotaObservedAt.localeCompare(b.quotaObservedAt)).slice(-4);
  const solEqOutput = median(closed.map((row) => row.estimatedWeekly100Pct.solEq.output));
  const tierSAOutput = median(closed.map((row) => row.estimatedWeekly100Pct.tierSA.output));
  const rawOutput = median(closed.map((row) => row.estimatedWeekly100Pct.raw.output));
  const closedApiEq = closed.map((row) => row.estimatedWeekly100Pct.apiEqUsd);
  const apiEqUsd = closedApiEq.every((value) => value !== null) ? median(closedApiEq) : null;
  const mad = median(closed.map((row) => Math.abs(row.estimatedWeekly100Pct.solEq.output - solEqOutput)));
  const bandPct = solEqOutput > 0 ? Math.max(10, 148 * mad / solEqOutput) : 10;
  const baseline = closed.length < 2 || !solEqOutput || !tierSAOutput ? null
    : { solEqOutput, tierSAOutput, rawOutput, apiEqUsd, bandPct, epochCount: closed.length };
  const previous = closed.at(-1)?.estimatedWeekly100Pct;
  const estimate = current.estimatedWeekly100Pct;
  const deltas = (reference: Pick<NonNullable<CapacityDriftPool["baseline"]>, "solEqOutput" | "tierSAOutput" | "rawOutput" | "apiEqUsd">) => estimate === null ? null : {
    solEqPct: pct(estimate.solEq.output, reference.solEqOutput), tierSAPct: pct(estimate.tierSA.output, reference.tierSAOutput),
    rawPct: pct(estimate.raw.output, reference.rawOutput), apiEqPct: pct(estimate.apiEqUsd, reference.apiEqUsd),
  };
  const weekOverWeek = previous ? deltas({ solEqOutput: previous.solEq.output, tierSAOutput: previous.tierSA.output,
    rawOutput: previous.raw.output, apiEqUsd: previous.apiEqUsd }) : null;
  const baselineDelta = baseline ? deltas(baseline) : null;
  const baselineMix = closed.map((row) => row.confounders.mixTop);
  const distance = mixDistance(current.confounders.mixTop, baselineMix);
  const rawLogChange = baselineDelta?.rawPct !== null && baselineDelta?.rawPct !== undefined && baselineDelta.rawPct > -100
    ? Math.log1p(baselineDelta.rawPct / 100) : null;
  const solLogChange = baselineDelta?.solEqPct !== null && baselineDelta?.solEqPct !== undefined && baselineDelta.solEqPct > -100
    ? Math.log1p(baselineDelta.solEqPct / 100) : null;
  const mix = { distance, rawLogChange, solLogChange,
    mixLogChange: rawLogChange !== null && solLogChange !== null ? rawLogChange - solLogChange : null };
  const points = rows.filter((row) => row.catalogVersion === current.catalogVersion).map((row) => {
    const value = row.estimatedWeekly100Pct;
    const index = (amount: number | null, reference: number | null) => {
      const delta = pct(amount, reference);
      return baseline && delta !== null ? 100 + delta : null;
    };
    return {
      checkpointAt: row.trigger === "epoch_close" || row.trigger === "reset" ? row.quotaObservedAt : row.checkpointAt,
      epochId: row.epochId, currentEpoch: row.epochId === current.epochId,
      index: index(value?.solEq.output ?? null, solEqOutput),
      tierSAIndex: index(value?.tierSA.output ?? null, tierSAOutput),
      rawIndex: index(value?.raw.output ?? null, rawOutput),
      usdIndex: index(value?.apiEqUsd ?? null, apiEqUsd),
      confidence: row.confidence.score, solEqOutput: value?.solEq.output ?? null,
      tierSAOutput: value?.tierSA.output ?? null, rawOutput: value?.raw.output ?? null,
    };
  }).sort((a, b) => a.checkpointAt.localeCompare(b.checkpointAt));

  const result = { provider: current.provider, pool: current.pool, accountScope: current.accountScope,
    baseline, weekOverWeek, baselineDelta, mix, points };
  const finish = (level: CapacityDriftLevel, verdict: string) => ({ ...result, level, verdict });
  // Manual and wake-up observations stay visible but cannot confirm or clear a scheduled warning.
  const history: CapacityCheckpoint[] = [];
  for (const row of observations) {
    if (row.trigger !== "12h_scheduled" || row.epochId !== current.epochId || row.catalogVersion !== current.catalogVersion) continue;
    if (history.at(-1)?.slot === row.slot || history.at(-1)?.quotaObservedAt === row.quotaObservedAt) continue;
    history.push(row);
  }
  const status = history.at(-1) ?? current;
  if (!baseline || !eligible(status)) return finish("insufficient", "Insufficient evidence for a capacity comparison");
  if (confounded(status)) return finish("confounded", "Multi-machine use makes the capacity change uncertain");
  const statusDistance = mixDistance(status.confounders.mixTop, baselineMix);
  const statusEstimate = status.estimatedWeekly100Pct;
  const statusRawPct = pct(statusEstimate.raw.output, baseline.rawOutput) ?? 0;
  const statusSolPct = pct(statusEstimate.solEq.output, baseline.solEqOutput) ?? 0;
  const statusUsdPct = pct(statusEstimate.apiEqUsd, baseline.apiEqUsd);
  const shiftedMix = (statusRawPct <= -CAPACITY_DRIFT_THRESHOLDS.warnPct && Math.abs(statusSolPct) <= bandPct) ||
    ((statusDistance ?? 0) >= 0.10 && statusUsdPct !== null && Math.abs(statusUsdPct) <= bandPct);
  if (status.confounders.discontinuities.some(({ confirmedRerate }) => confirmedRerate)) {
    return finish("confounded", "Quota re-rate inside this epoch");
  }
  const agreement = (row: CapacityCheckpoint, threshold: number) => {
    if (!eligible(row) || confounded(row)) return false;
    const value = row.estimatedWeekly100Pct;
    return [[solEqOutput, tierSAOutput], ...(previous ? [[previous.solEq.output, previous.tierSA.output]] : [])]
      .some(([sol, sa]) => (pct(value.solEq.output, sol!) ?? Infinity) <= -threshold &&
        (pct(value.tierSA.output, sa!) ?? Infinity) <= -threshold);
  };
  let level: CapacityDriftLevel = "stable";
  let warnings = 0, alerts = 0, recoveries = 0, boosts = 0;
  for (const row of history) {
    const warning = agreement(row, CAPACITY_DRIFT_THRESHOLDS.warnPct);
    const boost = eligible(row) && !confounded(row) &&
      (pct(row.estimatedWeekly100Pct.solEq.output, solEqOutput) ?? 0) >= CAPACITY_DRIFT_THRESHOLDS.warnPct &&
      (pct(row.estimatedWeekly100Pct.tierSA.output, tierSAOutput) ?? 0) >= CAPACITY_DRIFT_THRESHOLDS.warnPct &&
      row.estimatedWeekly100Pct.ci80.solEqOutput[0] > solEqOutput * (1 + bandPct / 100);
    boosts = boost ? boosts + 1 : 0;
    const alert = agreement(row, CAPACITY_DRIFT_THRESHOLDS.alertPct) &&
      row.estimatedWeekly100Pct!.ci80.solEqOutput[1] < solEqOutput * (1 - bandPct / 100);
    warnings = warning ? warnings + 1 : 0;
    alerts = alert ? alerts + 1 : 0;
    recoveries = !warning && eligible(row) && !confounded(row) ? recoveries + 1 : 0;
    if (recoveries >= CAPACITY_DRIFT_THRESHOLDS.consecutive) level = "stable";
    else if (alerts >= CAPACITY_DRIFT_THRESHOLDS.consecutive) level = "alert";
    else if (warnings >= CAPACITY_DRIFT_THRESHOLDS.consecutive && level !== "alert") level = "warning";
  }
  if (level === "alert" || level === "warning") {
    const vendorEvidence = status.confounders.foreignShare < 0.10 && statusDistance !== null && statusDistance < 0.10 &&
      status.confidence.score >= 0.6;
    return finish(level, vendorEvidence ? "Evidence of vendor shrinkage" : "Sol-equivalent and Tier S+A estimates declined");
  }
  if (shiftedMix) return finish("stable", "Model-mix shift");
  if (boosts >= CAPACITY_DRIFT_THRESHOLDS.consecutive) return finish("stable", "Capacity boost");
  return finish("stable", "No sustained capacity decline");
}

export function evaluateCapacityDrift(
  rows: readonly CapacityCheckpoint[], options: { now?: Date; basis?: DriftBasis } = {},
): CapacityDriftReport {
  const groups = new Map<string, CapacityCheckpoint[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.provider, row.pool, row.accountScope, row.deviceId]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return {
    schemaVersion: 1, generatedAt: (options.now ?? new Date()).toISOString(), basis: options.basis ?? "sol",
    thresholds: CAPACITY_DRIFT_THRESHOLDS, pools: [...groups.values()].map(evaluatePool),
  };
}
