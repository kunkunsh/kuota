import { resolveProviderMonthlyPriceUsd } from "../catalog.js";
import {
  createDefaultPortfolio,
  resolveMonthlyBillingWindow,
  selectPortfolioWindow,
  type QuotaHorizon,
  type QuotaPortfolio,
  type QuotaPortfolioMember,
  type WeightMode,
} from "../portfolio.js";
import type { QuotaSnapshot, QuotaWindow } from "../types.js";
import { windowPace, type PaceStatus, type WindowFreshness } from "./pace.js";

export type AggregateStatus =
  | "under"
  | "on_pace"
  | "fast"
  | "too_fast"
  | "exhausted"
  | "insufficient";

export type AggregateExcludedReason =
  | "not_signed_in"
  | "no_reading"
  | "stale"
  | "rolled_over"
  | "no_reset_time"
  | "inferred_duration"
  | "error";

export interface AggregateFamilySubEntry {
  windowId: string;
  scopeLabel: string | null;
  remaining: number;
  expectedRemaining: number;
  delta: number;
  resetsAt: number;
}

export interface AggregateMemberResult {
  providerId: string;
  accountId?: string | null;
  accountLabel?: string | null;
  windowId: string;
  rawWeight: number;
  weight: number;
  weightEstimated: boolean;
  remaining: number;
  used: number;
  expectedRemaining: number;
  delta: number;
  contribution: number;
  state: "ok" | "exhausted" | "aging";
  status: PaceStatus;
  freshness: WindowFreshness;
  resetsAt: number;
  windowSeconds: number;
  families?: readonly AggregateFamilySubEntry[];
}

export interface AggregateExcludedMember {
  providerId: string;
  accountId?: string | null;
  accountLabel?: string | null;
  rawWeight: number;
  share: number;
  reason: AggregateExcludedReason;
}

export interface AggregateWorstItem {
  providerId: string;
  accountId?: string | null;
  accountLabel?: string | null;
  kind: "exhausted" | "too_fast";
  remaining: number;
  delta: number;
  resetsAt: number;
  /** Additional providers sharing the same worst kind (e.g. multiple exhausted providers per §4.4). */
  providers: readonly string[];
}

export interface QuotaAggregate {
  horizon: QuotaHorizon;
  weightMode: WeightMode;
  remaining: number;
  expectedRemaining: number;
  delta: number;
  coverage: number;
  approximate: boolean;
  status: AggregateStatus;
  singleEffective: boolean;
  members: readonly AggregateMemberResult[];
  excluded: readonly AggregateExcludedMember[];
  notApplicable: readonly string[];
  worst: AggregateWorstItem | null;
}

export interface AggregateOptions {
  staleAfterMs?: number;
}

function findMatchingSnapshot(
  snapshots: readonly QuotaSnapshot[],
  member: QuotaPortfolioMember,
): QuotaSnapshot | undefined {
  if (member.accountId) {
    return snapshots.find(
      (s) => s.provider === member.providerId && s.accountId === member.accountId,
    );
  }
  return (
    snapshots.find((s) => s.provider === member.providerId && !s.accountId) ??
    snapshots.find((s) => s.provider === member.providerId)
  );
}

function resolveMemberWeight(
  member: QuotaPortfolioMember,
  snapshot: QuotaSnapshot | undefined,
  weightMode: WeightMode,
): { rawWeight: number; estimated: boolean } {
  if (weightMode === "equal") {
    return { rawWeight: 1, estimated: false };
  }
  if (weightMode === "custom") {
    const w =
      typeof member.weight === "number" && Number.isFinite(member.weight) && member.weight > 0
        ? member.weight
        : 1;
    return { rawWeight: w, estimated: member.weight == null };
  }
  const price = resolveProviderMonthlyPriceUsd(
    member.providerId,
    snapshot?.planType,
    member.monthlyPriceUsd,
  );
  return { rawWeight: price.monthlyPriceUsd, estimated: price.estimated };
}

function billingWindowForMember(
  member: QuotaPortfolioMember,
  window: QuotaWindow,
  now: Date,
): { windowSeconds: number; resetAt: string } | null {
  if (member.billingDay == null || window.cadence !== "monthly") return null;
  const resolved = resolveMonthlyBillingWindow(member.billingDay, now);
  if (!resolved) return null;
  return { windowSeconds: resolved.windowSeconds, resetAt: resolved.resetAt };
}

