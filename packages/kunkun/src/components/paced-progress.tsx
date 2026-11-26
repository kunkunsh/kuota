import * as React from "react";
import {
  formatFractionPercent,
  formatPaceDeltaLabel,
  formatPaceStatusLabel,
  type PaceStatus,
  type WindowFreshness,
} from "@kuota/core";
import { cn } from "../lib/utils.js";

export interface PacedProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Remaining quota percent (0–100%). Colored fill represents remaining quota. */
  remainingPercent?: number | null;
  /** Ideal remaining pace percent (0–100%). White pace tick sits at this position. */
  idealRemainingPercent?: number | null;
  /** Legacy: used quota percentage. If remainingPercent is omitted, remaining = 100 - usedPercent. */
  usedPercent?: number | null;
  /** Legacy: ideal used percentage. If idealRemainingPercent is omitted, idealRemaining = 100 - idealUsedPercent. */
  idealUsedPercent?: number | null;
  quality?: "exact" | "inferred";
  freshness?: WindowFreshness;
  notStarted?: boolean;
  label?: string;
  className?: string;
  heightClass?: string;
  /** Tailwind background class OR CSS color/var (e.g. "var(--q-claude)" or "bg-[#da7756]"). */
  barColor?: string;
  /** Direct CSS color string for the fill bar (overrides barColor class). */
  fillColor?: string;
  /** Show legend underneath the bar. Defaults to true. */
  showLegend?: boolean;
  /** Optional language for status labels. */
  lang?: "en" | "zh";
}

function resolvePaceStatus(
  remaining: number | null,
  idealRemaining: number | null,
  notStarted?: boolean,
): PaceStatus {
  if (notStarted) return "idle";
  if (remaining === null) return "unknown";
  if (remaining <= 0.5) return "exhausted";
  if (idealRemaining === null) return "unknown";
  const elapsed = 1 - idealRemaining / 100;
  if (elapsed < 0.05) return "just_reset";
  const delta = 1 - remaining / 100 - elapsed;
  if (delta >= 0.15) return "too_fast";
  if (delta >= 0.05) return "fast";
  if (delta <= -0.05) return "under";
  return "on_pace";
}

export function PacedProgress({
  remainingPercent,
  idealRemainingPercent,
  usedPercent,
  idealUsedPercent,
  quality = "inferred",
  freshness = "fresh",
  notStarted = false,
  label,
  className,
  heightClass = "h-1.5",
  barColor: customBarColor,
  fillColor,
  showLegend = true,
  lang = "en",
  ...props
}: PacedProgressProps) {
  const remaining =
    remainingPercent !== undefined && remainingPercent !== null
      ? Math.max(0, Math.min(100, remainingPercent))
      : usedPercent !== undefined && usedPercent !== null
        ? Math.max(0, Math.min(100, 100 - usedPercent))
        : null;

  const idealRemaining = notStarted
    ? null
    : idealRemainingPercent !== undefined && idealRemainingPercent !== null
      ? Math.max(0, Math.min(100, idealRemainingPercent))
      : idealUsedPercent !== undefined && idealUsedPercent !== null
        ? Math.max(0, Math.min(100, 100 - idealUsedPercent))
        : null;

  const status = resolvePaceStatus(remaining, idealRemaining, notStarted);
  const deltaFraction =
    remaining !== null && idealRemaining !== null
      ? 1 - remaining / 100 - (1 - idealRemaining / 100)
      : null;

  const isDead = remaining === null || freshness === "stale" || freshness === "rolled";
  const isAging = freshness === "aging";
  const isInferred = quality === "inferred";

  const fallbackClass =
    customBarColor ??
    (remaining === null
      ? "bg-zinc-600"
      : status === "exhausted" || status === "too_fast"
        ? "bg-[var(--danger)]"
        : status === "fast"
          ? "bg-[var(--warn)]"
          : "bg-[var(--ok)]");

  const remainingText =
    remaining === null ? "—" : `${isAging ? "≤" : ""}${formatFractionPercent(remaining / 100)}%`;

  return (
    <div className={cn("flex flex-col space-y-1.5 w-full", className)} {...props}>
      <div
        className={cn(
          "relative w-full rounded-full bg-[var(--app-track)]",
          isDead && "kuota-hatch",
          heightClass,
        )}
        role="progressbar"
        aria-valuenow={remaining ?? undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label ?? "Quota remaining progress"}
        aria-description={
          idealRemaining !== null
            ? `Ideal time-based pace is ${idealRemaining.toFixed(1)}% remaining (${quality}). Actual remaining is ${remaining ?? 0}%.`
            : "Window cadence is unproven or rolling; no linear ideal marker."
        }
      >
        <div className="absolute inset-0 overflow-hidden rounded-full">
          {!isDead && remaining !== null && (
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300 motion-reduce:transition-none",
                !fillColor && fallbackClass,
                isAging && "opacity-60 border-r-2 border-dashed border-[var(--app-text-muted)]",
              )}
              style={{
                width: `${remaining}%`,
                ...(fillColor ? { backgroundColor: fillColor } : {}),
              }}
            />
          )}
        </div>

        {/* White pace tick with 1px dark/light halo (E9: dashed when duration is inferred) */}
        {idealRemaining !== null && !isDead && (
          <div
            className={cn(
              "absolute -top-[3px] -bottom-[3px] w-[2px] -ml-[1px] rounded-[1px] z-10 pointer-events-none",
              isInferred
                ? "kuota-tick-dashed shadow-[0_0_0_1px_var(--tick-halo)]"
                : "bg-[var(--tick)] shadow-[0_0_0_1px_var(--tick-halo)]",
            )}
            style={{ left: `${idealRemaining}%` }}
            title={
              isInferred
                ? `Inferred cycle pace: ${idealRemaining.toFixed(1)}% remaining`
                : `Ideal remaining pace: ${idealRemaining.toFixed(1)}% (${quality})`
            }
          />
        )}
      </div>

      {showLegend && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--app-text-muted)] pt-0.5 tabular-nums">
          <div className="min-w-0 truncate">
            {remaining !== null ? (
              <span className="font-semibold text-[var(--app-text)] whitespace-nowrap">
                {remainingText} {lang === "zh" ? "剩余" : "left"}
              </span>
            ) : (
              <span className="text-[var(--app-text-tertiary)] whitespace-nowrap">
                {lang === "zh" ? "未测量" : "Unmeasured"}
              </span>
            )}
            {idealRemaining !== null && (
              <span className="ml-1.5 text-[var(--app-text-tertiary)] whitespace-nowrap">
                · {lang === "zh" ? "匀速应剩" : "ideal"}{" "}
                <span className="text-[var(--app-text)] font-medium">
                  {formatFractionPercent(idealRemaining / 100)}%
                </span>
              </span>
            )}
          </div>

          {status !== "unknown" && (
            <div
              className={cn(
                "text-[10px] font-semibold px-1.5 py-0.5 rounded whitespace-nowrap shrink-0",
                status === "exhausted" || status === "too_fast"
                  ? "bg-red-500/15 text-[var(--danger)] border border-red-500/30"
                  : status === "fast"
                    ? "bg-amber-500/15 text-[var(--warn)] border border-amber-500/30"
                    : "bg-[var(--app-raised)] text-[var(--app-text-muted)] border border-[var(--app-border)]",
              )}
            >
              {status === "just_reset" || status === "idle" || deltaFraction === null
                ? formatPaceStatusLabel(status, lang)
                : `${formatPaceStatusLabel(status, lang)} · ${formatPaceDeltaLabel(deltaFraction, lang)}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
