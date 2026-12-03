import * as React from "react";
import { PacedProgress } from "../paced-progress.js";
import { AppleKey, AppleKeyCombo } from "../ui/apple-keyboard.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import {
  aggregateQuota,
  createDefaultPortfolio,
  formatCurrencyAmount,
  formatRemainingDuration,
  formatWindowLabel,
  getProviderMeta,
  resolveIdealPace,
  sortWindowsForDisplay,
  windowPace,
  type QuotaSnapshot,
} from "@kuota/core";
import { Search, RefreshCw, Bell, ExternalLink, Calendar } from "lucide-react";
import { useI18n, localizeWindowLabel } from "../../lib/i18n.js";

export interface IslandViewProps {
  snapshots: readonly QuotaSnapshot[];
  now?: Date;
  onOpenDashboard?: () => void;
  onRefresh?: () => void | Promise<void>;
  onNavigate?: (path: string) => void;
  mode?: "launcher" | "island";
}

function getBarColor(provider: string): string {
  if (provider === "claude") return "bg-[#da7756]";
  if (provider === "codex") return "bg-[#5c82ff]";
  return "bg-emerald-500";
}

export interface LauncherActionsProps {
  onOpenDashboard?: () => void;
  onRefresh?: () => void | Promise<void>;
  onNavigate?: (path: string) => void;
}

export function LauncherActions({
  onOpenDashboard,
  onRefresh,
  onNavigate,
}: LauncherActionsProps) {
  const { t } = useI18n();
  return (
    <div className="col-span-5 p-3 space-y-1.5 text-xs">
      <div className="flex items-center justify-between p-2 rounded-xl bg-emerald-950/40 border border-emerald-800/40 text-emerald-300">
        <div className="flex items-center space-x-2">
          <span className="font-semibold">Kuota</span>
        </div>
        <AppleKey size="sm">↵</AppleKey>
      </div>

      <button
        type="button"
        className="w-full flex items-center justify-between p-2 rounded-xl hover:bg-zinc-800/60 text-zinc-300 text-left transition-colors cursor-pointer"
        onClick={onOpenDashboard ?? (() => onNavigate?.("/overview"))}
      >
        <div className="flex items-center space-x-2">
          <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
          <span>{t("ui.open_full_dashboard", "Open full dashboard")}</span>
        </div>
        <AppleKeyCombo keys={["⌘", "↵"]} />
      </button>

      <button
        type="button"
        className="w-full flex items-center justify-between p-2 rounded-xl hover:bg-zinc-800/60 text-zinc-300 text-left transition-colors cursor-pointer"
        onClick={() => {
          void onRefresh?.();
        }}
      >
        <div className="flex items-center space-x-2">
          <RefreshCw className="w-3.5 h-3.5 text-zinc-400" />
          <span>{t("ui.refresh", "Refresh")}</span>
        </div>
        <AppleKeyCombo keys={["⌘", "R"]} />
      </button>

      <button
        type="button"
        className="w-full flex items-center justify-between p-2 rounded-xl hover:bg-zinc-800/60 text-zinc-300 text-left transition-colors cursor-pointer"
        onClick={() => onNavigate?.("/alerts")}
      >
        <div className="flex items-center space-x-2">
          <Bell className="w-3.5 h-3.5 text-zinc-400" />
          <span>{t("ui.set_alerts", "Set alerts")}</span>
        </div>
        <AppleKeyCombo keys={["⌘", "A"]} />
      </button>
    </div>
  );
}