/**
 * Multi-subscription Aggregate White Pace Bar engine (§4.3–4.4, §4.6).
 * Pure, linear across arbitrary N members and mixed weekly/monthly cycles (no ÷4).
 */
export function aggregateQuota(
  snapshots: readonly QuotaSnapshot[],
  portfolio: QuotaPortfolio,
  now: Date = new Date(),
  options: AggregateOptions = {},
): QuotaAggregate {
  const includedMembers = portfolio.members.filter((m) => m.included);
  const draftMembers: Array<Omit<AggregateMemberResult, "weight" | "contribution">> = [];
  const draftExcluded: Array<Omit<AggregateExcludedMember, "share">> = [];
  const notApplicable: string[] = [];

  for (const member of includedMembers) {
    const snap = findMatchingSnapshot(snapshots, member);
    const { rawWeight, estimated: weightEstimated } = resolveMemberWeight(
      member,
      snap,
      portfolio.weightMode,
    );
    const exclude = (reason: AggregateExcludedReason): void => {
      draftExcluded.push({
        providerId: member.providerId,
        ...(member.accountId ? { accountId: member.accountId } : {}),
        ...(snap?.accountLabel ? { accountLabel: snap.accountLabel } : {}),
        rawWeight,
        reason,
      });
    };

    if (!snap) {
      exclude("no_reading");
      continue;
    }
    if (snap.status === "unauthenticated") {
      exclude("not_signed_in");
      continue;
    }
    if (snap.status === "unavailable" || snap.status === "unsupported" || snap.status === "error") {
      if (snap.windows.length === 0) {
        exclude(snap.status === "error" ? "error" : "no_reading");
        continue;
      }
    }

    const selection = selectPortfolioWindow(snap, portfolio.horizon, member.windowId);
    if (selection.kind === "not_applicable") {
      notApplicable.push(member.providerId);
      continue;
    }
    if (selection.kind === "none") {
      exclude("no_reading");
      continue;
    }

    if (selection.kind === "window") {
      const win = selection.window;
      const bw = billingWindowForMember(member, win, now);
      const pace = windowPace(win, now, {
        fetchedAt: snap.fetchedAt,
        staleAfterMs: options.staleAfterMs,
        billingWindow: bw,
      });
      if (!pace) {
        exclude("no_reading");
        continue;
      }
      if (pace.freshness === "stale") {
        exclude("stale");
        continue;
      }
      if (pace.freshness === "rolled") {
        exclude("rolled_over");
        continue;
      }
      if (pace.durationSource === "inferred") {
        exclude("inferred_duration");
        continue;
      }
      if (pace.status === "idle") {
        // E4: Session not started yet -> fully available, 0 elapsed
        draftMembers.push({
          providerId: member.providerId,
          ...(member.accountId ? { accountId: member.accountId } : {}),
          ...(snap.accountLabel ? { accountLabel: snap.accountLabel } : {}),
          windowId: win.windowId,
          rawWeight,
          weightEstimated,
          remaining: 1,
          used: 0,
          expectedRemaining: 1,
          delta: 0,
          state: pace.freshness === "aging" ? "aging" : "ok",
          status: "idle",
          freshness: pace.freshness,
          resetsAt: 0,
          windowSeconds: pace.windowSeconds ?? 5 * 3600,
        });
        continue;
      }
      const effectiveResetIso = win.resetAt ?? bw?.resetAt ?? null;
      const resetsAtMs = effectiveResetIso ? Date.parse(effectiveResetIso) : NaN;
      if (
        pace.elapsedFraction === null ||
        pace.idealRemaining === null ||
        !Number.isFinite(resetsAtMs)
      ) {
        exclude("no_reset_time");
        continue;
      }
      const state: AggregateMemberResult["state"] =
        pace.status === "exhausted" ? "exhausted" : pace.freshness === "aging" ? "aging" : "ok";
      draftMembers.push({
        providerId: member.providerId,
        ...(member.accountId ? { accountId: member.accountId } : {}),
        ...(snap.accountLabel ? { accountLabel: snap.accountLabel } : {}),
        windowId: win.windowId,
        rawWeight,
        weightEstimated,
        remaining: pace.remaining,
        used: pace.used,
        expectedRemaining: pace.idealRemaining,
        delta: pace.delta ?? pace.used - pace.elapsedFraction,
        state,
        status: pace.status,
        freshness: pace.freshness,
        resetsAt: resetsAtMs,
        windowSeconds: pace.windowSeconds ?? 0,
      });
      continue;
    }

    // E15: Multi-family provider composite (e.g. Antigravity gemini.* + claude-gpt.*)
    const evaluated: Array<{
      win: QuotaWindow;
      remaining: number;
      used: number;
      expectedRemaining: number;
      delta: number;
      freshness: WindowFreshness;
      resetsAt: number;
      windowSeconds: number;
    }> = [];
    let familyExclusion: AggregateExcludedReason | null = null;

    for (const win of selection.windows) {
      const pace = windowPace(win, now, {
        fetchedAt: snap.fetchedAt,
        staleAfterMs: options.staleAfterMs,
      });
      if (!pace) {
        familyExclusion ??= "no_reading";
        continue;
      }
      if (pace.freshness === "stale") {
        familyExclusion ??= "stale";
        continue;
      }
      if (pace.freshness === "rolled") {
        familyExclusion ??= "rolled_over";
        continue;
      }
      if (pace.durationSource === "inferred") {
        familyExclusion ??= "inferred_duration";
        continue;
      }
      const resetsAtMs = win.resetAt ? Date.parse(win.resetAt) : NaN;
      if (pace.status === "idle") {
        evaluated.push({
          win,
          remaining: 1,
          used: 0,
          expectedRemaining: 1,
          delta: 0,
          freshness: pace.freshness,
          resetsAt: 0,
          windowSeconds: pace.windowSeconds ?? 5 * 3600,
        });
        continue;
      }
      if (pace.idealRemaining === null || pace.delta === null || !Number.isFinite(resetsAtMs)) {
        familyExclusion ??= "no_reset_time";
        continue;
      }
      evaluated.push({
        win,
        remaining: pace.remaining,
        used: pace.used,
        expectedRemaining: pace.idealRemaining,
        delta: pace.delta,
        freshness: pace.freshness,
        resetsAt: resetsAtMs,
        windowSeconds: pace.windowSeconds ?? 0,
      });
    }

    if (evaluated.length === 0) {
      exclude(familyExclusion ?? "no_reading");
      continue;
    }

    const nFam = evaluated.length;
    const avgR = evaluated.reduce((s, f) => s + f.remaining, 0) / nFam;
    const avgU = evaluated.reduce((s, f) => s + f.used, 0) / nFam;
    const avgP = evaluated.reduce((s, f) => s + f.expectedRemaining, 0) / nFam;
    const avgDelta = avgU - (1 - avgP);
    const hasAging = evaluated.some((f) => f.freshness === "aging");
    const minReset = Math.min(...evaluated.map((f) => f.resetsAt));
    const maxSec = Math.max(...evaluated.map((f) => f.windowSeconds));

    let compositeStatus: PaceStatus;
    if (avgU >= 0.995) compositeStatus = "exhausted";
    else if (1 - avgP < 0.05) compositeStatus = "just_reset";
    else if (avgDelta >= 0.15) compositeStatus = "too_fast";
    else if (avgDelta >= 0.05) compositeStatus = "fast";
    else if (avgDelta <= -0.05) compositeStatus = "under";
    else compositeStatus = "on_pace";

    draftMembers.push({
      providerId: member.providerId,
      ...(member.accountId ? { accountId: member.accountId } : {}),
      ...(snap.accountLabel ? { accountLabel: snap.accountLabel } : {}),
      windowId: selection.windowId,
      rawWeight,
      weightEstimated,
      remaining: avgR,
      used: avgU,
      expectedRemaining: avgP,
      delta: avgDelta,
      state: compositeStatus === "exhausted" ? "exhausted" : hasAging ? "aging" : "ok",
      status: compositeStatus,
      freshness: hasAging ? "aging" : "fresh",
      resetsAt: minReset,
      windowSeconds: maxSec,
      families: evaluated.map((f) => ({
        windowId: f.win.windowId,
        scopeLabel: f.win.scopeLabel ?? null,
        remaining: f.remaining,
        expectedRemaining: f.expectedRemaining,
        delta: f.delta,
        resetsAt: f.resetsAt,
      })),
    });
  }

  const sumActiveWeight = draftMembers.reduce((acc, m) => acc + m.rawWeight, 0);
  const sumAllWeight = sumActiveWeight + draftExcluded.reduce((acc, m) => acc + m.rawWeight, 0);

  let remaining = 0;
  let expectedRemaining = 0;

  const members: AggregateMemberResult[] = draftMembers.map((m) => {
    const weight = sumActiveWeight > 0 ? m.rawWeight / sumActiveWeight : 0;
    const contribution = weight * m.delta;
    remaining += weight * m.remaining;
    expectedRemaining += weight * m.expectedRemaining;
    return {
      ...m,
      weight,
      contribution,
    };
  });

  const excluded: AggregateExcludedMember[] = draftExcluded.map((m) => ({
    ...m,
    share: sumAllWeight > 0 ? m.rawWeight / sumAllWeight : 0,
  }));

  const coverage = sumAllWeight > 0 ? sumActiveWeight / sumAllWeight : 0;
  const delta = expectedRemaining - remaining;
  const approximate = members.some((m) => m.state === "aging");

  let status: AggregateStatus;
  if (members.length === 0 || coverage < 0.5) {
    status = "insufficient";
  } else if (members.every((m) => m.used >= 0.995)) {
    status = "exhausted";
  } else if (delta >= 0.15) {
    status = "too_fast";
  } else if (delta >= 0.05) {
    status = "fast";
  } else if (delta <= -0.05) {
    status = "under";
  } else {
    status = "on_pace";
  }

  const exhaustedList = members
    .filter((m) => m.status === "exhausted")
    .sort((a, b) => a.resetsAt - b.resetsAt);
  const tooFastList = members
    .filter((m) => m.status === "too_fast")
    .sort((a, b) => b.delta - a.delta);

  let worst: AggregateWorstItem | null = null;
  if (exhaustedList.length > 0) {
    const first = exhaustedList[0]!;
    worst = {
      providerId: first.providerId,
      ...(first.accountId ? { accountId: first.accountId } : {}),
      ...(first.accountLabel ? { accountLabel: first.accountLabel } : {}),
      kind: "exhausted",
      remaining: first.remaining,
      delta: first.delta,
      resetsAt: first.resetsAt,
      providers: exhaustedList.map((m) => m.providerId),
    };
  } else if (tooFastList.length > 0) {
    const first = tooFastList[0]!;
    worst = {
      providerId: first.providerId,
      ...(first.accountId ? { accountId: first.accountId } : {}),
      ...(first.accountLabel ? { accountLabel: first.accountLabel } : {}),
      kind: "too_fast",
      remaining: first.remaining,
      delta: first.delta,
      resetsAt: first.resetsAt,
      providers: tooFastList.map((m) => m.providerId),
    };
  }

  return {
    horizon: portfolio.horizon,
    weightMode: portfolio.weightMode,
    remaining,
    expectedRemaining,
    delta,
    coverage,
    approximate,
    status,
    singleEffective: members.length === 1 && excluded.length === 0,
    members,
    excluded,
    notApplicable,
    worst,
  };
}

