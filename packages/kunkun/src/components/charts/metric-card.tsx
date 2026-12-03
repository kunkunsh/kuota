import * as React from "react";
import { cn } from "../../lib/utils.js";
import { useI18n } from "../../lib/i18n.js";

export interface MetricCardSegment {
  label: string;
  value: string;
  sharePercent: number;
  color?: string;
}

export interface MetricCardProps extends React.HTMLAttributes<HTMLDivElement> {
  title?: string;
  value?: string;
  changePercent?: number | null;
  changeLabel?: string;
  periods?: readonly string[];
  activePeriod?: string;
  onPeriodChange?: (period: string) => void;
  series?: readonly number[];
  previousSeries?: readonly number[];
  startLabel?: string;
  endLabel?: string;
  segments?: readonly MetricCardSegment[];
  className?: string;
}

function buildSparklinePath(values: readonly number[], width: number, height: number): string {
  const valid = values.filter((v) => Number.isFinite(v));
  if (valid.length < 2) return "";
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const span = max - min || 1;
  const padY = 12;
  const plotH = Math.max(1, height - padY * 2);
  return valid
    .map((v, idx) => {
      const x = (idx / (valid.length - 1)) * width;
      const y = padY + plotH - ((v - min) / span) * plotH;
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function MetricCard({
  title = "Metric",
  value = "—",
  changePercent = null,
  changeLabel = "",
  periods = ["7D", "30D", "90D"],
  activePeriod = "30D",
  onPeriodChange,
  series = [],
  previousSeries = [],
  startLabel = "",
  endLabel = "",
  segments = [],
  className,
  ...props
}: MetricCardProps) {
  const { t } = useI18n();
  const [currentPeriod, setCurrentPeriod] = React.useState(activePeriod);

  const width = 360;
  const height = 100;

  const currentPath = React.useMemo(() => buildSparklinePath(series, width, height), [series]);
  const previousPath = React.useMemo(
    () => buildSparklinePath(previousSeries, width, height),
    [previousSeries],
  );

  return (
    <div
      className={cn(
        "rounded-3xl bg-[#0c0c0e] border border-zinc-800/80 p-5 sm:p-6 shadow-2xl space-y-4 select-none w-full",
        className,
      )}
      {...props}
    >
      {/* Top Header Row with Range Switcher */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-zinc-400">{title}</span>

        <div className="flex items-center p-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-[11px]">
          {periods.map((p) => (
            <button
              key={p}
              type="button"
              className={cn(
                "px-2.5 py-0.5 rounded-full font-medium transition-all duration-200",
                currentPeriod === p
                  ? "bg-zinc-800 text-zinc-100 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200",
              )}
              onClick={() => {
                setCurrentPeriod(p);
                onPeriodChange?.(p);
              }}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Primary KPI & Change Delta */}
      <div className="space-y-1">
        <div className="text-3xl font-extrabold text-zinc-100 tracking-tight">{value}</div>
        {typeof changePercent === "number" && Number.isFinite(changePercent) && (
          <div className="flex items-center space-x-1.5 text-xs">
            <span
              className={cn(
                "font-medium inline-flex items-center",
                changePercent >= 0 ? "text-emerald-400" : "text-amber-400",
              )}
            >
              {changePercent >= 0 ? "▲" : "▼"} {Math.abs(changePercent)}%
            </span>
            {changeLabel && <span className="text-zinc-400">{changeLabel}</span>}
          </div>
        )}
      </div>

      {/* Sparkline Chart (rendered only when real series data is provided) */}
      {currentPath ? (
        <div className="relative pt-2 pb-1">
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-24 overflow-visible">
            {previousPath && (
              <path
                d={previousPath}
                fill="none"
                stroke="#52525b"
                strokeWidth={1.5}
                strokeDasharray="3 3"
              />
            )}
            <path
              d={currentPath}
              fill="none"
              stroke="#ffffff"
              strokeWidth={2}
              strokeLinecap="round"
            />
          </svg>
          {(startLabel || endLabel || previousPath) && (
            <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-1 border-b border-zinc-800/60 pb-2">
              <span>{startLabel}</span>
              {previousPath && <span className="text-zinc-400">{t("ui.previous_period", "--- Previous period")}</span>}
              <span>{endLabel}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="py-4 text-center text-[11px] text-zinc-500 border-y border-zinc-800/60">
          {t("ui.no_time_series_data_available", "No time-series data available")}
        </div>
      )}

      {/* Segmented Horizontal Share Bar */}
      {segments.length > 0 && (
        <>
          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden flex space-x-0.5">
            {segments.map((seg, i) => (
              <div
                key={i}
                className={cn("h-full transition-all duration-300", seg.color ?? "bg-zinc-200")}
                style={{ width: `${seg.sharePercent}%` }}
                title={`${seg.label}: ${seg.value} (${seg.sharePercent}%)`}
              />
            ))}
          </div>

          <div className="space-y-2.5 pt-1 text-xs">
            {segments.map((seg, i) => (
              <div key={i} className="flex items-center justify-between gap-3">
                <div className="flex items-center space-x-2 text-zinc-300 min-w-0">
                  <span
                    className={cn(
                      "w-2 h-2 rounded-full shrink-0",
                      seg.color
                        ? seg.color
                        : i === 0
                          ? "bg-white"
                          : i === 1
                            ? "bg-zinc-400"
                            : "bg-zinc-600",
                    )}
                  />
                  <span className="truncate whitespace-nowrap text-zinc-300">{seg.label}</span>
                </div>
                <div className="flex items-center space-x-2.5 text-right shrink-0">
                  <span className="font-semibold text-zinc-100 whitespace-nowrap">{seg.value}</span>
                  <span className="text-zinc-500 w-7 text-right whitespace-nowrap">
                    {seg.sharePercent}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
