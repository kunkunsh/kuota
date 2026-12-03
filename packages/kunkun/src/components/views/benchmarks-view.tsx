import * as React from "react";
import {
  CAPABILITY_CATALOG,
  compareCapability,
  getProviderMeta,
  type AgentUsageSnapshotV1,
  type CapacityCheckpoint,
  type DurabilityReportWithInsights,
  type QuotaSnapshot,
} from "@kuota/core";
import { ShieldCheck, BarChart3, Cpu, Activity } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import { useI18n } from "../../lib/i18n.js";

export interface BenchmarksViewProps {
  snapshots?: readonly QuotaSnapshot[];
  agentUsage?: AgentUsageSnapshotV1 | null;
}

type DurabilityLoadState =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "ready"; report: DurabilityReportWithInsights };

const intFmt = new Intl.NumberFormat("en-US");

function formatTokens(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return intFmt.format(Math.round(value));
}

function tierBadgeVariant(tier: "S" | "A" | "B"): "success" | "default" | "outline" {
  if (tier === "S") return "success";
  if (tier === "A") return "default";
  return "outline";
}

export function BenchmarksView({ snapshots = [], agentUsage = null }: BenchmarksViewProps) {
  const { t } = useI18n();
  const [durabilityState, setDurabilityState] = React.useState<DurabilityLoadState>({
    status: "loading",
  });
  const [checkpoints, setCheckpoints] = React.useState<readonly CapacityCheckpoint[]>([]);
  const [checkpointsLoaded, setCheckpointsLoaded] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const controller = new AbortController();

    async function loadLocalBenchmarks() {
      try {
        const report = isTauri()
          ? await invokeTauri<DurabilityReportWithInsights>("get_durability", { days: "7" })
          : await fetch("/api/durability?days=7", { signal: controller.signal }).then(
              async (res) => {
                if (!res.ok) return null;
                return (await res.json()) as DurabilityReportWithInsights;
              },
            );
        if (!active) return;
        if (
          report &&
          report.schemaVersion === 2 &&
          Array.isArray(report.windows) &&
          (report.events > 0 || report.windows.length > 0)
        ) {
          setDurabilityState({ status: "ready", report });
        } else {
          setDurabilityState({ status: "empty" });
        }
      } catch {
        if (active) setDurabilityState({ status: "empty" });
      }

      try {
        const cpResult = isTauri()
          ? await invokeTauri<{ checkpoints?: CapacityCheckpoint[] }>("get_checkpoints", {
              since: "30d",
            })
          : await fetch("/api/checkpoints?since=30d", { signal: controller.signal }).then(
              async (res) => {
                if (!res.ok) return null;
                return (await res.json()) as { checkpoints?: CapacityCheckpoint[] };
              },
            );
        if (!active) return;
        setCheckpoints(Array.isArray(cpResult?.checkpoints) ? cpResult.checkpoints : []);
      } catch {
        if (active) setCheckpoints([]);
      } finally {
        if (active) setCheckpointsLoaded(true);
      }
    }

    void loadLocalBenchmarks();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const activeSnapshots = React.useMemo(
    () => snapshots.filter((s) => s.status === "ok" || s.status === "partial"),
    [snapshots],
  );

  const weekSummary = agentUsage?.periods.week ?? null;
  const weekTokensTotal = weekSummary
    ? weekSummary.totals.tokens.input +
      weekSummary.totals.tokens.cacheWrite +
      weekSummary.totals.tokens.cacheRead +
      weekSummary.totals.tokens.output
    : 0;

  const weekCapability = React.useMemo(() => {
    if (!weekSummary || weekSummary.models.length === 0) return null;
    return compareCapability(
      weekSummary.models.map((m) => ({ model: m.name, tokens: m.totals.tokens })),
    );
  }, [weekSummary]);

  const measurableDurabilityWindows = React.useMemo(() => {
    if (durabilityState.status !== "ready") return [];
    return durabilityState.report.windows.filter(
      (w) => w.projectedWeeklyTokens !== null || w.tokensPer1Pct !== null,
    );
  }, [durabilityState]);

  const estimatedCheckpoints = React.useMemo(
    () => checkpoints.filter((c) => c.estimatedWeekly100Pct !== null),
    [checkpoints],
  );

  const benchmarkScores = CAPABILITY_CATALOG.benchmarks.scores as Readonly<
    Record<string, { intelligence: number; coding?: number }>
  >;

  return (
    <div className="flex flex-col space-y-6">
      <div className="flex flex-col space-y-1">
        <div className="flex items-center space-x-2">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            {t("ui.local_benchmarks_capability_catalog", "Local Benchmarks & Capability Catalog")}
          </h2>
          <Badge
            variant="outline"
            className="flex items-center space-x-1 text-slate-700 dark:text-zinc-300 border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-800"
          >
            <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
            <span>{t("ui.k_50_anonymity", "k ≥ 50 Anonymity")}</span>
          </Badge>
        </div>
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          {t("ui.local_capability_normalization_measured_", "Local capability normalization, measured checkpoint throughput, and reference model weights from")} <code className="font-mono">@kuota/core</code>.
        </p>
      </div>

      <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900/30 p-4 space-y-2 text-xs text-slate-600 dark:text-zinc-400">
        <div className="font-semibold text-slate-900 dark:text-zinc-200">
          {t("ui.k_anonymity_suppression_policy", "K-Anonymity & Suppression Policy")}
        </div>
        <p>
          {t("ui.cohort_metrics_are_only_displayed_when_a", "Cohort metrics are only displayed when at least 50 independent subscribers have voluntarily contributed comparable workload data. No raw traces, device identifiers, or individual user points are published. Until community cohorts are active, all benchmarks below reflect your own local telemetry only.")}
        </p>
      </div>

      {/* Live Local Agent & Snapshot Telemetry Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center justify-between text-slate-900 dark:text-zinc-100">
              <span className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-emerald-500" />
                <span>{t("ui.local_7_day_agent_throughput", "Local 7-Day Agent Throughput")}</span>
              </span>
              <Badge variant={weekSummary && weekSummary.totals.recordCount > 0 ? "success" : "outline"}>
                {weekSummary && weekSummary.totals.recordCount > 0
                  ? `${intFmt.format(weekSummary.totals.recordCount)} ${weekSummary.totals.recordCount === 1 ? "turn" : "turns"}`
                  : "No data"}
              </Badge>
            </CardTitle>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.observed_from_local_agent_usage_logs", "Observed from local agent usage logs (")}{activeSnapshots.length} {t("ui.active_provider_snapshot", "active provider snapshot")}{activeSnapshots.length === 1 ? "" : "s"}).
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs space-y-3">
            {weekSummary && weekSummary.totals.recordCount > 0 ? (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-lg bg-slate-100 dark:bg-zinc-900/60 p-3 border border-slate-200 dark:border-zinc-800">
                    <div className="text-[10px] text-slate-500 dark:text-zinc-500 uppercase font-semibold">
                      {t("ui.raw_tokens_7d", "Raw Tokens (7d)")}
                    </div>
                    <div className="text-base font-bold text-slate-900 dark:text-zinc-100 mt-1 tabular-nums">
                      {formatTokens(weekTokensTotal)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-100 dark:bg-zinc-900/60 p-3 border border-slate-200 dark:border-zinc-800">
                    <div className="text-[10px] text-slate-500 dark:text-zinc-500 uppercase font-semibold">
                      {t("ui.sol_eq_output", "Sol-Eq Output")}
                    </div>
                    <div className="text-base font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
                      {formatTokens(weekCapability?.solEquivalent.output)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-100 dark:bg-zinc-900/60 p-3 border border-slate-200 dark:border-zinc-800">
                    <div className="text-[10px] text-slate-500 dark:text-zinc-500 uppercase font-semibold">
                      {t("ui.tier_s_a_output", "Tier S+A Output")}
                    </div>
                    <div className="text-base font-bold text-slate-900 dark:text-zinc-100 mt-1 tabular-nums">
                      {formatTokens(weekCapability?.tierSA.output)}
                    </div>
                  </div>
                </div>
                {weekSummary.models.length > 0 && (
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {t("ui.top_models", "Top models:")}{" "}
                    {weekSummary.models
                      .slice(0, 3)
                      .map((m) => `${m.name} (${m.sharePercent.toFixed(0)}%)`)
                      .join(" · ")}
                  </div>
                )}
              </>
            ) : (
              <p className="text-slate-500 dark:text-zinc-400">
                {t("ui.no_local_agent_usage_records_observed_ye", "No local agent usage records observed yet. Enable local agent tracking under Usage & Value to compute Sol-equivalent throughput.")}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Local Durability & Checkpoint Measurements */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center justify-between text-slate-900 dark:text-zinc-100">
              <span className="flex items-center space-x-2">
                <BarChart3 className="w-4 h-4 text-sky-500" />
                <span>{t("ui.measured_durability_checkpoints", "Measured Durability & Checkpoints")}</span>
              </span>
              <Badge
                variant={
                  measurableDurabilityWindows.length > 0 || estimatedCheckpoints.length > 0
                    ? "success"
                    : "outline"
                }
              >
                {durabilityState.status === "loading" && !checkpointsLoaded
                  ? "Loading"
                  : `${estimatedCheckpoints.length} checkpoints`}
              </Badge>
            </CardTitle>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.real_100_epoch_capacity_estimates_from_y", "Real 100%-epoch capacity estimates from your local durability report & checkpoint ledger.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs space-y-2.5">
            {durabilityState.status === "loading" && !checkpointsLoaded ? (
              <p className="text-slate-500 dark:text-zinc-400">
                {t("ui.loading_local_durability_checkpoint_meas", "Loading local durability & checkpoint measurements…")}
              </p>
            ) : estimatedCheckpoints.length > 0 ? (
              <div className="space-y-2">
                {estimatedCheckpoints.slice(-3).map((cp) => (
                  <div
                    key={cp.checkpointId}
                    className="flex items-center justify-between rounded-lg bg-slate-100 dark:bg-zinc-900/60 p-2.5 border border-slate-200 dark:border-zinc-800"
                  >
                    <div className="flex items-center space-x-2">
                      <ProviderIcon provider={cp.provider} size={15} />
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-zinc-200">
                          {getProviderMeta(cp.provider).shortName} ({cp.pool})
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                          {cp.checkpointAt.slice(0, 10)} · {cp.confidence.level} {t("ui.confidence_016568", "confidence")}
                        </div>
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="font-bold text-emerald-600 dark:text-emerald-400">
                        {formatTokens(cp.estimatedWeekly100Pct?.solEq.output)} {t("ui.sol_eq_out", "Sol-eq out")}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                        {formatTokens(cp.estimatedWeekly100Pct?.raw.output)} {t("ui.raw_out", "raw out")}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : measurableDurabilityWindows.length > 0 ? (
              <div className="space-y-2">
                {measurableDurabilityWindows.slice(0, 3).map((w) => (
                  <div
                    key={`${w.provider}-${w.windowId}-${w.epochId}`}
                    className="flex items-center justify-between rounded-lg bg-slate-100 dark:bg-zinc-900/60 p-2.5 border border-slate-200 dark:border-zinc-800"
                  >
                    <div className="flex items-center space-x-2">
                      <ProviderIcon provider={w.provider} size={15} />
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-zinc-200">
                          {getProviderMeta(w.provider).shortName} ({w.windowId})
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                          {w.confidence} {t("ui.confidence_cc8a33", "confidence ·")} {w.usedPercent.toFixed(0)}{t("ui.used", "% used")}
                        </div>
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="font-bold text-slate-900 dark:text-zinc-100">
                        {formatTokens(w.projectedWeeklyTokens?.output)} {t("ui.out_100", "out / 100%")}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                        {formatTokens(
                          w.observedInterval.weeklyCapacityCapability?.solEquivalent.output,
                        )}{" "}
                        {t("ui.sol_eq", "Sol-eq")}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-500 dark:text-zinc-400">
                {t("ui.no_local_durability_or_checkpoint_data_r", "No local durability or checkpoint data recorded yet. Collect quota history and session usage to benchmark your own 100% weekly capacity.")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Capability Catalog & Reference Benchmarks */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-semibold flex items-center space-x-2 text-slate-900 dark:text-zinc-100">
              <Cpu className="w-4 h-4 text-indigo-500" />
              <span>{t("ui.model_capability_catalog_v", "Model Capability Catalog (v")}{CAPABILITY_CATALOG.version})</span>
            </CardTitle>
            <div className="flex items-center gap-1.5 text-[10px]">
              {Object.entries(CAPABILITY_CATALOG.tierLabels).map(([tier, label]) => (
                <Badge key={tier} variant="outline" className="text-[10px]">
                  {tier}: {label}
                </Badge>
              ))}
            </div>
          </div>
          <CardDescription className="text-slate-500 dark:text-zinc-400">
            {CAPABILITY_CATALOG.basis} {CAPABILITY_CATALOG.benchmarks.label} {t("ui.intelligence_v", "(Intelligence v")}
            {CAPABILITY_CATALOG.benchmarks.intelligenceVersion}{t("ui.coding_v", ", Coding v")}
            {CAPABILITY_CATALOG.benchmarks.codingVersion}).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-slate-200 dark:border-zinc-800">
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.model", "Model")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.tier", "Tier")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                    {t("ui.sol_eq_weight", "Sol-Eq Weight")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                    {t("ui.aa_intelligence", "AA Intelligence")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                    {t("ui.aa_coding", "AA Coding")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-slate-200/60 dark:divide-zinc-800/60">
                {CAPABILITY_CATALOG.entries.map((entry) => {
                  const score = benchmarkScores[entry.model];
                  return (
                    <TableRow
                      key={entry.model}
                      className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/30"
                    >
                      <TableCell className="font-mono text-xs text-slate-900 dark:text-zinc-200">
                        {entry.model}
                      </TableCell>
                      <TableCell>
                        <Badge variant={tierBadgeVariant(entry.tier)}>
                          {entry.tier} · {CAPABILITY_CATALOG.tierLabels[entry.tier]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-slate-700 dark:text-zinc-300">
                        {entry.weight}x
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-slate-700 dark:text-zinc-300">
                        {score?.intelligence ?? "—"}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-slate-700 dark:text-zinc-300">
                        {score?.coding ?? "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
