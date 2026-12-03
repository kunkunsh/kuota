import * as React from "react";
import {
  PROVIDER_CATALOG,
  detectQuotaAlertEvents,
  getProviderMeta,
  windowPace,
  type QuotaAlertEvent,
  type QuotaSnapshot,
} from "@kuota/core";
import { Bell, AlertTriangle, Plus, Trash2, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import { useI18n } from "../../lib/i18n.js";

export const ALERT_RULE_METRICS = ["remaining_below", "pace_above", "rate_limit"] as const;
export type AlertRuleMetric = (typeof ALERT_RULE_METRICS)[number];

export interface AlertRuleConfig {
  id: string;
  providerId: string;
  windowId?: string;
  metric: AlertRuleMetric;
  threshold: number;
  enabled: boolean;
}

export type AlertRuleStatus = "Triggered" | "OK" | "No data" | "Paused";

export interface AlertRuleEvaluation {
  status: AlertRuleStatus;
  detail: string;
}

export interface AlertsViewProps {
  snapshots?: readonly QuotaSnapshot[];
  previousSnapshots?: readonly QuotaSnapshot[];
  initialRules?: readonly AlertRuleConfig[];
  now?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAlertRulesFromConfig(raw: unknown): AlertRuleConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: AlertRuleConfig[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== "string" || typeof item.providerId !== "string") continue;
    const id = item.id.trim();
    const providerId = item.providerId.trim();
    if (!id || !providerId) continue;
    if (
      typeof item.metric !== "string" ||
      !(ALERT_RULE_METRICS as readonly string[]).includes(item.metric)
    ) {
      continue;
    }
    const metric = item.metric as AlertRuleMetric;
    if (typeof item.threshold !== "number" || !Number.isFinite(item.threshold) || item.threshold < 0) {
      continue;
    }
    if (metric === "remaining_below" && item.threshold > 100) continue;
    if (typeof item.enabled !== "boolean") continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const windowId =
      typeof item.windowId === "string" && item.windowId.trim() ? item.windowId.trim() : undefined;
    out.push({
      id,
      providerId,
      ...(windowId !== undefined ? { windowId } : {}),
      metric,
      threshold: item.threshold,
      enabled: item.enabled,
    });
  }
  return out;
}

export function evaluateAlertRule(
  rule: AlertRuleConfig,
  snapshots: readonly QuotaSnapshot[],
  now: Date = new Date(),
): AlertRuleEvaluation {
  if (!rule.enabled) {
    return { status: "Paused", detail: "Rule disabled" };
  }

  const isAny = rule.providerId === "*" || rule.providerId === "any";
  const matching = isAny
    ? snapshots
    : snapshots.filter((s) => s.provider === rule.providerId);

  if (matching.length === 0) {
    return { status: "No data", detail: "No matching provider snapshot" };
  }

  if (rule.metric === "rate_limit") {
    const limited = matching.filter(
      (s) =>
        s.errorCode === "RATE_LIMITED" ||
        (typeof s.errorCode === "string" &&
          (s.errorCode.includes("429") || s.errorCode.toUpperCase().includes("RATE_LIMIT"))),
    );
    if (limited.length > 0) {
      const names = limited.map((s) => getProviderMeta(s.provider).shortName).join(", ");
      return { status: "Triggered", detail: `Rate limit active (${names})` };
    }
    return { status: "OK", detail: `No 429 across ${matching.length} snapshot(s)` };
  }

  const measurableWindows = matching.flatMap((snap) => {
    if (snap.status !== "ok" && snap.status !== "partial") return [];
    return snap.windows
      .filter((w) => !rule.windowId || w.windowId === rule.windowId)
      .map((win) => ({ snap, win }));
  });

  if (measurableWindows.length === 0) {
    return { status: "No data", detail: "No matching quota window" };
  }

  if (rule.metric === "remaining_below") {
    const values = measurableWindows
      .map(({ win }) => win.remainingPercent)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (values.length === 0) {
      return { status: "No data", detail: "Remaining percent unavailable" };
    }
    const minRemaining = Math.min(...values);
    if (minRemaining < rule.threshold) {
      return {
        status: "Triggered",
        detail: `${minRemaining.toFixed(0)}% left (< ${rule.threshold}%)`,
      };
    }
    return { status: "OK", detail: `Lowest ${minRemaining.toFixed(0)}% left` };
  }

  // pace_above
  const ratios: number[] = [];
  for (const { snap, win } of measurableWindows) {
    const pace = windowPace(win, now, { fetchedAt: snap.fetchedAt });
    if (pace && pace.elapsedFraction !== null && pace.elapsedFraction > 0) {
      ratios.push(pace.used / pace.elapsedFraction);
    }
  }
  if (ratios.length === 0) {
    return { status: "No data", detail: "Window timing unavailable for pace" };
  }
  const maxRatio = Math.max(...ratios);
  if (maxRatio > rule.threshold) {
    return {
      status: "Triggered",
      detail: `${maxRatio.toFixed(2)}x ideal pace (> ${rule.threshold}x)`,
    };
  }
  return { status: "OK", detail: `Max ${maxRatio.toFixed(2)}x ideal pace` };
}

