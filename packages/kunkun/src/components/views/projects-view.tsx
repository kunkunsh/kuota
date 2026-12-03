/**
 * Shows project-level local agent usage and activity from the shared snapshot.
 * Only sanitized basenames are rendered; no path or conversation data is exposed.
 */
import * as React from "react";
import { RefreshCw } from "lucide-react";
import { ActivityTerrain } from "../charts/activity-terrain.js";
import { buildAgentActivityTerrain } from "../../lib/usage-metrics.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { FolderGit2 } from "lucide-react";
import type { AgentUsageShare, AgentUsageSnapshotV1 } from "@kuota/core";
import { useI18n, type I18nContextValue } from "../../lib/i18n.js";

const PROVIDER_LABELS = {
  codex: "Codex",
  claude: "Claude Code",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
} as const;

export interface ProjectsViewProps {
  readonly agentUsage?: AgentUsageSnapshotV1 | null;
  readonly agentUsageEnabled?: boolean;
  readonly agentUsageError?: string | null;
  readonly onAgentUsageRefresh?: () => void | Promise<void>;
  readonly onAgentUsageEnable?: () => void | Promise<void>;
  readonly onAgentUsageClear?: () => void | Promise<void>;
}

function tokenTotal(share: AgentUsageShare): number {
  return share.totals.tokens.input +
    share.totals.tokens.cacheRead +
    share.totals.tokens.cacheWrite +
    share.totals.tokens.output;
}

function projectCostLabel(share: AgentUsageShare): string {
  const labels = [
    share.totals.estimatedUsd === null ? null : `API estimate $${share.totals.estimatedUsd.toFixed(2)}`,
    share.totals.reportedUsd === null ? null : `Provider reported $${share.totals.reportedUsd.toFixed(2)}`,
  ].filter((label): label is string => label !== null);
  if (share.totals.unpricedRecords > 0) labels.push(`Cost unavailable: ${share.totals.unpricedRecords} unpriced`);
  return labels.length > 0 ? labels.join(" · ") : "No cost data";
}

export { buildAgentActivityTerrain };

function disabledContent(t: I18nContextValue["t"], onEnable: ProjectsViewProps["onAgentUsageEnable"]) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.local_project_usage_is_off", "Local project usage is off")}</CardTitle>
        <CardDescription>{t("ui.opt_in_to_see_usage_grouped_by_sanitized", "Opt in to see usage grouped by sanitized project name.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          {t("ui.kuota_keeps_token_counts_and_project_bas", "Kuota keeps token counts and project basenames locally. Absolute paths and prompt or tool content are not stored.")}
        </p>
        <button
          type="button"
          aria-label={t("ui.enable_local_agent_tracking", "Enable local agent tracking")}
          onClick={() => void onEnable?.()}
          className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 motion-reduce:transition-none"
        >
          {t("ui.enable_local_agent_tracking", "Enable local agent tracking")}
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

export function ProjectsView({
  agentUsage = null,
  agentUsageEnabled = false,
  agentUsageError = null,
  onAgentUsageRefresh,
  onAgentUsageEnable,
  onAgentUsageClear,
}: ProjectsViewProps) {
  const { t } = useI18n();
  React.useEffect(() => {
    if (agentUsageEnabled) void onAgentUsageRefresh?.();
  }, [agentUsageEnabled, onAgentUsageRefresh]);

  if (!agentUsageEnabled) {
    return <div className="flex flex-col gap-3">{errorNotice(agentUsageError)}{disabledContent(t, onAgentUsageEnable)}</div>;
  }
  if (agentUsage === null) {
    return (
      <div className="flex flex-col gap-3">
        {errorNotice(agentUsageError)}
        <Card>
          <CardHeader>
            <CardTitle>{t("ui.project_snapshot_unavailable", "Project snapshot unavailable")}</CardTitle>
            <CardDescription>{t("ui.refresh_the_local_agent_usage_snapshot_t", "Refresh the local agent usage snapshot to load project shares.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <button
              type="button"
              aria-label={t("ui.refresh_project_usage", "Refresh project usage")}
              onClick={() => void onAgentUsageRefresh?.()}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-zinc-700"
            >
              {t("ui.refresh", "Refresh")}
            </button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const projects = [...agentUsage.periods.month.projects].sort((left, right) => tokenTotal(right) - tokenTotal(left));
  const activity = buildAgentActivityTerrain(agentUsage);
  const sourceIssues = agentUsage.sources.filter((source) =>
    source.state === "partial" || source.state === "error" || source.state === "unavailable",
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            {t("ui.projects_activity", "Projects & Activity")}
          </h2>
          <Badge variant="outline">{t("ui.local_usage", "Local usage")}</Badge>
        </div>
        <div className="flex items-center gap-2">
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
      </div>

      {errorNotice(agentUsageError)}

      {sourceIssues.length > 0 && (
        <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <p className="font-medium">{t("ui.some_local_source_data_is_incomplete", "Some local source data is incomplete")}</p>
          <ul className="mt-1 list-inside list-disc">
            {sourceIssues.map((source) => (
              <li key={source.provider}>
                {PROVIDER_LABELS[source.provider]} · {source.state}
                {source.errorCode === null ? "" : ` · ${source.errorCode}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-lg border border-slate-200 bg-slate-100 p-4 text-xs text-slate-700 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-300">
        <div className="font-semibold text-slate-900 dark:text-zinc-100">{t("ui.privacy", "Privacy")}</div>
        <p className="mt-1 text-slate-500 dark:text-zinc-400">
          {t("ui.only_sanitized_project_basenames_and_has", "Only sanitized project basenames and hashed session IDs are stored locally for 91 days. Absolute paths, prompts, replies, and tool content are not stored or uploaded.")}
        </p>
        <p className="mt-1 text-slate-500 dark:text-zinc-400">
          {t("ui.api_equivalent_estimates_use_public_api_", "API-equivalent estimates use public API rates and do not represent subscription bills. Provider-reported costs are separate.")}
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            {t("ui.project_usage_last_30_days_91_day_local_", "Project usage · last 30 days · 91-day local history")}
          </CardTitle>
          <CardDescription className="text-slate-500 dark:text-zinc-400">
            {t("ui.ranked_by_locally_observed_token_volume", "Ranked by locally observed token volume")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {projects.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.no_project_usage_recorded_for_this_perio", "No project usage recorded for this period")}
            </p>
          ) : (
            projects.map((project) => (
              <div
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 py-3 last:border-0 dark:border-zinc-800"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FolderGit2 className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" aria-hidden="true" />
                  <span className="truncate font-mono text-xs text-slate-900 dark:text-zinc-200">{project.name || "Unknown project"}</span>
                </div>
                <div className="text-right text-xs text-slate-500 dark:text-zinc-400">
                  <div>{tokenTotal(project).toLocaleString()} {t("ui.tokens_453977", "tokens ·")} {project.sharePercent.toFixed(1)}%</div>
                  <div className="text-[11px]">{projectCostLabel(project)}</div>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <ActivityTerrain
        title={t("ui.agent_activity_13_weeks", "Agent activity · 13 weeks")}
        subtitle="Local token activity by week and weekday"
        data={activity}
        cols={13}
        rows={7}
      />
    </div>
  );
}
