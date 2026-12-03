import * as React from "react";
import { cn } from "../../lib/utils.js";
import { useI18n } from "../../lib/i18n.js";

export interface ModelUsageItem {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedUsd: number | null;
  reportedUsd: number | null;
  unpricedRecords: number;
  sharePercent: number;
}

export function TokenBarChart({
  items,
  className,
}: {
  items: readonly ModelUsageItem[];
  className?: string;
}) {
  const { t } = useI18n();
  const maxTokens = Math.max(
    1,
    ...items.map(
      (it) => it.inputTokens + it.outputTokens + it.cacheReadTokens + it.cacheWriteTokens,
    ),
  );

  return (
    <div className={cn("flex flex-col space-y-3 w-full text-xs", className)}>
      {items.length === 0 && (
        <p className="py-8 text-center text-xs text-slate-500 dark:text-zinc-400">
          {t("ui.no_model_usage_recorded_for_this_period", "No model usage recorded for this period")}
        </p>
      )}
      {items.map((item) => {
        const total =
          item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheWriteTokens;
        const inPct = (item.inputTokens / maxTokens) * 100;
        const outPct = (item.outputTokens / maxTokens) * 100;
        const cachePct = ((item.cacheReadTokens + item.cacheWriteTokens) / maxTokens) * 100;
        const costLabels = [
          item.estimatedUsd === null ? null : `API estimate $${item.estimatedUsd.toFixed(2)}`,
          item.reportedUsd === null ? null : `Provider reported $${item.reportedUsd.toFixed(2)}`,
          item.unpricedRecords === 0 ? null : `Cost unavailable: ${item.unpricedRecords} unpriced`,
        ].filter((label): label is string => label !== null);
        const costLabel = costLabels.length > 0 ? costLabels.join(" · ") : "No cost data";

        return (
          <div key={item.model} className="flex flex-col space-y-1">
            <div className="flex items-center justify-between text-zinc-300">
              <span className="font-medium text-zinc-100">{item.model}</span>
              <span className="text-[11px] text-zinc-400">
                {total.toLocaleString()} {t("ui.tokens_453977", "tokens ·")} {item.sharePercent.toFixed(1)}% · {costLabel}
              </span>
            </div>

            {/* Stacked token bar */}
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-zinc-800">
              <div
                className="bg-sky-500 h-full"
                style={{ width: `${inPct}%` }}
                title={`Input tokens: ${item.inputTokens.toLocaleString()}`}
              />
              <div
                className="bg-indigo-500 h-full"
                style={{ width: `${outPct}%` }}
                title={`Output tokens: ${item.outputTokens.toLocaleString()}`}
              />
              <div
                className="bg-emerald-500 h-full"
                style={{ width: `${cachePct}%` }}
                title={`Cache tokens: ${(item.cacheReadTokens + item.cacheWriteTokens).toLocaleString()}`}
              />
            </div>
          </div>
        );
      })}

      <div className="flex items-center space-x-4 text-[10px] text-zinc-400 pt-2 border-t border-zinc-800/60">
        <span className="flex items-center space-x-1">
          <span className="w-2 h-2 rounded-full bg-sky-500 inline-block" />
          <span>{t("ui.input", "Input")}</span>
        </span>
        <span className="flex items-center space-x-1">
          <span className="w-2 h-2 rounded-full bg-indigo-500 inline-block" />
          <span>{t("ui.output", "Output")}</span>
        </span>
        <span className="flex items-center space-x-1">
          <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
          <span>{t("ui.cached", "Cached")}</span>
        </span>
      </div>
    </div>
  );
}
