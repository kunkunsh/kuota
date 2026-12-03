import * as React from "react";
import {
  formatFractionPercent,
  formatPaceStatusLabel,
  formatRemainingDuration,
  formatWindowLabel,
  getProviderBrandColor,
  getProviderMeta,
  type AggregateExcludedReason,
  type QuotaAggregate,
  type QuotaHorizon,
  type WeightMode,
} from "@kuota/core";
import { useTheme } from "../lib/theme.js";
import { useI18n, localizeWindowLabel } from "../lib/i18n.js";
import { cn } from "../lib/utils.js";
import { PacedProgress } from "./paced-progress.js";

export interface AggregateBarProps {
  aggregate: QuotaAggregate;
  now?: Date;
  horizon: QuotaHorizon;
  weightMode: WeightMode;
  onHorizonChange?: (horizon: QuotaHorizon) => void;
  onWeightModeChange?: (weightMode: WeightMode) => void;
  onConnectProviders?: () => void;
  onSelectProvider?: (providerId: string) => void;
  /** Compact mode for the menu bar popover: click-to-expand inline swimlanes instead of hover popover. */
  compact?: boolean;
  className?: string;
}

const EXCLUDED_REASON_LABELS: Readonly<
  Record<"en" | "zh", Readonly<Record<AggregateExcludedReason, string>>>
> = {
  en: {
    not_signed_in: "Not signed in",
    no_reading: "No reading",
    stale: "Stale reading",
    rolled_over: "Rolled over",
    no_reset_time: "No reset time",
    inferred_duration: "Inferred cycle",
    error: "Probe error",
  },
  zh: {
    not_signed_in: "未登录",
    no_reading: "无读数",
    stale: "读数已过期",
    rolled_over: "已重置，等待新读数",
    no_reset_time: "无重置时间",
    inferred_duration: "周期为推断",
    error: "采集报错",
  },
};

function formatSignedDelta(delta: number): string {
  const val = Math.abs(delta * 100).toFixed(1);
  if (val === "0.0") return "0.0";
  return `${delta > 0 ? "+" : "−"}${val}`;
}

function formatPoints(delta: number): string {
  const pts = Math.round(delta * 100);
  if (pts === 0) return "0";
  return `${pts > 0 ? "+" : "−"}${Math.abs(pts)}`;
}

function memberKey(m: { providerId: string; accountId?: string | null }): string {
  return m.accountId ? `${m.providerId}:${m.accountId}` : m.providerId;
}

function memberLabel(m: {
  providerId: string;
  accountId?: string | null;
  accountLabel?: string | null;
}): string {
  const shortName = getProviderMeta(m.providerId).shortName;
  const suffix = m.accountLabel ?? m.accountId;
  return suffix ? `${shortName} · ${suffix}` : shortName;
}

