/**
 * Shows locally observed agent sessions, usage totals, and token trends.
 * Refreshes only while this route is mounted and never renders conversation content.
 */
import * as React from "react";
import { RefreshCw } from "lucide-react";
import {
  AGENT_USAGE_PERIODS,
  type AgentLiveSession,
  type AgentUsagePeriod,
  type AgentUsageSnapshotV1,
} from "@kuota/core";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { TokenBarChart } from "../charts/token-bar-chart.js";
import { AgentUsageTrend } from "../charts/agent-usage-trend.js";

const PROVIDER_LABELS = {
  codex: "Codex",
  claude: "Claude Code",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
} as const;

export interface UsageViewProps {
  readonly agentUsage?: AgentUsageSnapshotV1 | null;
  readonly agentUsageEnabled?: boolean;
  readonly agentUsageError?: string | null;
  readonly onAgentUsageRefresh?: () => void | Promise<void>;
  readonly onAgentUsageEnable?: () => void | Promise<void>;
  readonly onAgentUsageClear?: () => void | Promise<void>;
  readonly now?: Date;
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
  return session.tokens.input + session.tokens.cacheRead + session.tokens.cacheWrite + session.tokens.output;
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

function disabledContent(onEnable: UsageViewProps["onAgentUsageEnable"]) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Local agent tracking is off</CardTitle>
        <CardDescription>
          Enable it to read your local Codex, Claude Code, Copilot, and OpenCode usage files.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          Kuota stores sanitized token counts and project basenames on this device for 91 days. It never
          stores prompts, replies, tool content, credentials, or absolute paths.
        </p>
        <button
          type="button"
          aria-label="Enable local agent tracking"
          onClick={() => void onEnable?.()}
          className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 motion-reduce:transition-none"
        >
          Enable local agent tracking
        </button>
      </CardContent>
    </Card>
  );
}

function emptyContent(refresh: UsageViewProps["onAgentUsageRefresh"]) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Usage snapshot unavailable</CardTitle>
        <CardDescription>Kuota could not read a local usage snapshot. Source errors are shown per agent.</CardDescription>
      </CardHeader>
      <CardContent>
        <button
          type="button"
          aria-label="Refresh local agent usage"
          onClick={() => void refresh?.()}
          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
        >
          Refresh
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
  agentUsage = null,
  agentUsageEnabled = false,
  agentUsageError = null,
  onAgentUsageRefresh,
  onAgentUsageEnable,
  onAgentUsageClear,
  now,
}: UsageViewProps) {
  const [period, setPeriod] = React.useState<AgentUsagePeriod>("today");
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
    return <div className="flex flex-col gap-3">{errorNotice(agentUsageError)}{disabledContent(onAgentUsageEnable)}</div>;
  }
  if (agentUsage === null) {
    return <div className="flex flex-col gap-3">{errorNotice(agentUsageError)}{emptyContent(onAgentUsageRefresh)}</div>;
  }

  const liveSessions = agentUsage.live;
  const totalTokens = totals === undefined
    ? 0
    : totals.tokens.input + totals.tokens.cacheRead + totals.tokens.cacheWrite + totals.tokens.output;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">Agent usage</h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Local session activity, token counts, and cost provenance.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onAgentUsageRefresh !== undefined && (
            <button
              type="button"
              aria-label="Refresh local agent usage"
              onClick={() => void onAgentUsageRefresh()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
            </button>
          )}
          {onAgentUsageClear !== undefined && (
            <button
              type="button"
              aria-label="Clear saved agent usage and pause tracking"
              onClick={() => void onAgentUsageClear()}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 motion-reduce:transition-none"
            >
              Clear local data
            </button>
          )}
        </div>
      </header>

      {errorNotice(agentUsageError)}

      <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
        <span className="font-semibold text-amber-700 dark:text-amber-200">Cost labels:</span>{" "}
        API estimates use public API rates and are not a subscription bill. Provider-reported costs stay separate.
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm">Now</CardTitle>
            <CardDescription>Active local agent sessions</CardDescription>
          </div>
          <Badge variant="outline" aria-label={`${liveSessions.length} active agent sessions`}>
            {liveSessions.length} active
          </Badge>
        </CardHeader>
        <CardContent className="space-y-2">
          {liveSessions.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-500 dark:text-zinc-400">No active agent sessions</p>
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
                      Working
                    </span>
                      <span className="font-mono text-slate-600 dark:text-zinc-300">{session.model}</span>
                      <span className="text-slate-500 dark:text-zinc-400">· {session.project || "Project unavailable"}</span>
                    </div>
                    <div className="mt-1 text-slate-500 dark:text-zinc-400">
                      {tokenTotal(session).toLocaleString()} tokens · {tokenDescription(session)} · {costLabel(session)}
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
            <CardDescription>Total tokens</CardDescription>
            <CardTitle className="text-xl">{totalTokens.toLocaleString()}</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400">
            {totals?.recordCount ?? 0} usage records · {period}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>API-equivalent estimate</CardDescription>
            <CardTitle className="text-xl">
              {totals?.estimatedUsd === null || totals?.estimatedUsd === undefined
                ? "Unavailable"
                : `$${totals.estimatedUsd.toFixed(2)}`}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400">
            Based on known model rates; not a subscription bill
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Provider-reported cost</CardDescription>
            <CardTitle className="text-xl">
              {totals?.reportedUsd === null || totals?.reportedUsd === undefined
                ? "Unavailable"
                : `$${totals.reportedUsd.toFixed(2)}`}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400">
            Reported values are kept separate from estimates
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Unknown prices</CardDescription>
            <CardTitle className="text-xl">{totals?.unpricedRecords ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500 dark:text-zinc-400">
            Records without an applicable price table entry
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm">Trend</CardTitle>
            <CardDescription>Token activity by local hour or day</CardDescription>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
            <span>Period</span>
            <select
              aria-label="Agent usage period"
              value={period}
              onChange={(event) => {
                const next = event.currentTarget.value;
                const match = AGENT_USAGE_PERIODS.find((candidate) => candidate === next);
                if (match !== undefined) setPeriod(match);
              }}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
            >
              {AGENT_USAGE_PERIODS.map((item) => (
                <option key={item} value={item}>{item[0]?.toUpperCase()}{item.slice(1)}</option>
              ))}
            </select>
          </label>
        </CardHeader>
        <CardContent>
          <AgentUsageTrend snapshot={agentUsage} period={period} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Model breakdown</CardTitle>
          <CardDescription>Input, cached input, output, and known cost provenance</CardDescription>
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
