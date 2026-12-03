/**
 * Shows locally observed agent sessions, usage totals, API-equivalent value,
 * ROI multiplier, cache efficiency, top models/projects, and token trends.
 * Refreshes only while this route is mounted and never renders conversation content.
 */
import * as React from "react";
import { RefreshCw } from "lucide-react";
import {
  getProviderBrandColor,
  SERIES_BRAND_COLORS_DARK,
  SERIES_BRAND_COLORS_LIGHT,
  type AgentLiveSession,
  type AgentUsagePeriod,
  type AgentUsageShare,
  type AgentUsageSnapshotV1,
  type QuotaSnapshot,
} from "@kuota/core";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { TokenBarChart } from "../charts/token-bar-chart.js";
import { AgentUsageTrend } from "../charts/agent-usage-trend.js";
import { ActivityTerrain } from "../charts/activity-terrain.js";
import { useTheme } from "../../lib/theme.js";
import { cn } from "../../lib/utils.js";
import {
  buildAgentActivityTerrain,
  computeActivitySummary,
  computeCacheHitPercent,
  computeRoiMultiplier,
  computeSubscriptionMonthlySpend,
  computeTokensTotal,
  formatCompactTokens,
  formatCompactUsd,
  formatShortDateKey,
} from "../../lib/usage-metrics.js";
import { useI18n, type I18nContextValue } from "../../lib/i18n.js";

const PROVIDER_LABELS = {
  codex: "Codex",
  claude: "Claude Code",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
} as const;

const PERIOD_OPTIONS: readonly {
  readonly id: AgentUsagePeriod;
  readonly labelKey: string;
  readonly fallback: string;
}[] = [
  { id: "today", labelKey: "ui.period_today", fallback: "Today (1d)" },
  { id: "week", labelKey: "ui.period_7_days", fallback: "7 days" },
  { id: "month", labelKey: "ui.period_30_days", fallback: "30 days" },
];

export interface UsageViewProps {
  readonly snapshots?: readonly QuotaSnapshot[];
  readonly agentUsage?: AgentUsageSnapshotV1 | null;
  readonly agentUsageEnabled?: boolean;
  readonly agentUsageError?: string | null;
  readonly onAgentUsageRefresh?: () => void | Promise<void>;
  readonly onAgentUsageEnable?: () => void | Promise<void>;
  readonly onAgentUsageClear?: () => void | Promise<void>;
  readonly now?: Date;
  readonly defaultPeriod?: AgentUsagePeriod;
}

export function shouldRefreshAgentUsage(
  enabled: boolean,
  refresh: (() => void | Promise<void>) | undefined,
): boolean {
  return enabled && refresh !== undefined;
}

export function agentUsageRefreshIntervalMs(snapshot: AgentUsageSnapshotV1 | null): number {
  return snapshot !== null && snapshot.live.length > 0 ? 15_000 : 60_000;
}