function formatRuleCondition(rule: AlertRuleConfig): string {
  switch (rule.metric) {
    case "remaining_below":
      return `Remaining quota < ${rule.threshold}%`;
    case "pace_above":
      return `Usage pace > ${rule.threshold}x ideal time budget`;
    case "rate_limit":
      return "Provider 429 rate limit triggered";
  }
}

function formatRuleTarget(rule: AlertRuleConfig): string {
  const label =
    rule.providerId === "*" || rule.providerId === "any"
      ? "Any Provider"
      : getProviderMeta(rule.providerId).name;
  return rule.windowId ? `${label} (${rule.windowId})` : label;
}

function statusBadgeVariant(
  status: AlertRuleStatus,
): "destructive" | "success" | "outline" | "secondary" {
  switch (status) {
    case "Triggered":
      return "destructive";
    case "OK":
      return "success";
    case "No data":
      return "outline";
    case "Paused":
      return "secondary";
  }
}

async function persistAlertConfigPatch(patch: Record<string, unknown>): Promise<boolean> {
  if (isTauri()) {
    const existing = (await invokeTauri<Record<string, unknown>>("get_user_config")) || {};
    await invokeTauri("save_user_config", { config: { ...existing, ...patch } });
    return true;
  }
  const res = await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return res.ok;
}