export function AggregateBar({
  aggregate,
  now = new Date(),
  horizon,
  weightMode,
  onHorizonChange,
  onWeightModeChange,
  onConnectProviders,
  onSelectProvider,
  compact = false,
  className,
}: AggregateBarProps) {
  const { resolvedTheme } = useTheme();
  const { t, lang } = useI18n();
  const [open, setOpen] = React.useState(false);
  const [hoveredZone, setHoveredZone] = React.useState(false);
  const [hoveredProviderId, setHoveredProviderId] = React.useState<string | null>(null);
  const rootRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [open]);

  const isZh = lang === "zh";
  const showPopover = open || (!compact && hoveredZone);

  const totalConfigured = aggregate.members.length + aggregate.excluded.length;
  const activeCount = aggregate.members.length;
  const mixedCadence =
    new Set(aggregate.members.map((m) => (m.windowSeconds >= 20 * 86_400 ? "month" : "week")))
      .size > 1;

  const statusTone =
    aggregate.status === "exhausted" || aggregate.status === "too_fast"
      ? "text-[var(--danger)]"
      : aggregate.status === "fast"
        ? "text-[var(--warn)]"
        : "text-[var(--app-text-muted)]";

  const heroColor =
    aggregate.status === "exhausted" || aggregate.status === "too_fast"
      ? "text-[var(--danger)]"
      : aggregate.status === "fast"
        ? "text-[var(--warn)]"
        : "text-[var(--app-text)]";

  // E22: Collapse smallest members into one neutral segment if > 6 members
  const stackedSegments = React.useMemo(() => {
    const segs = aggregate.members.map((m, idx) => ({
      id: memberKey(m),
      label: memberLabel(m),
      color: getProviderBrandColor(m.providerId, resolvedTheme, idx),
      widthPct: aggregate.coverage * m.weight * m.remaining * 100,
      aging: m.state === "aging",
      weight: m.weight,
    }));
    if (segs.length <= 6) return segs;
    const byWeight = [...segs].sort((a, b) => b.weight - a.weight);
    const keepIds = new Set(byWeight.slice(0, 5).map((s) => s.id));
    const kept = segs.filter((s) => keepIds.has(s.id));
    const overflow = segs.filter((s) => !keepIds.has(s.id));
    const overflowWidth = overflow.reduce((sum, s) => sum + s.widthPct, 0);
    return [
      ...kept,
      {
        id: "__other__",
        label: isZh ? `其他 ${overflow.length} 家` : `Other ${overflow.length}`,
        color: "var(--app-text-tertiary)",
        widthPct: overflowWidth,
        aging: overflow.some((s) => s.aging),
        weight: overflow.reduce((sum, s) => sum + s.weight, 0),
      },
    ];
  }, [aggregate.members, aggregate.coverage, resolvedTheme, isZh]);

  const absDeltaPts = Math.abs(Math.round(aggregate.delta * 100));
  const deltaSummary =
    aggregate.status === "insufficient"
      ? ""
      : aggregate.delta >= 0.005
        ? isZh
          ? ` · 超前 ${absDeltaPts} 点`
          : ` · +${absDeltaPts} pts fast`
        : aggregate.delta <= -0.005
          ? isZh
            ? ` · 富余 ${absDeltaPts} 点`
            : ` · ${absDeltaPts} pts under`
          : "";

  const metaLine =
    aggregate.status === "insufficient"
      ? isZh
        ? `${activeCount}/${totalConfigured} 订阅可读 · 覆盖率不足 50%`
        : `${activeCount}/${totalConfigured} readable · coverage below 50%`
      : isZh
        ? `匀速应剩 ${formatFractionPercent(aggregate.expectedRemaining)}% · ${activeCount}/${totalConfigured} 订阅${aggregate.approximate ? " · 含陈旧读数" : ""} · ${horizon === "budget" ? (mixedCadence ? "各自周期（周 / 月）" : "周窗口") : "5h 会话"} · ${weightMode === "price" ? "按月费加权" : weightMode === "equal" ? "等权" : "自定义权重"}`
        : `Expected ${formatFractionPercent(aggregate.expectedRemaining)}% left · ${activeCount}/${totalConfigured} active${aggregate.approximate ? " · approx" : ""} · ${horizon === "budget" ? (mixedCadence ? "Mixed (week / month)" : "Budget cycle") : "5h session"} · ${weightMode === "price" ? "By price" : weightMode === "equal" ? "Equal" : "Custom"}`;

  // E12: Empty state when 0 members configured or all excluded with 0 active
  if (totalConfigured === 0) {
    return (
      <section
        className={cn(
          "rounded-[14px] border border-[var(--app-border)] bg-[var(--app-surface)] p-4",
          className,
        )}
        aria-label={t("ui.ai_quota_aggregate", "AI Quota Aggregate")}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--app-text-tertiary)]">
              {isZh ? "AI 配额 · 综合" : "AI QUOTA · AGGREGATE"}
            </div>
            <p className="mt-1 text-xs text-[var(--app-text-muted)]">
              {isZh
                ? "没有可读取的订阅配额。连接 Claude、ChatGPT Codex 或 Antigravity 后即可显示综合节奏。"
                : "No subscription quotas available yet. Connect Claude, Codex, or Antigravity to view aggregate pacing."}
            </p>
          </div>
          {onConnectProviders && (
            <button
              type="button"
              onClick={onConnectProviders}
              className="shrink-0 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-raised)] px-3 py-1.5 text-xs font-medium text-[var(--app-text)] hover:opacity-90 cursor-pointer"
            >
              {isZh ? "去连接" : "Connect"}
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      ref={rootRef}
      className={cn(
        "relative rounded-[14px] border border-[var(--app-border)] bg-[var(--app-surface)] text-[var(--app-text)]",
        compact ? "p-3" : "p-[16px_18px]",
        className,
      )}
      aria-label={isZh ? "AI 配额综合" : "AI Quota Aggregate"}
    >
      {/* Top row: Hero + Status + Segmented Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--app-text-tertiary)]">
            {isZh ? "AI 配额 · 综合" : "AI QUOTA · AGGREGATE"}
            {aggregate.singleEffective && (
              <span className="ml-2 font-normal normal-case tracking-normal text-[var(--app-text-tertiary)]">
                ({isZh ? "单订阅" : "single source"})
              </span>
            )}
          </div>
          <div
            className={cn(
              "mt-0.5 font-semibold tracking-[-0.03em] tabular-nums",
              compact ? "text-[22px] leading-[26px]" : "text-[34px] leading-[38px]",
            )}
          >
            {aggregate.status === "insufficient" ? (
              <span>
                —
                <small className="ml-1.5 text-xs font-medium tracking-normal text-[var(--app-text-muted)]">
                  {isZh ? "覆盖不足，不给出综合值" : "Insufficient coverage"}
                </small>
              </span>
            ) : (
              <span className={heroColor}>
                {aggregate.approximate ? "≈" : ""}
                {formatFractionPercent(aggregate.remaining)}%
                <small className="ml-1.5 text-sm font-medium tracking-normal text-[var(--app-text-muted)]">
                  {isZh ? "剩余" : "left"}
                </small>
              </span>
            )}
          </div>
          <div
            className={cn(
              "mt-0.5 inline-flex items-center gap-1.5 text-xs font-semibold",
              statusTone,
            )}
          >
            <span className="h-[7px] w-[7px] rounded-full bg-current" />
            <span>
              {formatPaceStatusLabel(aggregate.status, lang)}
              {deltaSummary}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
            {metaLine}
          </div>
        </div>

        {/* Controls: Horizon + Weight Mode */}
        <div className="flex flex-wrap items-center gap-2">
          {onHorizonChange && (
            <div
              className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-[11px]"
              role="group"
              aria-label={isZh ? "视角切换" : "Horizon"}
            >
              {(
                [
                  { id: "budget", label: isZh ? "预算窗口" : "Budget" },
                  { id: "session", label: isZh ? "5h 会话" : "5h Session" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={horizon === item.id}
                  onClick={() => onHorizonChange(item.id)}
                  className={cn(
                    "rounded-[7px] px-2.5 py-1 whitespace-nowrap transition-colors cursor-pointer",
                    horizon === item.id
                      ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                      : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {onWeightModeChange && (
            <div
              className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-[11px]"
              role="group"
              aria-label={isZh ? "综合权重" : "Weight mode"}
            >
              {(
                [
                  { id: "price", label: isZh ? "按月费" : "By price" },
                  { id: "equal", label: isZh ? "等权" : "Equal" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={weightMode === item.id}
                  onClick={() => onWeightModeChange(item.id)}
                  className={cn(
                    "rounded-[7px] px-2.5 py-1 whitespace-nowrap transition-colors cursor-pointer",
                    weightMode === item.id
                      ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                      : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Stacked Progress Zone + Breakdown Popover */}
      <div
        className="relative mt-2.5"
        onMouseEnter={() => {
          if (!compact) setHoveredZone(true);
        }}
        onMouseLeave={() => {
          if (!compact) {
            setHoveredZone(false);
            setHoveredProviderId(null);
          }
        }}
      >
        <button
          type="button"
          aria-expanded={showPopover}
          aria-label={
            aggregate.members.length > 0
              ? `Aggregate remaining ${formatFractionPercent(aggregate.remaining)}%, expected ${formatFractionPercent(aggregate.expectedRemaining)}%. Click for weight breakdown.`
              : "Aggregate quota bar"
          }
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
          }}
          className="block w-full py-2 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--app-accent)] rounded-md"
        >
          <div className={cn("relative w-full", compact ? "h-2" : "h-[10px]")}>
            <div className="absolute inset-0 overflow-hidden rounded-full bg-[var(--app-track)]">
              {(() => {
                let leftPct = 0;
                return stackedSegments.map((seg) => {
                  const currentLeft = leftPct;
                  leftPct += seg.widthPct;
                  if (seg.widthPct <= 0) return null;
                  return (
                    <div
                      key={seg.id}
                      onMouseEnter={() =>
                        seg.id !== "__other__" ? setHoveredProviderId(seg.id) : undefined
                      }
                      onMouseLeave={() => setHoveredProviderId(null)}
                      className={cn(
                        "absolute top-0 bottom-0 transition-all duration-300 motion-reduce:transition-none",
                        seg.aging && "opacity-60",
                      )}
                      style={{
                        left: `${currentLeft.toFixed(3)}%`,
                        width: `calc(${seg.widthPct.toFixed(3)}% - 1.5px)`,
                        backgroundColor: seg.color,
                      }}
                    />
                  );
                });
              })()}
              {aggregate.coverage < 1 && (
                <div
                  className="kuota-hatch absolute top-0 bottom-0 right-0"
                  style={{ width: `${((1 - aggregate.coverage) * 100).toFixed(3)}%` }}
                />
              )}
            </div>
            {aggregate.members.length > 0 && (
              <div
                className="pointer-events-none absolute -top-[3px] -bottom-[3px] w-[2px] -ml-[1px] rounded-[1px] bg-[var(--tick)] shadow-[0_0_0_1px_var(--tick-halo)] z-10"
                style={{
                  left: `${(aggregate.coverage * aggregate.expectedRemaining * 100).toFixed(3)}%`,
                }}
                title={
                  isZh
                    ? `综合匀速应剩 ${formatFractionPercent(aggregate.expectedRemaining)}%`
                    : `Aggregate ideal pace ${formatFractionPercent(aggregate.expectedRemaining)}%`
                }
              />
            )}
          </div>
        </button>

        {/* Breakdown Popover (overlay in desktop, inline drawer in compact mode) */}
        {showPopover && (
          <div
            role="dialog"
            aria-label={isZh ? "权重拆解" : "Weight breakdown"}
            className={cn(
              "z-20 rounded-[12px] border border-[var(--app-border-strong)] bg-[var(--app-raised)] p-3.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.6)]",
              compact ? "mt-2" : "absolute left-0 right-0 top-full mt-1",
            )}
          >
            {aggregate.members.length === 0 ? (
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--app-text)]">
                  {isZh ? "没有可计入的订阅" : "No eligible subscriptions"}
                </h3>
                <p className="mt-1 text-xs text-[var(--app-text-muted)]">
                  {isZh
                    ? "连接至少一个带重置周期的订阅后才会出现综合值。"
                    : "Connect at least one subscription with a reset cycle."}
                </p>
              </div>
            ) : (
              <>
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-semibold text-[var(--app-text)]">
                    {isZh
                      ? "权重拆解 · 每条泳道宽度 = 权重，泳道内是该订阅自己的剩余与白线"
                      : "Weight Breakdown · Lane width = weight, tick = individual pace"}
                  </h3>
                  <span className="text-[11px] text-[var(--app-text-tertiary)]">
                    {isZh ? "点击条可固定/收起" : "Click bar to pin"}
                  </span>
                </div>

                {/* Swimlanes */}
                <div className="mb-2 flex gap-1">
                  {aggregate.members.map((m, idx) => {
                    const flexVal = Math.max(0.02, aggregate.coverage * m.weight);
                    const key = memberKey(m);
                    const label = memberLabel(m);
                    const brandColor = getProviderBrandColor(m.providerId, resolvedTheme, idx);
                    const showLabel = aggregate.coverage * m.weight >= 0.08;
                    return (
                      <div
                        key={key}
                        onMouseEnter={() => setHoveredProviderId(key)}
                        onMouseLeave={() => setHoveredProviderId(null)}
                        style={{ flex: flexVal }}
                        className="min-w-[10px]"
                      >
                        <PacedProgress
                          remainingPercent={m.remaining * 100}
                          idealRemainingPercent={m.expectedRemaining * 100}
                          quality="exact"
                          freshness={m.freshness}
                          fillColor={brandColor}
                          showLegend={false}
                          heightClass="h-1.5"
                        />
                        <div className="mt-1 truncate text-[10px] text-[var(--app-text-tertiary)]">
                          {showLabel ? `${label} · ${Math.round(m.weight * 100)}%` : "\u00a0"}
                        </div>
                      </div>
                    );
                  })}
                  {aggregate.excluded.map((ex) => (
                    <div
                      key={`ex-${memberKey(ex)}`}
                      style={{ flex: Math.max(0.02, ex.share) }}
                      className="min-w-[10px]"
                    >
                      <div className="kuota-hatch h-1.5 rounded-full bg-[var(--app-track)]" />
                      <div className="mt-1 truncate text-[10px] text-[var(--app-text-tertiary)]">
                        {memberLabel(ex)} · {isZh ? "未计入" : "excluded"}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Breakdown Table */}
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-[var(--app-border)] text-[11px] font-semibold text-[var(--app-text-tertiary)]">
                        <th className="py-1.5 px-2 text-left">{isZh ? "订阅" : "Subscription"}</th>
                        <th className="py-1.5 px-2 text-right">{isZh ? "权重 ŵ" : "Weight ŵ"}</th>
                        <th className="py-1.5 px-2 text-right">{isZh ? "剩余 r" : "Left r"}</th>
                        <th className="py-1.5 px-2 text-right">
                          {isZh ? "应剩 1−e" : "Ideal 1−e"}
                        </th>
                        <th className="py-1.5 px-2 text-right">{isZh ? "偏差 Δ" : "Delta Δ"}</th>
                        <th className="py-1.5 px-2 text-right">
                          {isZh ? "贡献 ŵ·Δ" : "Contrib ŵ·Δ"}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {aggregate.members.map((m, idx) => {
                        const key = memberKey(m);
                        const label = memberLabel(m);
                        const color = getProviderBrandColor(m.providerId, resolvedTheme, idx);
                        const isHighlighted = hoveredProviderId === key;
                        return (
                          <tr
                            key={key}
                            onClick={() => onSelectProvider?.(m.providerId)}
                            className={cn(
                              "cursor-pointer transition-colors",
                              isHighlighted && "bg-[var(--app-accent-soft)]",
                            )}
                          >
                            <td className="py-1.5 px-2 text-left whitespace-nowrap">
                              <span
                                className="mr-1.5 inline-block h-2 w-2 rounded-[3px]"
                                style={{ backgroundColor: color }}
                              />
                              <span className="font-medium text-[var(--app-text)]">
                                {label} · {localizeWindowLabel(formatWindowLabel(m.windowId), t)}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-right text-[var(--app-text-muted)]">
                              {(m.weight * 100).toFixed(1)}%
                              {m.weightEstimated ? (isZh ? " 估" : " est") : ""}
                            </td>
                            <td className="py-1.5 px-2 text-right text-[var(--app-text)]">
                              {m.state === "aging" ? "≤" : ""}
                              {formatFractionPercent(m.remaining)}%
                            </td>
                            <td className="py-1.5 px-2 text-right text-[var(--app-text-muted)]">
                              {formatFractionPercent(m.expectedRemaining)}%
                            </td>
                            <td className="py-1.5 px-2 text-right text-[var(--app-text-muted)]">
                              {formatPoints(m.delta)}
                            </td>
                            <td
                              className={cn(
                                "py-1.5 px-2 text-right font-semibold",
                                Math.abs(m.contribution) >= 0.05
                                  ? m.contribution > 0
                                    ? "text-[var(--warn)]"
                                    : "text-[var(--app-text)]"
                                  : "text-[var(--app-text-muted)]",
                              )}
                            >
                              {formatSignedDelta(m.contribution)}
                            </td>
                          </tr>
                        );
                      })}
                      {aggregate.excluded.map((ex) => (
                        <tr key={`row-ex-${memberKey(ex)}`}>
                          <td className="py-1.5 px-2 text-left text-[var(--app-text-tertiary)]">
                            {memberLabel(ex)}
                          </td>
                          <td
                            colSpan={5}
                            className="py-1.5 px-2 text-left text-[var(--app-text-tertiary)]"
                          >
                            {EXCLUDED_REASON_LABELS[lang][ex.reason]} —{" "}
                            {isZh
                              ? `不参与计算（占全部订阅权重的 ${Math.round(ex.share * 100)}%）`
                              : `excluded (${Math.round(ex.share * 100)}% of total weight)`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-[var(--app-border-strong)] font-semibold text-[var(--app-text)]">
                        <td className="py-1.5 px-2 text-left">{isZh ? "综合" : "Aggregate"}</td>
                        <td className="py-1.5 px-2 text-right">
                          {Math.round(aggregate.coverage * 100)}% {isZh ? "覆盖" : "cov"}
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          {formatFractionPercent(aggregate.remaining)}%
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          {formatFractionPercent(aggregate.expectedRemaining)}%
                        </td>
                        <td className="py-1.5 px-2 text-right" />
                        <td className="py-1.5 px-2 text-right">
                          {formatSignedDelta(aggregate.delta)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Algebraic verification formula */}
                {!compact && (
                  <div className="mt-2.5 overflow-x-auto whitespace-nowrap rounded-[9px] border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-text-muted)]">
                    R = Σ ŵ·r ={" "}
                    {aggregate.members
                      .map((m) => `${m.weight.toFixed(3)}×${m.remaining.toFixed(2)}`)
                      .join(" + ")}{" "}
                    ={" "}
                    <b className="font-semibold text-[var(--app-text)]">
                      {aggregate.remaining.toFixed(3)}
                    </b>
                    <br />P = Σ ŵ·(1−e) ={" "}
                    {aggregate.members
                      .map((m) => `${m.weight.toFixed(3)}×${m.expectedRemaining.toFixed(3)}`)
                      .join(" + ")}{" "}
                    ={" "}
                    <b className="font-semibold text-[var(--app-text)]">
                      {aggregate.expectedRemaining.toFixed(3)}
                    </b>
                    {"  "}Δ = P − R ={" "}
                    <b className="font-semibold text-[var(--app-text)]">
                      {(aggregate.delta >= 0 ? "+" : "") + aggregate.delta.toFixed(3)}
                    </b>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[var(--app-text-muted)] tabular-nums">
        {aggregate.members.map((m, idx) => {
          const color = getProviderBrandColor(m.providerId, resolvedTheme, idx);
          return (
            <span key={memberKey(m)} className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ backgroundColor: color }} />
              <span>{memberLabel(m)}</span>
              <span className="font-semibold text-[var(--app-text)]">
                {m.state === "aging" ? "≤" : ""}
                {formatFractionPercent(m.remaining)}%
              </span>
              <span className="text-[var(--app-text-tertiary)]">
                {isZh ? `权重 ${Math.round(m.weight * 100)}%` : `wt ${Math.round(m.weight * 100)}%`}
              </span>
            </span>
          );
        })}
        {aggregate.excluded.map((ex) => (
          <span key={`leg-ex-${memberKey(ex)}`} className="inline-flex items-center gap-1.5">
            <span className="kuota-hatch h-2 w-2 shrink-0 rounded-[3px] border border-[var(--app-border-strong)]" />
            <span className="line-through text-[var(--app-text-tertiary)]">{memberLabel(ex)}</span>
            <span className="text-[var(--app-text-tertiary)]">
              {EXCLUDED_REASON_LABELS[lang][ex.reason]}
            </span>
          </span>
        ))}
      </div>

      {/* Worst-item alert (averages never appear alone) */}
      {aggregate.worst && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-[9px] border border-[var(--app-border-strong)] bg-[var(--app-raised)] px-2.5 py-1.5 text-xs tabular-nums">
            <span
              className={cn(
                "h-[7px] w-[7px] rounded-full",
                aggregate.worst.kind === "exhausted" ? "bg-[var(--danger)]" : "bg-[var(--warn)]",
              )}
            />
            <span>
              <strong className="font-semibold text-[var(--app-text)]">
                {aggregate.worst.accountLabel || aggregate.worst.accountId
                  ? memberLabel(aggregate.worst)
                  : aggregate.worst.providers
                      .map((id) => getProviderMeta(id).shortName)
                      .join(isZh ? "、" : ", ")}
              </strong>{" "}
              {aggregate.worst.kind === "exhausted"
                ? isZh
                  ? `已耗尽 · ${formatRemainingDuration(aggregate.worst.resetsAt - now.getTime())} 后恢复`
                  : `Exhausted · resets in ${formatRemainingDuration(aggregate.worst.resetsAt - now.getTime())}`
                : isZh
                  ? `明显超前 ${formatPoints(aggregate.worst.delta)} 点 · 剩 ${formatFractionPercent(aggregate.worst.remaining)}%`
                  : `Too fast ${formatPoints(aggregate.worst.delta)} pts · ${formatFractionPercent(aggregate.worst.remaining)}% left`}
            </span>
          </div>
          {!compact && (
            <span className="text-[11px] text-[var(--app-text-tertiary)]">
              {isZh
                ? "平均值不会单独出现：最差的一家始终点名"
                : "Worst member always surfaced alongside aggregate"}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