export function IslandView({
  snapshots,
  now = new Date(),
  onOpenDashboard,
  onRefresh,
  onNavigate,
  mode = "launcher",
}: IslandViewProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = React.useState<"launcher" | "island">(mode);

  const liveSnapshots = snapshots.filter(
    (s) =>
      (s.status === "ok" || s.status === "partial") &&
      (s.windows.length > 0 || (s.balance?.balances?.length ?? 0) > 0),
  );
  const aggregate =
    liveSnapshots.length > 0
      ? aggregateQuota(liveSnapshots, createDefaultPortfolio(liveSnapshots), now)
      : null;

  return (
    <div className="flex flex-col space-y-4 max-w-[420px] mx-auto p-4 text-zinc-100">
      {/* Mode switcher */}
      <div className="flex items-center justify-between pb-2">
        <div className="flex items-center space-x-2">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-xs font-semibold tracking-tight text-zinc-200">
            {t("ui.kuota_compact_surfaces", "Kuota Compact Surfaces")}
          </span>
        </div>
        <div className="flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 text-[11px]">
          <button
            type="button"
            className={`px-2.5 py-1 rounded-md transition-colors ${
              activeTab === "launcher"
                ? "bg-zinc-800 text-zinc-100 font-medium"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            onClick={() => setActiveTab("launcher")}
          >
            {t("ui.a_kunkun_launcher", "(A) Kunkun Launcher")}
          </button>
          <button
            type="button"
            className={`px-2.5 py-1 rounded-md transition-colors ${
              activeTab === "island"
                ? "bg-zinc-800 text-zinc-100 font-medium"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            onClick={() => setActiveTab("island")}
          >
            {t("ui.b_menu_bar_island", "(B) Menu Bar / Island")}
          </button>
        </div>
      </div>

      {activeTab === "launcher" ? (
        /* (A) Kunkun Launcher Preview */
        <div className="bg-[#121214] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
          {/* Top Search bar */}
          <div className="flex items-center space-x-3 px-4 py-3.5 border-b border-zinc-800/80 bg-zinc-900/40">
            <Search className="w-4 h-4 text-zinc-400" />
            <input
              type="text"
              readOnly
              value="kuota"
              className="bg-transparent text-sm text-zinc-100 font-medium focus:outline-none w-full"
            />
          </div>

          <div className="grid grid-cols-12 divide-x divide-zinc-800/80">
            {/* Left Action Menu */}
            <LauncherActions
              onOpenDashboard={onOpenDashboard}
              onRefresh={onRefresh}
              onNavigate={onNavigate}
            />

            {/* Right Preview Panel */}
            <div className="col-span-7 p-3.5 space-y-3 bg-zinc-950/30">
              <div className="flex items-center space-x-2 pb-1 border-b border-zinc-800/60">
                <span className="text-xs font-semibold text-zinc-200">{t("ui.ai_quota_wallets", "AI Quota & Wallets")}</span>
                <span className="text-[10px] text-zinc-500">{t("ui.live_pacing_balances", "Live pacing & balances")}</span>
              </div>

              {/* Provider Preview Rows */}
              <div className="space-y-2.5">
                {liveSnapshots.length === 0 ? (
                  <div className="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 text-[11px] text-zinc-400">
                    {t("ui.no_live_provider_telemetry_available_yet", "No live provider telemetry available yet. Click Refresh to probe local sources.")}
                  </div>
                ) : (
                  liveSnapshots.map((s) => {
                    const meta = getProviderMeta(s.provider);
                    const sortedWindows = sortWindowsForDisplay(s.windows);
                    const main = sortedWindows[0];
                    const rowKey = `${s.provider}:${s.accountId ?? "default"}`;

                    // Balance-only row
                    if (!main && s.balance?.balances && s.balance.balances.length > 0) {
                      const b = s.balance.balances[0];
                      if (!b) return null;
                      return (
                        <div
                          key={rowKey}
                          className="p-2.5 rounded-xl bg-zinc-900/70 border border-zinc-800/80 space-y-1"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <div className="flex items-center space-x-1.5">
                              <ProviderIcon provider={s.provider} size={14} />
                              <span className="font-semibold text-zinc-200">{meta.shortName}</span>
                            </div>
                            <span className="font-bold text-zinc-100 font-mono">
                              {formatCurrencyAmount(b.totalBalance, b.currency)}
                            </span>
                          </div>
                          <div className="text-[10px] text-zinc-500 flex items-center justify-between">
                            <span>{t("ui.prepaid_wallet", "Prepaid Wallet")}</span>
                            <span>{b.currency} {t("ui.balance", "balance")}</span>
                          </div>
                        </div>
                      );
                    }

                    if (!main) return null;

                    const reset = main.resetAt ? new Date(main.resetAt) : null;
                    const wPace = windowPace(main, now, { fetchedAt: s.fetchedAt });
                    const pace =
                      wPace?.idealRemainingPercent != null
                        ? wPace
                        : resolveIdealPace(main, s.provider, now);

                    return (
                      <div
                        key={rowKey}
                        className="p-2.5 rounded-xl bg-zinc-900/70 border border-zinc-800/80 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex items-center space-x-1.5">
                            <ProviderIcon provider={s.provider} size={14} />
                            <span className="font-semibold text-zinc-200">{meta.shortName}</span>
                          </div>
                          <span className="font-bold text-zinc-100">
                            {main.remainingPercent !== null
                              ? `${main.remainingPercent.toFixed(0)}% left`
                              : "—"}
                          </span>
                        </div>
                        <div className="text-[10px] text-zinc-400">
                          {main.windowId} {t("ui.resets_in", "· Resets in")}{" "}
                          {reset ? formatRemainingDuration(reset.getTime() - now.getTime()) : "unknown"}
                        </div>
                        <PacedProgress
                          remainingPercent={main.remainingPercent}
                          idealRemainingPercent={pace ? pace.idealRemainingPercent : null}
                          quality={pace?.quality}
                          freshness={wPace?.freshness}
                          heightClass="h-1.5"
                          barColor={getBarColor(s.provider)}
                          showLegend={false}
                        />
                      </div>
                    );
                  })
                )}
              </div>

              {/* Forecast footer badge */}
              <div className="flex items-center space-x-2 p-2 rounded-lg bg-zinc-900/80 border border-zinc-800 text-[10px] text-zinc-300">
                <Calendar className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>
                  {t("ui.telemetry_active", "Telemetry active ·")}{" "}
                  <strong className="text-emerald-400">{t("ui.verified_local_api_probes", "Verified local & API probes")}</strong>
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* (B) Dynamic Island HUD Glance */
        <div className="bg-[#0c0c0e] border border-zinc-800 rounded-3xl p-4 shadow-2xl space-y-3.5">
          <div className="flex items-center justify-between text-xs pb-1 border-b border-zinc-800/60">
            <div className="flex items-center space-x-2">
              <span className="font-semibold text-zinc-200">{t("ui.today", "Today ▾")}</span>
              {aggregate && aggregate.status !== "insufficient" && aggregate.members.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-800/40 font-mono">
                  {aggregate.approximate ? "≈" : ""}
                  {Math.round(aggregate.remaining * 100)}{t("ui.agg", "% agg")}
                </span>
              )}
            </div>
            <span className="text-[10px] text-zinc-400">{t("ui.hud_glance", "HUD Glance")}</span>
          </div>

          {liveSnapshots.length === 0 ? (
            <div className="p-4 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center space-y-1.5">
              <div className="text-xs font-medium text-zinc-300">{t("ui.no_live_snapshots_available", "No live snapshots available")}</div>
              <div className="text-[11px] text-zinc-500">
                {t("ui.connect_a_provider_or_trigger_a_refresh_", "Connect a provider or trigger a refresh to view live HUD telemetry.")}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {liveSnapshots.map((s) => {
                const meta = getProviderMeta(s.provider);
                const sortedWindows = sortWindowsForDisplay(s.windows);
                const main = sortedWindows[0];
                const cardKey = `${s.provider}:${s.accountId ?? "default"}`;

                if (!main && s.balance?.balances && s.balance.balances.length > 0) {
                  const b = s.balance.balances[0];
                  if (!b) return null;
                  const total = b.totalBalance ?? 0;
                  const toppedUpPct =
                    total > 0 && typeof b.toppedUpBalance === "number"
                      ? Math.min(100, Math.max(0, (b.toppedUpBalance / total) * 100))
                      : total > 0 && typeof b.grantedBalance === "number"
                        ? Math.max(0, 100 - Math.min(100, (b.grantedBalance / total) * 100))
                        : total > 0
                          ? 100
                          : 0;
                  const grantedPct = Math.max(0, 100 - toppedUpPct);

                  return (
                    <div
                      key={cardKey}
                      className="p-3 rounded-2xl bg-zinc-900/80 border border-zinc-800 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center space-x-1.5 min-w-0">
                          <ProviderIcon provider={s.provider} size={14} />
                          <span className="text-xs font-semibold text-zinc-200 truncate">
                            {meta.shortName}
                          </span>
                        </div>
                        <span className="text-[10px] text-zinc-500 shrink-0">{t("ui.wallet", "Wallet")}</span>
                      </div>
                      <div className="flex items-baseline space-x-1.5 pt-0.5">
                        <span className="text-base font-extrabold text-zinc-100 font-mono">
                          {formatCurrencyAmount(b.totalBalance, b.currency)}
                        </span>
                        <span className="text-[10px] text-zinc-500">{b.currency} {t("ui.available", "available")}</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-zinc-800/80 overflow-hidden flex space-x-0.5">
                        <div
                          className="h-full bg-blue-500"
                          style={{ width: `${toppedUpPct}%` }}
                          title={
                            b.toppedUpBalance != null
                              ? `Topped-up balance: ${formatCurrencyAmount(b.toppedUpBalance, b.currency)}`
                              : undefined
                          }
                        />
                        {grantedPct > 0 && (
                          <div
                            className="h-full bg-emerald-400"
                            style={{ width: `${grantedPct}%` }}
                            title={
                              b.grantedBalance != null
                                ? `Granted balance: ${formatCurrencyAmount(b.grantedBalance, b.currency)}`
                                : undefined
                            }
                          />
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-400 truncate">
                        {s.planType || meta.defaultPlan}
                      </div>
                    </div>
                  );
                }

                if (!main) return null;

                const reset = main.resetAt ? new Date(main.resetAt) : null;
                const wPace = windowPace(main, now, { fetchedAt: s.fetchedAt });
                const pace =
                  wPace?.idealRemainingPercent != null
                    ? wPace
                    : resolveIdealPace(main, s.provider, now);
                const resetLabel = reset
                  ? formatRemainingDuration(reset.getTime() - now.getTime())
                  : "—";
                const windowLabel = localizeWindowLabel(formatWindowLabel(main.windowId, main.scopeLabel), t);
                const planBadge = s.planType || s.accountLabel;

                return (
                  <div
                    key={cardKey}
                    className="p-3 rounded-2xl bg-zinc-900/80 border border-zinc-800 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center space-x-1.5 min-w-0">
                        <ProviderIcon provider={s.provider} size={14} />
                        <span className="text-xs font-semibold text-zinc-200 truncate">
                          {meta.shortName}
                        </span>
                      </div>
                      {planBadge && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono shrink-0 truncate max-w-[76px]">
                          {planBadge}
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline justify-between gap-1">
                      <span className="text-[11px] text-zinc-400 truncate">
                        {windowLabel} ↻ {resetLabel}
                      </span>
                      <span className="text-sm font-bold text-zinc-100 shrink-0">
                        {main.remainingPercent !== null
                          ? `${main.remainingPercent.toFixed(0)}% left`
                          : "—"}
                      </span>
                    </div>
                    <PacedProgress
                      remainingPercent={main.remainingPercent}
                      idealRemainingPercent={pace ? pace.idealRemainingPercent : null}
                      quality={pace?.quality}
                      freshness={wPace?.freshness}
                      heightClass="h-2"
                      barColor={getBarColor(s.provider)}
                      showLegend={false}
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div className="text-center pt-1">
            <button
              type="button"
              className="text-xs text-indigo-400 hover:text-indigo-300 font-medium inline-flex items-center space-x-1.5 cursor-pointer"
              onClick={onOpenDashboard ?? (() => onNavigate?.("/overview"))}
            >
              <span>{t("ui.open_kuota_dashboard", "Open Kuota Dashboard")}</span>
              <AppleKeyCombo keys={["⌘", "K"]} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