export function AlertsView({
  snapshots = [],
  previousSnapshots,
  initialRules = [],
  now = new Date(),
}: AlertsViewProps) {
  const { t } = useI18n();
  const [rules, setRules] = React.useState<AlertRuleConfig[]>(() => [...initialRules]);
  const [enableNotifications, setEnableNotifications] = React.useState(true);
  const [notificationThreshold, setNotificationThreshold] = React.useState(15);
  const [formOpen, setFormOpen] = React.useState(false);
  const [providerId, setProviderId] = React.useState<string>("claude");
  const [windowId, setWindowId] = React.useState<string>("");
  const [metric, setMetric] = React.useState<AlertRuleMetric>("remaining_below");
  const [thresholdInput, setThresholdInput] = React.useState<string>("20");
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);

  const prevSnapshotsRef = React.useRef<readonly QuotaSnapshot[]>(previousSnapshots ?? []);

  React.useEffect(() => {
    let active = true;
    const controller = new AbortController();

    async function loadConfig() {
      try {
        const cfg = isTauri()
          ? await invokeTauri<Record<string, unknown>>("get_user_config")
          : await fetch("/api/config", { signal: controller.signal }).then((res) =>
              res.ok ? (res.json() as Promise<Record<string, unknown>>) : null,
            );
        if (!active || !cfg) return;
        if (Array.isArray(cfg.alertRules)) {
          setRules(parseAlertRulesFromConfig(cfg.alertRules));
        }
        if (typeof cfg.enableNotifications === "boolean") {
          setEnableNotifications(cfg.enableNotifications);
        }
        if (
          typeof cfg.notificationThreshold === "number" &&
          Number.isFinite(cfg.notificationThreshold)
        ) {
          setNotificationThreshold(cfg.notificationThreshold);
        }
      } catch {
        // offline or non-blocking
      }
    }

    void loadConfig();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const transitionEvents: readonly QuotaAlertEvent[] = React.useMemo(() => {
    const baseline = previousSnapshots ?? prevSnapshotsRef.current;
    if (baseline.length === 0 || snapshots.length === 0) return [];
    return detectQuotaAlertEvents(snapshots, baseline, notificationThreshold);
  }, [snapshots, previousSnapshots, notificationThreshold]);

  React.useEffect(() => {
    if (snapshots.length > 0 && previousSnapshots === undefined) {
      prevSnapshotsRef.current = snapshots;
    }
  }, [snapshots, previousSnapshots]);

  const evaluatedRules = React.useMemo(
    () =>
      rules.map((rule) => ({
        rule,
        evaluation: evaluateAlertRule(rule, snapshots, now),
      })),
    [rules, snapshots, now],
  );

  const triggeredCount = evaluatedRules.filter(
    ({ evaluation }) => evaluation.status === "Triggered",
  ).length;

  const handleSaveRules = async (nextRules: AlertRuleConfig[], feedback: string) => {
    setSaving(true);
    try {
      const ok = await persistAlertConfigPatch({ alertRules: nextRules });
      if (ok) {
        setRules(nextRules);
        setNotice(feedback);
      } else {
        setNotice("Failed to save alert rules.");
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to save alert rules.");
    } finally {
      setSaving(false);
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericThreshold = metric === "rate_limit" ? 429 : Number(thresholdInput);
    if (!Number.isFinite(numericThreshold) || numericThreshold < 0) return;
    if (metric === "remaining_below" && numericThreshold > 100) return;

    const id = `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const trimmedWindow = windowId.trim();
    const newRule: AlertRuleConfig = {
      id,
      providerId,
      ...(trimmedWindow ? { windowId: trimmedWindow } : {}),
      metric,
      threshold: numericThreshold,
      enabled: true,
    };

    await handleSaveRules([...rules, newRule], "Alert rule saved.");
    setWindowId("");
    setFormOpen(false);
  };

  const handleToggleRule = async (id: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
    await handleSaveRules(next, "Rule state updated.");
  };

  const handleDeleteRule = async (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    await handleSaveRules(next, "Alert rule deleted.");
  };

  const handleToggleNotifications = async (enabled: boolean) => {
    setEnableNotifications(enabled);
    try {
      await persistAlertConfigPatch({ enableNotifications: enabled });
      setNotice(enabled ? "Notifications enabled." : "Notifications paused.");
    } catch {
      setNotice("Failed to update notification preference.");
    }
  };

  const handleThresholdChange = async (value: number) => {
    setNotificationThreshold(value);
    try {
      await persistAlertConfigPatch({ notificationThreshold: value });
      setNotice(`Warning threshold set to ${value}%.`);
    } catch {
      setNotice("Failed to update warning threshold.");
    }
  };

  return (
    <div className="flex flex-col space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            {t("ui.alerts_quota_automation", "Alerts & Quota Automation")}
          </h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {t("ui.live_local_rule_evaluation_against_colle", "Live local rule evaluation against collected provider snapshots and transition events.")}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {notice && (
            <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              {notice}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs cursor-pointer"
            onClick={() => setFormOpen((prev) => !prev)}
          >
            <Plus className="w-3.5 h-3.5 mr-1" />
            {t("ui.add_rule", "Add Rule")}
          </Button>
        </div>
      </div>

      {/* Notification Preferences & Live Transition Events */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center justify-between">
              <span className="flex items-center space-x-2">
                <Bell className="w-4 h-4 text-amber-500 dark:text-amber-400" />
                <span>{t("ui.notification_delivery", "Notification Delivery")}</span>
              </span>
              <Badge variant={enableNotifications ? "success" : "secondary"}>
                {enableNotifications ? t("ui.enabled_df174a", "Enabled") : t("ui.paused_c7dfb6", "Paused")}
              </Badge>
            </CardTitle>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.global_threshold_for_low_quota_reset_tra", "Global threshold for low-quota & reset transitions (`detectQuotaAlertEvents`).")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 dark:text-zinc-400">
                {t("ui.alert_notifications_on_low_quota_or_rese", "Alert notifications on low quota or reset")}
              </span>
              <button
                type="button"
                aria-label={t("ui.toggle_quota_notifications", "Toggle quota notifications")}
                onClick={() => void handleToggleNotifications(!enableNotifications)}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                  enableNotifications
                    ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400"
                }`}
              >
                {enableNotifications ? t("ui.disable_9a7d4e", "Disable") : t("ui.enable_20063a", "Enable")}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                {t("ui.low_quota_threshold", "Low quota threshold:")}
              </span>
              {[10, 15, 20, 25].map((thresh) => (
                <button
                  key={thresh}
                  type="button"
                  onClick={() => void handleThresholdChange(thresh)}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer border ${
                    notificationThreshold === thresh
                      ? "bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40"
                      : "bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400"
                  }`}
                >
                  &le; {thresh}%
                </button>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center justify-between">
              <span className="flex items-center space-x-2">
                {triggeredCount > 0 || transitionEvents.length > 0 ? (
                  <AlertTriangle className="w-4 h-4 text-rose-500 dark:text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />
                )}
                <span>{t("ui.live_evaluation_summary", "Live Evaluation Summary")}</span>
              </span>
              <Badge variant={triggeredCount > 0 ? "destructive" : "outline"}>
                {triggeredCount} {t("ui.triggered", "Triggered")}
              </Badge>
            </CardTitle>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.evaluated_across", "Evaluated across")} {snapshots.length} {t("ui.live_snapshot_s", "live snapshot(s).")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {transitionEvents.length === 0 && triggeredCount === 0 ? (
              <p className="text-slate-500 dark:text-zinc-400">
                {t("ui.no_active_rule_triggers_or_quota_transit", "No active rule triggers or quota transitions detected in the current sample.")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {transitionEvents.map((ev, idx) => (
                  <li
                    key={`${ev.provider}-${ev.windowId}-${idx}`}
                    className="flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5"
                  >
                    <span className="font-medium text-slate-900 dark:text-zinc-100">
                      {getProviderMeta(ev.provider).shortName} ({ev.windowId}):{" "}
                      {ev.type === "low_quota" ? t("ui.low_quota_transition_90c44f", "Low quota transition") : t("ui.quota_reset_9bf2d3", "Quota reset")}
                    </span>
                    <span className="font-mono text-[11px]">
                      {ev.remainingPercent.toFixed(0)}{t("ui.left", "% left")}
                    </span>
                  </li>
                ))}
                {evaluatedRules
                  .filter(({ evaluation }) => evaluation.status === "Triggered")
                  .map(({ rule, evaluation }) => (
                    <li
                      key={`summary-${rule.id}`}
                      className="flex items-center justify-between rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5"
                    >
                      <span className="font-medium text-slate-900 dark:text-zinc-100">
                        {formatRuleTarget(rule)}
                      </span>
                      <span className="font-mono text-[11px] text-rose-700 dark:text-rose-300">
                        {evaluation.detail}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Add Rule Form */}
      {formOpen && (
        <Card className="border-emerald-500/40">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">{t("ui.create_alert_rule", "Create Alert Rule")}</CardTitle>
            <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.rules_are_persisted_to_your_local_kuota_", "Rules are persisted to your local Kuota config and evaluated against live snapshots.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAddRule} className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                  {t("ui.provider", "Provider")}
                </label>
                <select
                  aria-label={t("ui.alert_provider", "Alert provider")}
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100"
                >
                  <option value="*">{t("ui.any_provider", "Any Provider")}</option>
                  {PROVIDER_CATALOG.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                  {t("ui.window_id_optional", "Window ID (optional)")}
                </label>
                <input
                  type="text"
                  placeholder={t("ui.e_g_weekly_all_primary", "e.g. weekly.all, primary")}
                  value={windowId}
                  onChange={(e) => setWindowId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                  {t("ui.condition_metric", "Condition Metric")}
                </label>
                <select
                  aria-label={t("ui.alert_condition_metric", "Alert condition metric")}
                  value={metric}
                  onChange={(e) => {
                    const nextMetric = e.target.value as AlertRuleMetric;
                    setMetric(nextMetric);
                    if (nextMetric === "remaining_below") setThresholdInput("20");
                    else if (nextMetric === "pace_above") setThresholdInput("1.4");
                    else setThresholdInput("429");
                  }}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100"
                >
                  <option value="remaining_below">{t("ui.remaining_quota", "Remaining quota < %")}</option>
                  <option value="pace_above">{t("ui.usage_pace_nx_ideal", "Usage pace > Nx ideal")}</option>
                  <option value="rate_limit">{t("ui.429_rate_limit", "429 rate limit")}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                  {metric === "remaining_below"
                    ? "Threshold (%)"
                    : metric === "pace_above"
                      ? "Pace Multiple (x)"
                      : "HTTP Code"}
                </label>
                <input
                  type="number"
                  step={metric === "pace_above" ? "0.1" : "1"}
                  min="0"
                  max={metric === "remaining_below" ? "100" : undefined}
                  disabled={metric === "rate_limit"}
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 font-mono disabled:opacity-60"
                />
              </div>

              <div className="flex items-end gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={saving}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  {t("ui.save_rule", "Save Rule")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setFormOpen(false)}
                >
                  {t("ui.cancel", "Cancel")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Configured Alert Rules Table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            {t("ui.configured_alert_rules", "Configured Alert Rules (")}{rules.length})
          </CardTitle>
          <CardDescription className="text-slate-500 dark:text-zinc-400">
            {t("ui.evaluated_locally_against_live_provider_", "Evaluated locally against live provider snapshots.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {evaluatedRules.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 dark:border-zinc-800 p-6 text-center text-xs text-slate-500 dark:text-zinc-400 space-y-2">
              <p>{t("ui.no_alert_rules_configured_yet", "No alert rules configured yet.")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs cursor-pointer"
                onClick={() => setFormOpen(true)}
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                {t("ui.add_your_first_rule", "Add your first rule")}
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="border-slate-200 dark:border-zinc-800">
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.target_window", "Target Window")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.trigger_condition", "Trigger Condition")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.live_status", "Live Status")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                    {t("ui.actions", "Actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-slate-200/60 dark:divide-zinc-800/60">
                {evaluatedRules.map(({ rule, evaluation }) => (
                  <TableRow
                    key={rule.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/30"
                  >
                    <TableCell className="font-semibold text-slate-900 dark:text-zinc-200">
                      <div className="flex items-center space-x-2">
                        <ProviderIcon
                          provider={rule.providerId === "*" ? "any" : rule.providerId}
                          size={15}
                        />
                        <span>{formatRuleTarget(rule)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-slate-700 dark:text-zinc-300">
                      {formatRuleCondition(rule)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={statusBadgeVariant(evaluation.status)}>
                          {evaluation.status}
                        </Badge>
                        <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono">
                          {evaluation.detail}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleRule(rule.id)}
                          className="px-2 py-1 rounded text-[11px] border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-900 text-slate-700 dark:text-zinc-300 cursor-pointer"
                        >
                          {rule.enabled ? t("ui.pause_781961", "Pause") : t("ui.enable_20063a", "Enable")}
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete rule ${formatRuleTarget(rule)}`}
                          onClick={() => void handleDeleteRule(rule.id)}
                          className="p-1.5 rounded text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