/**
 * Computes a single-provider Pool aggregate across all configured accounts for `providerId`.
 * Uses the exact same linear weighted R_pool / P_pool / Δ_pool formulas as `aggregateQuota`.
 */
export function aggregateProviderPool(
  snapshots: readonly QuotaSnapshot[],
  providerId: string,
  portfolio: Pick<QuotaPortfolio, "horizon" | "weightMode" | "members"> | null = null,
  now: Date = new Date(),
  options: AggregateOptions = {},
): QuotaAggregate {
  const providerSnaps = snapshots.filter((s) => s.provider === providerId);
  const poolMembers =
    portfolio && portfolio.members.some((m) => m.providerId === providerId)
      ? portfolio.members.filter((m) => m.providerId === providerId)
      : createDefaultPortfolio(providerSnaps, {
          horizon: portfolio?.horizon ?? "budget",
          weightMode: portfolio?.weightMode ?? "price",
        }).members;

  return aggregateQuota(
    providerSnaps,
    {
      id: `pool:${providerId}`,
      horizon: portfolio?.horizon ?? "budget",
      weightMode: portfolio?.weightMode ?? "price",
      members: poolMembers,
    },
    now,
    options,
  );
}

/**
 * Groups portfolio snapshots into per-provider Pool aggregates (`providerId -> QuotaAggregate`).
 */
export function groupProviderPools(
  snapshots: readonly QuotaSnapshot[],
  portfolio: QuotaPortfolio,
  now: Date = new Date(),
  options: AggregateOptions = {},
): Map<string, QuotaAggregate> {
  const providerIds = new Set<string>();
  for (const m of portfolio.members) {
    if (m.included) providerIds.add(m.providerId);
  }
  const pools = new Map<string, QuotaAggregate>();
  for (const pid of providerIds) {
    pools.set(pid, aggregateProviderPool(snapshots, pid, portfolio, now, options));
  }
  return pools;
}