export function formatAgentElapsedTime(startedAt: string, now: Date): string {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "Elapsed time unavailable";
  const seconds = Math.max(0, Math.floor((now.getTime() - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function tokenTotal(session: AgentLiveSession): number {
  return computeTokensTotal(session.tokens);
}

function tokenDescription(session: AgentLiveSession): string {
  return [
    `${session.tokens.input.toLocaleString()} input`,
    `${session.tokens.cacheRead.toLocaleString()} cache read`,
    `${session.tokens.cacheWrite.toLocaleString()} cache write`,
    `${session.tokens.output.toLocaleString()} output`,
  ].join(" · ");
}

function costLabel(session: AgentLiveSession): string {
  const labels = [
    session.estimatedUsd === null ? null : `API estimate $${session.estimatedUsd.toFixed(4)}`,
    session.reportedUsd === null ? null : `Provider reported $${session.reportedUsd.toFixed(4)}`,
  ].filter((label): label is string => label !== null);
  if (labels.length > 0) return labels.join(" · ");
  return session.unpricedRecords > 0 ? "Cost unavailable" : "No cost data";
}

function shareCostText(share: AgentUsageShare): string {
  if (share.totals.estimatedUsd !== null) {
    return formatCompactUsd(share.totals.estimatedUsd);
  }
  if (share.totals.reportedUsd !== null) {
    return formatCompactUsd(share.totals.reportedUsd);
  }
  return "—";
}

function shareCostTitle(share: AgentUsageShare): string | undefined {
  const parts: string[] = [];
  if (share.totals.estimatedUsd !== null) {
    parts.push(`API estimate $${share.totals.estimatedUsd.toFixed(2)}`);
  }
  if (share.totals.reportedUsd !== null) {
    parts.push(`Provider reported $${share.totals.reportedUsd.toFixed(2)}`);
  }
  if (share.totals.unpricedRecords > 0) {
    parts.push(`${share.totals.unpricedRecords} unpriced`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function disabledContent(t: I18nContextValue["t"], onEnable: UsageViewProps["onAgentUsageEnable"]) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.local_agent_tracking_is_off", "Local agent tracking is off")}</CardTitle>
        <CardDescription>
          {t("ui.enable_it_to_read_your_local_codex_claud", "Enable it to read your local Codex, Claude Code, Copilot, and OpenCode usage files.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          {t("ui.kuota_stores_sanitized_token_counts_and_", "Kuota stores sanitized token counts and project basenames on this device for 91 days. It never stores prompts, replies, tool content, credentials, or absolute paths.")}
        </p>
        <button
          type="button"
          aria-label={t("ui.enable_local_agent_tracking", "Enable local agent tracking")}
          onClick={() => void onEnable?.()}
          className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 motion-reduce:transition-none"
        >
          {t("ui.enable_local_agent_tracking", "Enable local agent tracking")}
        </button>
      </CardContent>
    </Card>
  );
}

function emptyContent(t: I18nContextValue["t"], refresh: UsageViewProps["onAgentUsageRefresh"]) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.usage_snapshot_unavailable", "Usage snapshot unavailable")}</CardTitle>
        <CardDescription>{t("ui.kuota_could_not_read_a_local_usage_snaps", "Kuota could not read a local usage snapshot. Source errors are shown per agent.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <button
          type="button"
          aria-label={t("ui.refresh_local_agent_usage", "Refresh local agent usage")}
          onClick={() => void refresh?.()}
          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
        >
          {t("ui.refresh", "Refresh")}
        </button>
      </CardContent>
    </Card>
  );
}

function errorNotice(error: string | null | undefined) {
  return error ? (
    <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
      {error}
    </p>
  ) : null;
}

export function UsageView({
  snapshots = [],
  agentUsage = null,
  agentUsageEnabled = false,
  agentUsageError = null,
  onAgentUsageRefresh,
  onAgentUsageEnable,
  onAgentUsageClear,
  now,
  defaultPeriod = "today",
}: UsageViewProps) {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const [period, setPeriod] = React.useState<AgentUsagePeriod>(defaultPeriod);
  const [localNow, setLocalNow] = React.useState(() => now ?? new Date());
  const [showAllLive, setShowAllLive] = React.useState(false);
  const displayNow = localNow;
  const refreshIntervalMs = agentUsageRefreshIntervalMs(agentUsage);

  React.useEffect(() => {
    if (now !== undefined) setLocalNow(now);
  }, [now]);

  React.useEffect(() => {
    if (!shouldRefreshAgentUsage(agentUsageEnabled, onAgentUsageRefresh)) return;
    void onAgentUsageRefresh?.();
  }, [agentUsageEnabled, onAgentUsageRefresh]);

  React.useEffect(() => {
    if (!shouldRefreshAgentUsage(agentUsageEnabled, onAgentUsageRefresh)) return;
    const timer = window.setInterval(
      () => void onAgentUsageRefresh?.(),
      refreshIntervalMs,
    );
    return () => window.clearInterval(timer);
  }, [agentUsageEnabled, onAgentUsageRefresh, refreshIntervalMs]);

  React.useEffect(() => {
    if (!agentUsageEnabled || (agentUsage?.live.length ?? 0) === 0) return;
    const timer = window.setInterval(() => setLocalNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [agentUsageEnabled, agentUsage?.live.length]);

  const selectedPeriod = agentUsage?.periods[period];
  const totals = selectedPeriod?.totals;
  const modelItems = (selectedPeriod?.models ?? []).map((share) => ({
    model: share.name,
    inputTokens: share.totals.tokens.input,
    outputTokens: share.totals.tokens.output,
    cacheReadTokens: share.totals.tokens.cacheRead,
    cacheWriteTokens: share.totals.tokens.cacheWrite,
    estimatedUsd: share.totals.estimatedUsd,
    reportedUsd: share.totals.reportedUsd,
    unpricedRecords: share.totals.unpricedRecords,
    sharePercent: share.sharePercent,
  }));

  if (!agentUsageEnabled) {
    return <div className="flex flex-col gap-3">{errorNotice(agentUsageError)}{disabledContent(t, onAgentUsageEnable)}</div>;
  }
  if (agentUsage === null) {
    return <div className="flex flex-col gap-3">{errorNotice(agentUsageError)}{emptyContent(t, onAgentUsageRefresh)}</div>;
  }

  const liveSessions = agentUsage.live;
  const totalTokens = computeTokensTotal(totals?.tokens);
  const compactTokens = formatCompactTokens(totalTokens);
  const cacheHitPct = computeCacheHitPercent(totals?.tokens);
  const monthlySpend = computeSubscriptionMonthlySpend(snapshots);
  const roiMultiplier = computeRoiMultiplier(totals?.estimatedUsd, monthlySpend, period);
  const activePeriodOption = PERIOD_OPTIONS.find((opt) => opt.id === period);
  const activePeriodLabel = activePeriodOption
    ? t(activePeriodOption.labelKey, activePeriodOption.fallback)
    : period;

  const periodProviders = selectedPeriod?.providers ?? [];
  const topModels = (selectedPeriod?.models ?? []).slice(0, 5);
  const maxModelTokens = Math.max(1, ...topModels.map((share) => computeTokensTotal(share.totals.tokens)));
  const topProjects = (selectedPeriod?.projects ?? []).slice(0, 5);
  const maxProjectTokens = Math.max(1, ...topProjects.map((share) => computeTokensTotal(share.totals.tokens)));
  const projectPalette =
    resolvedTheme === "dark" ? SERIES_BRAND_COLORS_DARK : SERIES_BRAND_COLORS_LIGHT;

  const activitySummary = computeActivitySummary(agentUsage.days, displayNow);
  const terrainPoints = buildAgentActivityTerrain(agentUsage.days);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            {t("ui.agent_usage", "Agent usage")}
          </h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {t("ui.local_session_activity_token_counts_and_", "Local session activity, token counts, and cost provenance.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t("ui.agent_usage_period", "Agent usage period")}
            className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-xs"
          >
            {PERIOD_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={period === item.id}
                onClick={() => setPeriod(item.id)}
                className={cn(
                  "rounded-[7px] px-2.5 py-1 transition-colors cursor-pointer",
                  period === item.id
                    ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                {t(item.labelKey, item.fallback)}
              </button>
            ))}
          </div>
          {onAgentUsageRefresh !== undefined && (
            <button
              type="button"
              aria-label={t("ui.refresh_local_agent_usage", "Refresh local agent usage")}
              onClick={() => void onAgentUsageRefresh()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.refresh", "Refresh")}
            </button>
          )}
          {onAgentUsageClear !== undefined && (
            <button
              type="button"
              aria-label={t("ui.clear_saved_agent_usage_and_pause_tracki", "Clear saved agent usage and pause tracking")}
              onClick={() => void onAgentUsageClear()}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
            >
              {t("ui.clear_local_data", "Clear local data")}
            </button>
          )}
        </div>
      </header>

      {errorNotice(agentUsageError)}

      <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
        <span className="font-semibold text-amber-700 dark:text-amber-200">{t("ui.cost_labels", "Cost labels:")}</span>{" "}
        {t("ui.api_estimates_use_public_api_rates_and_a", "API estimates use public API rates and are not a subscription bill. Provider-reported costs stay separate.")}
      </div>

      {/* Hero Spending / API Value Card */}
      <Card>
        <CardContent className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[var(--app-text-muted)]">
              <span className="font-semibold text-[var(--app-text)]">{t("ui.api_equivalent_value", "API-equivalent value")}</span>
              <Badge variant="outline" className="text-[11px] font-medium">
                {activePeriodLabel}
              </Badge>
            </div>
            {roiMultiplier !== null && (
              <Badge
                variant="success"
                className="tabular-nums"
                title={
                  monthlySpend !== null
                    ? `Estimated API value divided by prorated $${monthlySpend.toFixed(0)}/mo subscription spend`
                    : undefined
                }
              >
                {roiMultiplier}× ROI
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-2.5">
            <span
              className="text-3xl font-semibold tracking-[-0.02em] tabular-nums text-[var(--app-text)]"
              title={
                totals?.estimatedUsd !== null && totals?.estimatedUsd !== undefined
                  ? `$${totals.estimatedUsd.toFixed(2)}`
                  : undefined
              }
            >
              {totals?.estimatedUsd === null || totals?.estimatedUsd === undefined
                ? "Unavailable"
                : `≥ ${formatCompactUsd(totals.estimatedUsd)}`}
            </span>
            {totals?.estimatedUsd !== null &&
              totals?.estimatedUsd !== undefined &&
              totals.estimatedUsd >= 1_000 && (
                <span className="text-xs text-[var(--app-text-tertiary)] tabular-nums">
                  ($
                  {totals.estimatedUsd.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{" "}
                  {t("ui.exact", "exact)")}
                </span>
              )}
          </div>

          <div className="flex h-2 gap-1">
            {periodProviders.length > 0 ? (
              periodProviders.map((p, i) => (
                <div
                  key={p.id}
                  className="rounded-full transition-all"
                  style={{
                    flex: Math.max(2, p.sharePercent),
                    backgroundColor: getProviderBrandColor(p.name, resolvedTheme, i),
                  }}
                  title={`${PROVIDER_LABELS[p.provider ?? "codex"] ?? p.name}: ${computeTokensTotal(p.totals.tokens).toLocaleString()} tokens (${p.sharePercent.toFixed(1)}%)`}
                />
              ))
            ) : (
              <div className="flex-1 rounded-full bg-[var(--app-track)]" />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--app-text-muted)]">
            <span className="tabular-nums" title={`${totalTokens.toLocaleString()} tokens`}>
              {compactTokens} {t("ui.tokens_453977", "tokens ·")} {cacheHitPct}{t("ui.from_cache", "% from cache")}
            </span>
            {periodProviders.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--app-text-tertiary)]">
                {periodProviders.map((p, i) => (
                  <span key={p.id} className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: getProviderBrandColor(p.name, resolvedTheme, i) }}
                      aria-hidden="true"
                    />
                    <span>{PROVIDER_LABELS[p.provider ?? "codex"] ?? p.name}</span>
                    <span className="tabular-nums">{p.sharePercent.toFixed(0)}%</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm">{t("ui.now_e3b820", "Now")}</CardTitle>
            <CardDescription>{t("ui.active_local_agent_sessions", "Active local agent sessions")}</CardDescription>
          </div>
          <Badge variant="outline" aria-label={`${liveSessions.length} active agent sessions`}>
            {liveSessions.length} {t("ui.active_2bb6b9", "active")}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-2">
          {liveSessions.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-500 dark:text-zinc-400">{t("ui.no_active_agent_sessions", "No active agent sessions")}</p>
          ) : (
            <>
              {(liveSessions.length <= 4 || showAllLive ? liveSessions : liveSessions.slice(0, 4)).map((session) => (
                <div
                  key={`${session.provider}:${session.id}`}
                  className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-zinc-800 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-slate-900 dark:text-zinc-100">
                        <ProviderIcon
                          provider={session.provider}
                          size={15}
                          className="mr-1.5 align-[-2px]"
                          aria-hidden="true"
                        />
                        {PROVIDER_LABELS[session.provider]}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" aria-hidden="true" />
                        {t("ui.working", "Working")}
                      </span>
                      <span className="font-mono text-slate-600 dark:text-zinc-300">{session.model}</span>
                      <span className="text-slate-500 dark:text-zinc-400">· {session.project || "Project unavailable"}</span>
                    </div>
                    <div className="mt-1 text-slate-500 dark:text-zinc-400">
                      {tokenTotal(session).toLocaleString()} {t("ui.tokens_453977", "tokens ·")} {tokenDescription(session)} · {costLabel(session)}
                    </div>
                  </div>
                  <time className="font-mono text-slate-500 dark:text-zinc-400" dateTime={session.startedAt}>
                    {formatAgentElapsedTime(session.startedAt, displayNow)}
                  </time>
                </div>
              ))}
              {liveSessions.length > 4 && (
                <button
                  type="button"
                  aria-expanded={showAllLive}
                  onClick={() => setShowAllLive((value) => !value)}
                  className="w-full rounded-lg py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-300 dark:hover:bg-zinc-800 motion-reduce:transition-none"
                >
                  {showAllLive ? "Show fewer sessions" : `Show ${liveSessions.length - 4} more sessions`}
                </button>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("ui.total_tokens", "Total tokens")}</CardDescription>
            <CardTitle className="text-xl tabular-nums" title={totalTokens.toLocaleString()}>
              {compactTokens}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
            {totalTokens >= 1000 ? `${totalTokens.toLocaleString()} · ` : ""}
            {totals?.recordCount ?? 0} {t("ui.usage_records", "usage records ·")} {activePeriodLabel}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("ui.api_equivalent_estimate", "API-equivalent estimate")}</CardDescription>
            <CardTitle
              className="text-xl tabular-nums"
              title={
                totals?.estimatedUsd === null || totals?.estimatedUsd === undefined
                  ? undefined
                  : `$${totals.estimatedUsd.toFixed(2)}`
              }
            >
              {totals?.estimatedUsd === null || totals?.estimatedUsd === undefined
                ? "Unavailable"
                : formatCompactUsd(totals.estimatedUsd)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400">
            {t("ui.based_on_known_model_rates_not_a_subscri", "Based on known model rates; not a subscription bill")}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("ui.cache_efficiency", "Cache efficiency")}</CardDescription>
            <CardTitle className="text-xl tabular-nums">{cacheHitPct}%</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
            {formatCompactTokens(totals?.tokens.cacheRead ?? 0)} {t("ui.cache_read", "cache read ·")} {activePeriodLabel}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("ui.provider_reported_cost", "Provider-reported cost")}</CardDescription>
            <CardTitle
              className="text-xl tabular-nums"
              title={
                totals?.reportedUsd === null || totals?.reportedUsd === undefined
                  ? undefined
                  : `$${totals.reportedUsd.toFixed(2)}`
              }
            >
              {totals?.reportedUsd === null || totals?.reportedUsd === undefined
                ? "Unavailable"
                : formatCompactUsd(totals.reportedUsd)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
            {totals?.unpricedRecords ?? 0} {t("ui.unpriced_separate_from_estimates", "unpriced · separate from estimates")}
          </CardContent>
        </Card>
      </div>

      {/* Models & Projects side-by-side cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
            <div>
              <CardTitle className="text-sm">{t("ui.models", "Models")}</CardTitle>
              <CardDescription>{t("ui.top_5_models", "Top 5 models ·")} {activePeriodLabel}</CardDescription>
            </div>
            <Badge variant="outline">{topModels.length}</Badge>
          </CardHeader>
          <CardContent className="space-y-3">
            {topModels.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-zinc-400">
                {t("ui.no_model_usage_recorded_for_this_period", "No model usage recorded for this period")}
              </p>
            ) : (
              topModels.map((share, index) => {
                const shareTokens = computeTokensTotal(share.totals.tokens);
                const widthPct = Math.max(4, Math.round((shareTokens / maxModelTokens) * 100));
                const barColor = getProviderBrandColor(
                  share.provider ?? "codex",
                  resolvedTheme,
                  index,
                );
                return (
                  <div key={share.id} className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {share.provider && (
                          <ProviderIcon
                            provider={share.provider}
                            size={14}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate font-medium text-[var(--app-text)]">
                          {share.name}
                        </span>
                      </div>
                      <span
                        className="shrink-0 text-[11px] text-[var(--app-text-muted)] tabular-nums"
                        title={[`${shareTokens.toLocaleString()} tokens`, shareCostTitle(share)]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {formatCompactTokens(shareTokens)} · {shareCostText(share)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--app-track)]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
            <div>
              <CardTitle className="text-sm">{t("ui.projects", "Projects")}</CardTitle>
              <CardDescription>{t("ui.top_5_projects", "Top 5 projects ·")} {activePeriodLabel}</CardDescription>
            </div>
            <Badge variant="outline">{topProjects.length}</Badge>
          </CardHeader>
          <CardContent className="space-y-3">
            {topProjects.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-zinc-400">
                {t("ui.no_project_usage_recorded_for_this_perio", "No project usage recorded for this period")}
              </p>
            ) : (
              topProjects.map((share, index) => {
                const shareTokens = computeTokensTotal(share.totals.tokens);
                const widthPct = Math.max(4, Math.round((shareTokens / maxProjectTokens) * 100));
                const barColor = projectPalette[index % projectPalette.length] ?? "#3CCFB4";
                return (
                  <div key={share.id} className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-[var(--app-text)]">
                        {share.name || "Project unavailable"}
                      </span>
                      <span
                        className="shrink-0 text-[11px] text-[var(--app-text-muted)] tabular-nums"
                        title={[`${shareTokens.toLocaleString()} tokens`, shareCostTitle(share)]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {formatCompactTokens(shareTokens)} · {shareCostText(share)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--app-track)]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </div>

      {/* Activity Heatmap & Streak */}
      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm">{t("ui.activity_streak", "Activity & Streak")}</CardTitle>
            <CardDescription>{t("ui.91_day_local_coding_activity", "91-day local coding activity")}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Badge variant="warning" className="tabular-nums">
              🔥 {activitySummary.currentStreakDays}d
            </Badge>
            <span className="text-[var(--app-text-muted)] tabular-nums">
              {t("ui.active_days", "Active days:")}{" "}
              <strong className="font-semibold text-[var(--app-text)]">
                {activitySummary.activeDaysCount}
              </strong>
            </span>
            <span
              className="text-[var(--app-text-muted)] tabular-nums"
              title={
                activitySummary.busiestDay
                  ? `${activitySummary.busiestDay.tokens.toLocaleString()} tokens`
                  : undefined
              }
            >
              {t("ui.busiest_day", "Busiest day:")}{" "}
              <strong className="font-semibold text-[var(--app-text)]">
                {activitySummary.busiestDay
                  ? `${formatShortDateKey(activitySummary.busiestDay.date)} · ${formatCompactTokens(activitySummary.busiestDay.tokens)}`
                  : "—"}
              </strong>
            </span>
          </div>
        </CardHeader>
        <CardContent>
          <ActivityTerrain
            title={t("ui.activity", "Activity")}
            subtitle={`91-day local history · ${formatCompactTokens(activitySummary.totalTokens)} tokens`}
            data={terrainPoints}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm">{t("ui.trend", "Trend")}</CardTitle>
            <CardDescription>{t("ui.token_activity_by_local_hour_or_day", "Token activity by local hour or day")}</CardDescription>
          </div>
          <Badge variant="outline">{activePeriodLabel}</Badge>
        </CardHeader>
        <CardContent>
          <AgentUsageTrend snapshot={agentUsage} period={period} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">{t("ui.model_breakdown", "Model breakdown")}</CardTitle>
          <CardDescription>{t("ui.input_cached_input_output_and_known_cost", "Input, cached input, output, and known cost provenance")}</CardDescription>
        </CardHeader>
        <CardContent>
          <TokenBarChart items={modelItems} />
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 text-xs text-slate-500 dark:text-zinc-400 sm:grid-cols-4">
        {agentUsage.sources.map((source) => (
          <div key={source.provider} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-zinc-800">
            <span className="font-medium text-slate-700 dark:text-zinc-200">{PROVIDER_LABELS[source.provider]}</span>
            <span className="ml-2">{source.errorCode === null ? source.state : `${source.state} · ${source.errorCode}`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
