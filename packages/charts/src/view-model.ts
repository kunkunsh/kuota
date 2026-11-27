// Selects the local report records used by both renderers.
import type {
  CapacityCheckpoint,
  CapacityDriftReport,
  DurabilityReport,
  DurabilityProvider,
  SessionStorageReport,
  ActualPlanTier,
} from "@kuota/core";
import { providerNames, theme } from "./theme.js";

export type { ActualPlanTier };

export type ChartReport = Pick<
  DurabilityReport,
  "from" | "generatedAt" | "timezone" | "daily" | "models" | "windows" | "resetTimelines" | "actualPlanTiers"
>;
export type Timeline = ChartReport["resetTimelines"][number];
export type Window = ChartReport["windows"][number];
export type Model = ChartReport["models"][number];
export type ChartInputs = {
  report: ChartReport;
  checkpoints?: readonly CapacityCheckpoint[];
  drift?: CapacityDriftReport | null;
  storage?: SessionStorageReport | null;
};

export const bases = {
  sol: "Sol-equivalent output",
  tierSA: "Tier S+A output",
  fresh: "Fresh input",
  raw: "Raw output",
} as const;

export type ChartBasis = keyof typeof bases;
export const chartBases = Object.keys(bases).filter(isChartBasis);

export function isChartBasis(value: string): value is ChartBasis {
  return Object.hasOwn(bases, value);
}

export const comparisonScales = {
  actual: "Actual (Subscribed)",
  "1x": "1x Base ($20 eq)",
  "5x": "5x ($100 eq)",
  "10x": "10x ($200 eq)",
  "20x": "20x ($200 eq)",
} as const;

export type ComparisonScale = keyof typeof comparisonScales;
export const comparisonScaleList = Object.keys(comparisonScales) as readonly ComparisonScale[];

export const comparisonMultipliers: Record<ComparisonScale, number | null> = {
  actual: null,
  "1x": 1,
  "5x": 5,
  "10x": 10,
  "20x": 20,
};

export function isComparisonScale(value: string): value is ComparisonScale {
  return Object.hasOwn(comparisonScales, value);
}

export function resolveTargetMultiplier(scale: ComparisonScale | number | null | undefined): number | null {
  if (scale === null || scale === undefined || scale === "actual") return null;
  if (typeof scale === "number") return Number.isFinite(scale) && scale > 0 ? scale : null;
  return comparisonMultipliers[scale] ?? null;
}

export function normalizeWeeklyCapacity(
  capacity: {
    freshInput: number;
    output: number;
    tierSAOutput: number;
    solEqOutput: number;
    cacheRead?: number;
  },
  actualMultiplier: number,
  targetMultiplier: number | null,
) {
  const safeActual = actualMultiplier > 0 ? actualMultiplier : 1;
  const factor = targetMultiplier !== null ? targetMultiplier / safeActual : 1;
  const isExtrapolated = targetMultiplier !== null && targetMultiplier !== safeActual;

  const annotation = !isExtrapolated
    ? `Native ${safeActual}x`
    : safeActual > targetMultiplier
      ? `Scaled ${safeActual}x → ${targetMultiplier}x`
      : `Extrapolated from ${safeActual}x → ${targetMultiplier}x`;

  return {
    freshInput: capacity.freshInput * factor,
    output: capacity.output * factor,
    tierSAOutput: capacity.tierSAOutput * factor,
    solEqOutput: capacity.solEqOutput * factor,
    ...(capacity.cacheRead !== undefined ? { cacheRead: capacity.cacheRead * factor } : {}),
    actualMultiplier: safeActual,
    targetMultiplier,
    scaleFactor: factor,
    isExtrapolated,
    annotation,
  };
}

export function modelValue(row: Model, basis: ChartBasis): number {
  switch (basis) {
    case "fresh":
      return row.tokens.input + row.tokens.cacheWrite;
    case "raw":
      return row.tokens.output;
    case "tierSA":
      return row.capabilityTier === "S" || row.capabilityTier === "A" ? row.tokens.output : 0;
    case "sol":
      return row.tokens.output * (row.solWeight ?? 0);
  }
}

