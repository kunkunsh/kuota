import type { DurationSource, QuotaWindow } from "../types.js";

/** A linear *time budget* reference; this is not a statistically inferred forecast. */
export interface PaceInput {
  now: Date;
  startAt: Date | null;
  resetAt: Date | null;
  usedPercent: number | null;
  semantics: "fixed" | "rolling" | "first_use" | "unknown";
  startSource: "provider" | "inferred" | "unknown";
}

export interface PaceResult {
  /** 0 at the window start, 1 at the reset boundary. */
  elapsedFraction: number;
  /** Position of the white tick on a *used* progress bar. */
  idealUsedPercent: number;
  /** Position of the white tick on a *remaining* progress bar. */
  idealRemainingPercent: number;
  actualUsedPercent: number;
  /** Positive means consumption is ahead of linear elapsed-time pace. */
  paceDeltaPoints: number;
  paceRatio: number | null;
  remainingHours: number;
  /** "inferred" is never presented as an exact provider-reported epoch. */
  quality: "exact" | "inferred";
}

/** Returns null when the provider has not proved a comparable fixed window. */
export function calculatePace(input: PaceInput): PaceResult | null {
  if (
    input.semantics === "rolling" ||
    input.semantics === "unknown" ||
    input.startSource === "unknown" ||
    (input.semantics === "first_use" && input.startSource !== "provider") ||
    input.startAt === null ||
    input.resetAt === null ||
    input.usedPercent === null ||
    !Number.isFinite(input.usedPercent) ||
    input.usedPercent < 0 ||
    input.usedPercent > 100
  )
    return null;

  const now = input.now.getTime();
  const start = input.startAt.getTime();
  const reset = input.resetAt.getTime();
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(start) ||
    !Number.isFinite(reset) ||
    reset <= start ||
    now < start
  )
    return null;

  const elapsedFraction = Math.min(1, (now - start) / (reset - start));
  const idealUsedPercent = elapsedFraction * 100;
  return {
    elapsedFraction,
    idealUsedPercent,
    idealRemainingPercent: 100 - idealUsedPercent,
    actualUsedPercent: input.usedPercent,
    paceDeltaPoints: input.usedPercent - idealUsedPercent,
    paceRatio: idealUsedPercent === 0 ? null : input.usedPercent / idealUsedPercent,
    remainingHours: Math.max(0, reset - now) / 3_600_000,
    quality: input.startSource === "provider" ? "exact" : "inferred",
  };
}

export type PaceStatus =
  | "exhausted"
  | "too_fast"
  | "fast"
  | "on_pace"
  | "under"
  | "just_reset"
  | "idle"
  | "unknown";

export type WindowFreshness = "fresh" | "aging" | "stale" | "rolled";

export interface WindowPaceOptions {
  fetchedAt?: string | null;
  staleAfterMs?: number;
  /** Optional explicit monthly window override (e.g. derived from billingDay). */
  billingWindow?: { windowSeconds: number; resetAt: string } | null;
}

