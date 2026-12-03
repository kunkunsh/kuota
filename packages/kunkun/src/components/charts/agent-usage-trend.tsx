/**
 * Renders local agent token buckets for the selected calendar period.
 * It consumes only the validated snapshot and does not synthesize activity points.
 */
import * as React from "react";
import {
  AGENT_PROVIDER_IDS,
  type AgentProviderId,
  type AgentUsageBucket,
  type AgentUsagePeriod,
  type AgentUsageSnapshotV1,
} from "@kuota/core";
import { useI18n } from "../../lib/i18n.js";

const PROVIDER_LABELS: Record<AgentProviderId, string> = {
  codex: "Codex",
  claude: "Claude Code",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
};

const PROVIDER_COLORS: Record<AgentProviderId, string> = {
  codex: "#10b981",
  claude: "#f97316",
  copilot: "#8b5cf6",
  opencode: "#3b82f6",
};

export function selectAgentUsageBuckets(
  snapshot: AgentUsageSnapshotV1,
  period: AgentUsagePeriod,
): readonly AgentUsageBucket[] {
  const bounds = snapshot.periods[period];
  const candidates = period === "today" ? snapshot.hours : snapshot.days;
  const from = Date.parse(bounds.fromAt);
  const to = Date.parse(bounds.toAt);
  return candidates.filter((bucket) => {
    const time = Date.parse(bucket.startAt);
    return time >= from && time < to;
  });
}

function providerTokenCount(bucket: AgentUsageBucket, provider: AgentProviderId): number {
  const tokens = bucket.providers[provider]?.tokens;
  return tokens === undefined
    ? 0
    : tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;
}

export function AgentUsageTrend({
  snapshot,
  period,
}: {
  snapshot: AgentUsageSnapshotV1 | null;
  period: AgentUsagePeriod;
}) {
  const { t } = useI18n();
  const [selectedProviders, setSelectedProviders] = React.useState<readonly AgentProviderId[]>(AGENT_PROVIDER_IDS);
  const buckets = snapshot === null ? [] : selectAgentUsageBuckets(snapshot, period);
  const total = buckets.reduce(
    (sum, bucket) => sum + selectedProviders.reduce(
      (bucketSum, provider) => bucketSum + providerTokenCount(bucket, provider),
      0,
    ),
    0,
  );
  const hasRecords = buckets.some((bucket) =>
    selectedProviders.some((provider) => (bucket.providers[provider]?.recordCount ?? 0) > 0),
  );
  const maximum = Math.max(
    1,
    ...buckets.map((bucket) => selectedProviders.reduce(
      (sum, provider) => sum + providerTokenCount(bucket, provider),
      0,
    )),
  );

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={t("ui.filter_agent_usage_providers", "Filter agent usage providers")} className="flex flex-wrap gap-2">
        {AGENT_PROVIDER_IDS.map((provider) => {
          const selected = selectedProviders.includes(provider);
          return (
            <button
              key={provider}
              type="button"
              aria-pressed={selected}
              onClick={() => setSelectedProviders((current) =>
                selected ? current.filter((item) => item !== provider) : [...current, provider],
              )}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2 py-1 text-[11px] text-slate-600 opacity-60 aria-pressed:opacity-100 dark:border-zinc-700 dark:text-zinc-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 motion-reduce:transition-none"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: PROVIDER_COLORS[provider] }}
              />
              {PROVIDER_LABELS[provider]}
            </button>
          );
        })}
      </div>
      <figure className="flex flex-col gap-3">
        {hasRecords ? (
          <div
            role="img"
            aria-label={`${period} local agent token usage trend, total ${total.toLocaleString()} tokens`}
            className="flex h-36 w-full items-end gap-1 border-b border-slate-200 dark:border-zinc-800"
          >
            {buckets.map((bucket) => {
              const bucketTotal = selectedProviders.reduce(
                (sum, provider) => sum + providerTokenCount(bucket, provider),
                0,
              );
              const date = new Date(bucket.startAt);
              const label = `${date.toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: period === "today" ? "numeric" : undefined,
              })}: ${bucketTotal.toLocaleString()} tokens`;
              return (
                <div key={bucket.startAt} className="flex h-full min-w-0 flex-1 items-end" title={label}>
                  <div className="flex h-full w-full flex-col justify-end overflow-hidden rounded-t-sm">
                    {selectedProviders.map((provider) => {
                      const count = providerTokenCount(bucket, provider);
                      if (count === 0) return null;
                      return (
                        <div
                          key={provider}
                          className="w-full transition-[height] duration-200 motion-reduce:transition-none"
                          style={{
                            height: `${(count / maximum) * 100}%`,
                            backgroundColor: PROVIDER_COLORS[provider],
                          }}
                          title={`${PROVIDER_LABELS[provider]}: ${count.toLocaleString()} tokens`}
                        />
                      );
                    })}
                  </div>
                  <span className="sr-only">{label}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            role="img"
            aria-label={`${period} local agent token usage trend, no usage recorded`}
            className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-500 dark:border-zinc-700 dark:text-zinc-400"
          >
            {t("ui.no_usage_recorded_for_this_period", "No usage recorded for this period")}
          </div>
        )}
        <figcaption className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
          <span>{period === "today" ? t("ui.hourly_tokens_local_time_c505c4", "Hourly tokens, local time") : t("ui.daily_tokens_local_time_b65ed2", "Daily tokens, local time")}</span>
          <span>{t("ui.total_d8e717", "Total:")} {total.toLocaleString()} {t("ui.tokens", "tokens")}</span>
        </figcaption>
      </figure>
      {hasRecords && (
        <ol className="sr-only" aria-label={`${period} local agent usage details`}>
          {buckets.map((bucket) => {
            const date = new Date(bucket.startAt);
            const timeLabel = date.toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: period === "today" ? "numeric" : undefined,
            });
            const providerDetails = selectedProviders.map((provider) =>
              `${PROVIDER_LABELS[provider]}: ${providerTokenCount(bucket, provider).toLocaleString()} tokens`,
            );
            const bucketTotal = selectedProviders.reduce(
              (sum, provider) => sum + providerTokenCount(bucket, provider),
              0,
            );
            return (
              <li key={bucket.startAt}>
                {timeLabel}: {providerDetails.join(", ")}{t("ui.total", ". Total:")} {bucketTotal.toLocaleString()} {t("ui.tokens_82ee9d", "tokens.")}
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-500 dark:text-zinc-400" aria-label={t("ui.provider_color_legend", "Provider color legend")}>
        {selectedProviders.map((provider) => (
          <span key={provider} className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: PROVIDER_COLORS[provider] }}
            />
            {PROVIDER_LABELS[provider]}
          </span>
        ))}
      </div>
    </div>
  );
}