export function providerName(provider: string): string {
  return provider in providerNames ? providerNames[provider as DurabilityProvider] : provider;
}

export function providerColor(provider: string): string {
  return provider in providerNames ? theme[provider as DurabilityProvider] : theme.muted;
}

export function poolName(provider: string, pool: string): string {
  return `${providerName(provider)} · ${pool}`;
}

export function modelPool(row: Model): string {
  if (row.provider === "codex") return "weekly";
  if (row.provider === "claude") return "weekly.all";
  if (/^gemini[-.]/i.test(row.model)) return "gemini.weekly";
  if (/^(?:claude[-.]|gpt)/i.test(row.model)) return "claude-gpt.weekly";
  return "unmapped";
}

export const whole = new Intl.NumberFormat("en-US");
export const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});
export const percent = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(1)}%`;
export function timeFormatter(timezone: string): (value: string | number) => string {
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (value) => date.format(new Date(value));
}

export const quotaSources: Record<Timeline["source"], string> = {
  journal: "Kuota quota journal",
  "codex-session": "Codex session",
  "codex-archive": "Codex archive",
  "claude-desktop": "Claude Desktop history",
};

export function resetName(kind: string): string {
  if (kind === "standard") return "Standard reset";
  if (kind === "overlapping") return "Overlapping epoch";
  return "Extra / partial reset";
}

export function resetSource(source: string): string {
  const names: Record<string, string> = {
    "claude-desktop-observed": "Claude Desktop observation",
    "fixed-window-reset": "Fixed-window reset clock",
    "fixed-window-start": "Inferred seven-day start",
    "observed-discontinuity": "Observed quota discontinuity",
    "codex-early-reset": "Codex session quota clock",
    "codex-extra-reset": "Codex session quota clock",
  };
  return names[source] ?? source;
}

const PRIORITY: Record<Timeline["source"], number> = {
  "claude-desktop": 3,
  "codex-session": 3,
  journal: 2,
  "codex-archive": 1,
};

export function preferredTimelines(report: ChartReport): Timeline[] {
  const rows = new Map<string, Timeline>();
  for (const timeline of report.resetTimelines) {
    const { provider, source, windowId } = timeline;
    const key = poolName(provider, windowId);
    const previous = rows.get(key);
    if (
      !previous ||
      Number(previous.unverifiedScope) > Number(timeline.unverifiedScope) ||
      (previous.unverifiedScope === timeline.unverifiedScope &&
        PRIORITY[previous.source] < PRIORITY[source])
    ) {
      rows.set(key, timeline);
    }
  }
  return [...rows.values()];
}

export function latestWeeklyWindows(windows: ChartReport["windows"], comparable = false): Window[] {
  const rows = new Map<string, Window>();
  for (const window of windows) {
    if (
      window.durationMs !== 604_800_000 ||
      window.scopedAccount ||
      window.foreignDevice ||
      window.unverifiedScope ||
      (comparable && !window.fullEpoch && !window.observedInterval.weeklyCapacityCapability)
    )
      continue;
    if (window.provider === "claude" && window.windowId !== "weekly.all") continue;
    const key = poolName(window.provider, window.windowId);
    const previous = rows.get(key);
    if (!previous || previous.lastAt < window.lastAt) rows.set(key, window);
  }
  return [...rows.values()];
}

export function latestUsage(report: ChartReport) {
  return latestWeeklyWindows(report.windows).map((window) => ({
    name: poolName(window.provider, window.windowId),
    provider: window.provider,
    at: window.lastAt,
    used: window.usedPercent,
    ideal:
      window.whitePaceDeltaPoints === null
        ? null
        : window.usedPercent - window.whitePaceDeltaPoints,
  }));
}