export interface WindowPaceResult {
  /** Used fraction 0..1 */
  used: number;
  /** Remaining fraction 0..1 */
  remaining: number;
  /** Elapsed fraction 0..1, or null if window timing is unknown */
  elapsedFraction: number | null;
  /** White pace tick position on remaining bar (1 - e), 0..1 */
  idealRemaining: number | null;
  idealRemainingPercent: number | null;
  idealUsedPercent: number | null;
  usedPercent: number;
  remainingPercent: number;
  /** Consumption delta (u - e): > 0 means burning faster than uniform pace */
  delta: number | null;
  /** Delta in percentage points ((u - e) * 100) */
  deltaPoints: number | null;
  status: PaceStatus;
  freshness: WindowFreshness;
  quality: "exact" | "inferred";
  durationSource: DurationSource;
  windowSeconds: number | null;
  projectedExhaustAt: string | null;
  projectedDepletionLeadMs: number | null;
  projectedRemainingAtReset: number | null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeWindowFreshness(params: {
  nowMs: number;
  fetchedAt?: string | null;
  resetAtMs: number | null;
  windowSeconds: number | null;
  staleAfterMs?: number;
}): WindowFreshness {
  const { nowMs, fetchedAt, resetAtMs, windowSeconds, staleAfterMs = 5 * MINUTE_MS } = params;
  if (resetAtMs !== null && Number.isFinite(resetAtMs) && nowMs >= resetAtMs) {
    return "rolled";
  }
  const fetchedMs = fetchedAt ? Date.parse(fetchedAt) : NaN;
  const ageMs = Number.isFinite(fetchedMs) ? Math.max(0, nowMs - fetchedMs) : 0;
  if (ageMs <= staleAfterMs) {
    return "fresh";
  }
  const windowMs = windowSeconds && windowSeconds > 0 ? windowSeconds * 1000 : 7 * 24 * HOUR_MS;
  const horizonMs = clamp(0.1 * windowMs, 15 * MINUTE_MS, 6 * HOUR_MS);
  return ageMs <= horizonMs ? "aging" : "stale";
}

/**
 * Authoritative linear pace computation (§4.1–4.2 & §4.6).
 * Requires explicit `windowSeconds` and `resetAt` — never guesses duration from `windowId`.
 */
export function windowPace(
  window: QuotaWindow,
  now: Date = new Date(),
  options: WindowPaceOptions = {},
): WindowPaceResult | null {
  if (
    window.usedPercent === null ||
    window.usedPercent === undefined ||
    !Number.isFinite(window.usedPercent) ||
    window.usedPercent < 0 ||
    window.usedPercent > 100
  ) {
    return null;
  }

  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return null;

  const u = clamp(window.usedPercent / 100, 0, 1);
  const r = 1 - u;

  let windowSeconds =
    typeof window.windowSeconds === "number" &&
    Number.isFinite(window.windowSeconds) &&
    window.windowSeconds > 0
      ? window.windowSeconds
      : null;
  let durationSource: DurationSource =
    window.durationSource ?? (windowSeconds ? "provider" : "inferred");
  let resetIso = window.resetAt;

  if ((windowSeconds === null || !resetIso) && options.billingWindow) {
    if (windowSeconds === null) {
      windowSeconds = options.billingWindow.windowSeconds;
      durationSource = "catalog";
    }
    if (!resetIso) {
      resetIso = options.billingWindow.resetAt;
    }
  }

  const parsedReset = resetIso ? Date.parse(resetIso) : NaN;
  const resetAtMs = Number.isFinite(parsedReset) ? parsedReset : null;

  const freshness = computeWindowFreshness({
    nowMs,
    fetchedAt: options.fetchedAt,
    resetAtMs,
    windowSeconds,
    staleAfterMs: options.staleAfterMs,
  });

  const quality: "exact" | "inferred" = durationSource === "inferred" ? "inferred" : "exact";

  // E4: Session window not yet started (no resetAt, 0% used, explicit notStarted or session cadence)
  if (
    window.notStarted === true ||
    (window.cadence === "session" && resetAtMs === null && u === 0 && windowSeconds !== null)
  ) {
    return {
      used: 0,
      remaining: 1,
      elapsedFraction: 0,
      idealRemaining: null,
      idealRemainingPercent: null,
      idealUsedPercent: null,
      usedPercent: 0,
      remainingPercent: 100,
      delta: 0,
      deltaPoints: 0,
      status: "idle",
      freshness,
      quality,
      durationSource,
      windowSeconds,
      projectedExhaustAt: null,
      projectedDepletionLeadMs: null,
      projectedRemainingAtReset: null,
    };
  }

  // E8: Missing resetAt or windowSeconds -> bar renders, white tick omitted
  if (resetAtMs === null || windowSeconds === null || windowSeconds <= 0) {
    return {
      used: u,
      remaining: r,
      elapsedFraction: null,
      idealRemaining: null,
      idealRemainingPercent: null,
      idealUsedPercent: null,
      usedPercent: u * 100,
      remainingPercent: r * 100,
      delta: null,
      deltaPoints: null,
      status: u >= 0.995 ? "exhausted" : "unknown",
      freshness,
      quality,
      durationSource,
      windowSeconds,
      projectedExhaustAt: null,
      projectedDepletionLeadMs: null,
      projectedRemainingAtReset: null,
    };
  }

  const windowMs = windowSeconds * 1000;
  const startMs = resetAtMs - windowMs;
  const e = clamp((nowMs - startMs) / windowMs, 0, 1);
  const tick = 1 - e;
  const delta = u - e;
  const deltaPoints = delta * 100;

  let status: PaceStatus;
  if (u >= 0.995) status = "exhausted";
  else if (e < 0.05) status = "just_reset";
  else if (delta >= 0.15) status = "too_fast";
  else if (delta >= 0.05) status = "fast";
  else if (delta <= -0.05) status = "under";
  else status = "on_pace";

  let projectedExhaustAt: string | null = null;
  let projectedDepletionLeadMs: number | null = null;
  let projectedRemainingAtReset: number | null = null;

  if (e >= 0.1 && status !== "exhausted") {
    if (u > e && u > 0) {
      projectedDepletionLeadMs = windowMs * (1 - e / u);
      projectedExhaustAt = new Date(startMs + windowMs * (e / u)).toISOString();
    } else if (u <= e && e > 0) {
      projectedRemainingAtReset = clamp(1 - u / e, 0, 1);
    }
  }

  return {
    used: u,
    remaining: r,
    elapsedFraction: e,
    idealRemaining: tick,
    idealRemainingPercent: tick * 100,
    idealUsedPercent: e * 100,
    usedPercent: u * 100,
    remainingPercent: r * 100,
    delta,
    deltaPoints,
    status,
    freshness,
    quality,
    durationSource,
    windowSeconds,
    projectedExhaustAt,
    projectedDepletionLeadMs,
    projectedRemainingAtReset,
  };
}

export interface WindowPaceTarget {
  windowId: string;
  resetAt?: string | null;
  remainingPercent?: number | null;
  usedPercent?: number | null;
  windowSeconds?: number | null;
  durationSource?: DurationSource;
}

/**
 * @deprecated Use `windowPace(window, now)` when `windowSeconds` is known.
 * Retained only as a legacy fallback when `windowSeconds` and `durationSource` are absent.
 */
export function resolveIdealPace(
  win: WindowPaceTarget,
  _provider = "",
  now = new Date(),
): {
  idealRemainingPercent: number;
  idealUsedPercent: number;
  quality: "exact" | "inferred";
  paceStatus: "ahead" | "on_pace" | "behind";
} | null {
  if (!win.resetAt) return null;
  const resetMs = new Date(win.resetAt).getTime();
  const nowMs = now.getTime();
  if (!Number.isFinite(resetMs) || !Number.isFinite(nowMs)) return null;

  // K-3 fix: rolled-over window should not be misrepresented as active overspend
  if (resetMs <= nowMs) {
    return null;
  }

  // Prefer explicit windowSeconds whenever provided
  if (
    typeof win.windowSeconds === "number" &&
    Number.isFinite(win.windowSeconds) &&
    win.windowSeconds > 0
  ) {
    const usedPercent =
      win.usedPercent != null
        ? win.usedPercent
        : win.remainingPercent != null
          ? 100 - win.remainingPercent
          : 0;
    const result = windowPace(
      {
        windowId: win.windowId,
        usedPercent,
        remainingPercent: 100 - usedPercent,
        resetAt: win.resetAt,
        windowSeconds: win.windowSeconds,
        durationSource: win.durationSource ?? "provider",
      },
      now,
    );
    if (result && result.idealRemainingPercent !== null && result.idealUsedPercent !== null) {
      const delta = result.deltaPoints ?? 0;
      return {
        idealRemainingPercent: result.idealRemainingPercent,
        idealUsedPercent: result.idealUsedPercent,
        quality: result.quality,
        paceStatus: delta > 5 ? "behind" : delta < -5 ? "ahead" : "on_pace",
      };
    }
  }

  const remainingMs = resetMs - nowMs;
  const id = win.windowId.toLowerCase();

  let durationMs: number;
  if (
    id.includes("month") ||
    id.includes("30d") ||
    id.includes("token_plan") ||
    id.includes("token-plan")
  ) {
    durationMs = 30 * 24 * HOUR_MS;
  } else if (
    id.includes("week") ||
    id.includes("7d") ||
    id.includes("weekly") ||
    id === "secondary"
  ) {
    durationMs = 7 * 24 * HOUR_MS;
  } else if (
    id.includes("5h") ||
    id.includes("session") ||
    (id === "primary" && remainingMs <= 5.5 * HOUR_MS)
  ) {
    durationMs = 5 * HOUR_MS;
  } else if (id.includes("day") || id.includes("daily") || id.includes("24h")) {
    durationMs = 24 * HOUR_MS;
  } else if (remainingMs > 8 * 24 * HOUR_MS) {
    durationMs = 30 * 24 * HOUR_MS;
  } else if (remainingMs > 24 * HOUR_MS) {
    durationMs = 7 * 24 * HOUR_MS;
  } else if (remainingMs > 5 * HOUR_MS) {
    durationMs = 24 * HOUR_MS;
  } else {
    durationMs = 5 * HOUR_MS;
  }

  if (durationMs < remainingMs) {
    durationMs = remainingMs;
  }

  const elapsedMs = durationMs - remainingMs;
  const elapsedFraction = Math.max(0, Math.min(1, elapsedMs / durationMs));
  const idealUsedPercent = elapsedFraction * 100;
  const idealRemainingPercent = 100 - idealUsedPercent;

  const remaining =
    win.remainingPercent != null
      ? win.remainingPercent
      : win.usedPercent != null
        ? 100 - win.usedPercent
        : null;

  let paceStatus: "ahead" | "on_pace" | "behind" = "on_pace";
  if (remaining != null) {
    const delta = remaining - idealRemainingPercent;
    if (delta > 5) paceStatus = "ahead";
    else if (delta < -5) paceStatus = "behind";
  }

  return {
    idealRemainingPercent,
    idealUsedPercent,
    quality: "inferred",
    paceStatus,
  };
}
