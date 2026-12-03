import * as React from "react";
import {
  aggregateQuota,
  computeTrayTitle,
  createDefaultPortfolio,
  formatCurrencyAmount,
  formatFractionPercent,
  formatPaceDeltaLabel,
  formatPaceStatusLabel,
  formatRemainingDuration,
  formatResetDate,
  formatWindowLabel,
  getProviderBrandColor,
  getProviderMeta,
  isBalanceFirst,
  resolveIdealPace,
  sortWindowsForDisplay,
  windowPace,
  type MenuBarDisplayMode,
  type QuotaForecastV1,
  type QuotaHistoryEventV1,
  type QuotaHorizon,
  type QuotaSnapshot,
  type WeightMode,
} from "@kuota/core";
import { ProviderIcon } from "../ui/provider-icon.js";
import { KuotaLogo } from "../ui/kuota-logo.js";
import { AggregateBar } from "../aggregate-bar.js";
import { PacedProgress } from "../paced-progress.js";
import { ThemeToggleButton, useTheme } from "../../lib/theme.js";
import { useI18n, LanguageToggleButton, localizeWindowLabel } from "../../lib/i18n.js";
import { consumeCodexResetCredit, formatCodexResetOutcome } from "../../lib/codex-reset.js";
import {
  checkForUpdates,
  installUpdate,
  CURRENT_APP_VERSION,
  type UpdateResult,
} from "../../lib/updater.js";
import { cn } from "../../lib/utils.js";
import {
  Settings,
  RefreshCw,
  Clock,
  Search,
  X,
  ChevronRight,
  Coins,
  LayoutGrid,
  Sparkles,
  ArrowRight,
  Copy,
  Check,
  Maximize2,
  Minimize2,
} from "lucide-react";

export interface MenuBarPopoverViewProps {
  snapshots: readonly QuotaSnapshot[];
  forecasts?: readonly QuotaForecastV1[];
  events?: readonly QuotaHistoryEventV1[];
  isRefreshing?: boolean;
  onRefresh?: () => void | Promise<void>;
  onOpenDashboard?: () => void;
  onQuit?: () => void;
}

export function MenuBarPopoverView({
  snapshots,
  forecasts: _forecasts = [],
  events = [],
  isRefreshing = false,
  onRefresh,
  onOpenDashboard,
  onQuit,
}: MenuBarPopoverViewProps) {
  const { resolvedTheme } = useTheme();
  const { t, lang } = useI18n();
  const isZh = lang === "zh";

  const [updateCheck, setUpdateCheck] = React.useState<{
    checking: boolean;
    result: UpdateResult | null;
    installing: boolean;
    message?: string;
  }>({
    checking: false,
    result: null,
    installing: false,
  });

  const handleCheckUpdates = async () => {
    setUpdateCheck((prev) => ({ ...prev, checking: true, message: undefined }));
    try {
      const res = await checkForUpdates();
      setUpdateCheck({ checking: false, result: res, installing: false });
      if (!res.available && !res.error) {
        setTimeout(() => {
          setUpdateCheck((prev) => ({ ...prev, result: null }));
        }, 3500);
      }
    } catch (err) {
      setUpdateCheck({
        checking: false,
        result: { currentVersion: CURRENT_APP_VERSION, available: false, error: String(err) },
        installing: false,
      });
    }
  };

  const handleInstallUpdate = async () => {
    setUpdateCheck((prev) => ({ ...prev, installing: true }));
    try {
      const res = await installUpdate();
      setUpdateCheck((prev) => ({
        ...prev,
        installing: false,
        message: res.message || "Installed!",
      }));
    } catch (err) {
      setUpdateCheck((prev) => ({ ...prev, installing: false, message: String(err) }));
    }
  };

  const activeSnapshots = React.useMemo(
    () =>
      snapshots.filter((s) => {
        if (s.status === "ok" || s.status === "partial") return true;
        if (s.windows && s.windows.length > 0) return true;
        if (s.balance && s.balance.balances && s.balance.balances.length > 0) return true;
        return false;
      }),
    [snapshots],
  );

  const [activeTab, setActiveTab] = React.useState<string>("overview");
  const [searchQuery, setSearchQuery] = React.useState<string>("");
  const [copiedFallback, setCopiedFallback] = React.useState<boolean>(false);
  const [popoverSize, setPopoverSize] = React.useState<"standard" | "tall" | "compact">("standard");
  const [horizon, setHorizon] = React.useState<QuotaHorizon>("budget");
  const [weightMode, setWeightMode] = React.useState<WeightMode>("price");
  const [resettingLimit, setResettingLimit] = React.useState(false);
  const [resetOutcomeMsg, setResetOutcomeMsg] = React.useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  React.useEffect(() => {
    setResetOutcomeMsg(null);
  }, [activeTab]);

  const [frontmostInfo, setFrontmostInfo] = React.useState<{
    appName: string;
    bundleId?: string;
    mappedProvider?: string;
  } | null>(null);

  React.useEffect(() => {
    let mounted = true;
    const checkFrontmost = async () => {
      try {
        if (
          typeof window !== "undefined" &&
          ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
        ) {
          const { invoke } = await import("@tauri-apps/api/core");
          const info = await invoke<any>("get_frontmost_app");
          if (mounted && info) {
            setFrontmostInfo({
              appName: info.app_name,
              bundleId: info.bundle_id,
              mappedProvider: info.mapped_provider,
            });
          }
        }
      } catch {}
    };

    void checkFrontmost();
    const interval = setInterval(() => void checkFrontmost(), 4000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  const [trayMode, setTrayMode] = React.useState<MenuBarDisplayMode>(() => {
    if (typeof window === "undefined") return "icon_only";
    try {
      const stored = localStorage.getItem("kuota-menubar-mode") as MenuBarDisplayMode;
      if (stored) return stored;
    } catch {}
    return "icon_only";
  });

  const handleSetTrayMode = async (mode: MenuBarDisplayMode) => {
    setTrayMode(mode);
    try {
      localStorage.setItem("kuota-menubar-mode", mode);
      const title = computeTrayTitle(snapshots, mode, frontmostInfo?.mappedProvider);
      if (
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
      ) {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("update_tray_title", { title });
      }
    } catch {}
  };

  React.useEffect(() => {
    const title = computeTrayTitle(snapshots, trayMode, frontmostInfo?.mappedProvider);
    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      import("@tauri-apps/api/core")
        .then(({ invoke }) => {
          invoke("update_tray_title", { title }).catch(() => {});
        })
        .catch(() => {});
    }
  }, [snapshots, trayMode, frontmostInfo]);

  const handleCycleSize = async () => {
    const next =
      popoverSize === "standard" ? "tall" : popoverSize === "tall" ? "compact" : "standard";
    setPopoverSize(next);
    const dimensions = {
      standard: { width: 420, height: 720 },
      tall: { width: 450, height: 860 },
      compact: { width: 380, height: 580 },
    }[next];

    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      try {
        const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
        await getCurrentWindow().setSize(new LogicalSize(dimensions.width, dimensions.height));
      } catch (err) {
        console.warn("Failed to set window size:", err);
      }
    }
  };

  const handleCopyFallback = (providerId: string) => {
    let snippet = `export AI_PROVIDER=${providerId}`;
    if (providerId === "antigravity") snippet = "agy";
    else if (providerId === "codex") snippet = "codex";
    else if (providerId === "claude") snippet = "claude";
    else if (providerId === "deepseek")
      snippet = "export OPENAI_BASE_URL=https://api.deepseek.com/v1";
    navigator.clipboard?.writeText(snippet);
    setCopiedFallback(true);
    setTimeout(() => setCopiedFallback(false), 2000);
  };

  const filteredSnapshots = React.useMemo(() => {
    if (!searchQuery.trim()) return activeSnapshots;
    const q = searchQuery.toLowerCase().trim();
    return activeSnapshots.filter((snap) => {
      const meta = getProviderMeta(snap.provider);
      return (
        snap.provider.toLowerCase().includes(q) ||
        meta.name.toLowerCase().includes(q) ||
        meta.defaultPlan.toLowerCase().includes(q) ||
        meta.category.toLowerCase().includes(q) ||
        snap.windows.some((w) => w.windowId.toLowerCase().includes(q))
      );
    });
  }, [activeSnapshots, searchQuery]);

  const selectedSnapshot = React.useMemo(() => {
    if (activeTab === "overview") return null;
    return (
      activeSnapshots.find(
        (s) => (s.accountId ? `${s.provider}:${s.accountId}` : s.provider) === activeTab,
      ) ||
      activeSnapshots.find((s) => s.provider === activeTab) ||
      activeSnapshots[0]
    );
  }, [activeSnapshots, activeTab]);

  const now = new Date();
  const portfolio = React.useMemo(
    () => createDefaultPortfolio(activeSnapshots, { horizon, weightMode }),
    [activeSnapshots, horizon, weightMode],
  );
  const aggregate = React.useMemo(
    () => aggregateQuota(snapshots, portfolio, now),
    [snapshots, portfolio],
  );

  const handleOpenDashboard = async () => {
    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("open_dashboard_window");
        return;
      } catch (err) {
        console.warn("Failed to invoke open_dashboard_window:", err);
      }
    }
    onOpenDashboard?.();
  };

  const handleQuit = async () => {
    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("exit_app");
        return;
      } catch (err) {
        console.warn("Failed to invoke exit_app:", err);
      }
    }
    onQuit?.();
  };

  const openExternal = async (url: string) => {
    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("open_external_url", { url });
        return;
      } catch {}
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const meta = selectedSnapshot ? getProviderMeta(selectedSnapshot.provider) : null;
  const sortedWindows = selectedSnapshot ? sortWindowsForDisplay(selectedSnapshot.windows) : [];
  const hasBalance = Boolean(
    selectedSnapshot?.balance && selectedSnapshot.balance.balances.length > 0,
  );
  const isExhaustedSelected =
    selectedSnapshot?.windows.some((w) => (w.remainingPercent ?? 100) <= 0) ||
    selectedSnapshot?.errorCode === "QUOTA_EXHAUSTED";

  const fallbackAdvisor = React.useMemo(() => {
    if (!selectedSnapshot || !isExhaustedSelected) return null;
    const candidates = activeSnapshots.filter((s) => {
      if (s.provider === selectedSnapshot.provider) return false;
      const exhausted =
        s.windows.some((w) => (w.remainingPercent ?? 100) <= 0) ||
        s.errorCode === "QUOTA_EXHAUSTED";
      return !exhausted;
    });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const aWin = a.windows[0]?.remainingPercent ?? 0;
      const bWin = b.windows[0]?.remainingPercent ?? 0;
      const aBal = a.balance?.balances[0]?.totalBalance ?? 0;
      const bBal = b.balance?.balances[0]?.totalBalance ?? 0;
      return bWin + bBal * 10 - (aWin + aBal * 10);
    });
    const best = candidates[0]!;
    const bestMeta = getProviderMeta(best.provider);
    let desc = "";
    if (best.windows.length > 0 && best.windows[0]?.remainingPercent != null) {
      desc = `${best.windows[0].remainingPercent.toFixed(0)}% remaining`;
    } else if (best.balance && best.balance.balances.length > 0) {
      desc = formatCurrencyAmount(
        best.balance.balances[0]!.totalBalance,
        best.balance.balances[0]!.currency,
      );
    } else {
      desc = "Ready & funded";
    }
    return { provider: best.provider, meta: bestMeta, desc };
  }, [selectedSnapshot, isExhaustedSelected, activeSnapshots]);

  const barChartData = React.useMemo(() => {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dNow = new Date();
    const result: { day: string; value: number; height: number; peak?: boolean; label?: string }[] =
      [];

    for (let i = 6; i >= 0; i--) {
      const d = new Date(dNow.getTime() - i * 86_400_000);
      const dayName = days[d.getDay()] ?? "";
      const datePrefix = d.toISOString().slice(0, 10);

      const dayEvents = events.filter(
        (e) => e.provider === selectedSnapshot?.provider && e.observedAt?.startsWith(datePrefix),
      );

      let maxUsage = 0;
      for (const ev of dayEvents) {
        if (ev.usedPercent != null && ev.usedPercent > maxUsage) {
          maxUsage = ev.usedPercent;
        }
      }

      result.push({ day: dayName, value: maxUsage, height: 0 });
    }

    const maxVal = Math.max(...result.map((r) => r.value), 0);
    return result.map((r) => {
      const isPeak = maxVal > 0 && r.value === maxVal;
      const height = maxVal > 0 ? Math.max(8, Math.round((r.value / maxVal) * 92)) : 6;
      return {
        ...r,
        height,
        peak: isPeak,
        label: maxVal > 0 && r.value > 0 ? `${r.value.toFixed(0)}%` : undefined,
      };
    });
  }, [events, selectedSnapshot?.provider]);

  return (
    <div className="flex h-screen w-full select-none flex-col overflow-hidden rounded-[18px] border border-[var(--app-border-strong)] bg-[var(--app-bg)] text-[var(--app-text)] antialiased shadow-2xl">
      {/* 1. Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--app-border)] bg-[var(--app-sidebar)] px-3.5 pt-3 pb-2">
        <div className="flex items-center space-x-2">
          <KuotaLogo className="h-4 w-4 text-[var(--app-accent)]" />
          <span className="text-xs font-bold tracking-wider text-[var(--app-text)]">KUOTA</span>
          <span className="rounded-full border border-[var(--app-border-strong)] bg-[var(--app-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--app-accent)]">
            {t("header.hud")}
          </span>
        </div>
        <div className="flex items-center space-x-1">
          <LanguageToggleButton />
          <ThemeToggleButton />
          <button
            type="button"
            onClick={handleCycleSize}
            title={t("ui.cycle_popover_size", "Cycle popover size")}
            className="rounded-md p-1.5 text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] transition-colors cursor-pointer"
          >
            {popoverSize === "tall" ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onRefresh?.()}
            disabled={isRefreshing}
            title={t("ui.refresh_quota_telemetry_r", "Refresh quota telemetry (⌘R)")}
            className="rounded-md p-1.5 text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin text-[var(--app-accent)]")}
            />
          </button>
        </div>
      </div>

      {/* 2. Top Segmented Rail */}
      <div className="shrink-0 border-b border-[var(--app-border)] bg-[var(--app-sidebar)] px-2.5 py-2">
        <div className="flex items-center space-x-1 overflow-x-auto rounded-[10px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5">
          <button
            type="button"
            onClick={() => {
              setActiveTab("overview");
              setSearchQuery("");
            }}
            className={cn(
              "flex shrink-0 items-center space-x-1.5 rounded-[8px] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
              activeTab === "overview"
                ? "bg-[var(--app-accent-soft)] text-[var(--app-text)]"
                : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>{t("nav.overview")}</span>
          </button>

          {activeSnapshots.map((snap) => {
            const snapKey = snap.accountId ? `${snap.provider}:${snap.accountId}` : snap.provider;
            const isSelected = activeTab === snapKey;
            const pMeta = getProviderMeta(snap.provider);
            const label = snap.accountLabel ?? snap.accountId;
            const isExhausted =
              snap.windows.some((w) => (w.remainingPercent ?? 100) <= 0) ||
              snap.errorCode === "QUOTA_EXHAUSTED";

            return (
              <button
                key={snapKey}
                type="button"
                onClick={() => setActiveTab(snapKey)}
                title={`${pMeta.name}${label ? ` · ${label}` : ""} (${snap.planType || pMeta.defaultPlan})`}
                className={cn(
                  "relative flex shrink-0 items-center space-x-1.5 rounded-[8px] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                  isSelected
                    ? "bg-[var(--app-accent-soft)] text-[var(--app-text)]"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                <ProviderIcon provider={snap.provider} size={14} />
                <span>{label ? `${pMeta.shortName}·${label}` : pMeta.shortName}</span>
                {isExhausted && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--danger)]" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Search Bar */}
      <div className="shrink-0 border-b border-[var(--app-border)] bg-[var(--app-bg)] px-3.5 py-2">
        <div className="relative flex w-full items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--app-text-tertiary)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("header.search_placeholder")}
            className="w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] py-1 pl-8 pr-7 text-xs text-[var(--app-text)] placeholder-[var(--app-text-tertiary)] focus:border-[var(--app-accent)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 p-0.5 text-[var(--app-text-tertiary)] hover:text-[var(--app-text)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 4. Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {activeTab !== "overview" && selectedSnapshot && meta ? (
          <div className="space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="text-base font-bold text-[var(--app-text)]">{meta.name}</h3>
                  {isExhaustedSelected && (
                    <span className="rounded border border-red-500/30 bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--danger)]">
                      {isZh ? "已耗尽" : "Exhausted"}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--app-text-tertiary)]">
                  {selectedSnapshot.source}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-semibold text-[var(--app-accent)]">
                  {selectedSnapshot.planType || meta.defaultPlan}
                </div>
              </div>
            </div>

            {fallbackAdvisor && (
              <div className="space-y-2 rounded-[12px] border border-amber-500/30 bg-amber-500/10 p-3">
                <div className="flex items-center space-x-1.5 text-xs font-semibold text-[var(--warn)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{isZh ? "建议切换订阅" : "Smart Fallback"}</span>
                </div>
                <div className="text-[11px] text-[var(--app-text-muted)]">
                  {meta.shortName} {t("ui.exhausted_switch_to", "exhausted. Switch to")}{" "}
                  <strong className="text-[var(--app-text)]">{fallbackAdvisor.meta.name}</strong> (
                  {fallbackAdvisor.desc}).
                </div>
                <div className="flex items-center space-x-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab(fallbackAdvisor.provider);
                      setSearchQuery("");
                    }}
                    className="flex flex-1 items-center justify-center space-x-1.5 rounded-lg border border-amber-500/30 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-[var(--app-text)] hover:bg-amber-500/30 cursor-pointer"
                  >
                    <ProviderIcon provider={fallbackAdvisor.provider} size={13} />
                    <span>{t("ui.focus", "Focus")} {fallbackAdvisor.meta.shortName}</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyFallback(fallbackAdvisor.provider)}
                    className="flex items-center space-x-1 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-2.5 py-1.5 text-xs text-[var(--app-text)] cursor-pointer"
                  >
                    {copiedFallback ? (
                      <Check className="h-3 w-3 text-[var(--ok)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span className="text-[11px]">{copiedFallback ? t("ui.copied_8e3df4", "Copied") : t("ui.cli_700b40", "CLI")}</span>
                  </button>
                </div>
              </div>
            )}

            {sortedWindows.length > 0 && (
              <div className="space-y-2">
                {sortedWindows.map((win) => {
                  const brandColor = getProviderBrandColor(
                    selectedSnapshot.provider,
                    resolvedTheme,
                  );
                  const wPace = windowPace(win, now, { fetchedAt: selectedSnapshot.fetchedAt });
                  const legacyPace =
                    wPace?.idealRemainingPercent == null
                      ? resolveIdealPace(win, selectedSnapshot.provider, now)
                      : null;
                  const idealRem =
                    wPace?.idealRemainingPercent ?? legacyPace?.idealRemainingPercent ?? null;
                  const rem = wPace ? wPace.remaining * 100 : (win.remainingPercent ?? 0);
                  const resetMs = win.resetAt ? Date.parse(win.resetAt) - now.getTime() : null;

                  return (
                    <div
                      key={win.windowId}
                      className="space-y-2 rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-3"
                    >
                      <div className="flex items-center justify-between tabular-nums">
                        <span className="text-xs font-semibold text-[var(--app-text)]">
                          {localizeWindowLabel(formatWindowLabel(win.windowId, win.scopeLabel), t)}
                        </span>
                        <span className="text-xs font-bold text-[var(--app-text)]">
                          {formatFractionPercent(rem / 100)}% {t("pacing.left")}
                        </span>
                      </div>
                      <PacedProgress
                        remainingPercent={rem}
                        idealRemainingPercent={idealRem}
                        quality={wPace?.quality ?? legacyPace?.quality ?? "inferred"}
                        freshness={wPace?.freshness ?? "fresh"}
                        notStarted={wPace?.status === "idle"}
                        fillColor={brandColor}
                        heightClass="h-1.5"
                        showLegend={false}
                        lang={lang}
                      />
                      <div className="flex items-center justify-between text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
                        <span>
                          {wPace
                            ? `${formatPaceStatusLabel(wPace.status, lang)}${
                                wPace.delta !== null
                                  ? ` · ${formatPaceDeltaLabel(wPace.delta, lang)}`
                                  : ""
                              }`
                            : isZh
                              ? "节奏未知"
                              : "Pace unknown"}
                        </span>
                        <span>
                          {win.resetAt
                            ? `⟳ ${
                                resetMs != null
                                  ? formatRemainingDuration(resetMs)
                                  : formatResetDate(win.resetAt)
                              }`
                            : ""}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedSnapshot.credits?.hasCredits && (
              <div className="flex items-center justify-between rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-2.5 text-xs">
                <div className="flex items-center space-x-2">
                  <Coins className="h-3.5 w-3.5 text-[var(--ok)]" />
                  <span>{t("ui.credits_bfac50", "Credits")}</span>
                </div>
                <span className="font-mono font-semibold text-[var(--ok)]">
                  {selectedSnapshot.credits.unlimited
                    ? "Unlimited"
                    : `${selectedSnapshot.credits.balance.toLocaleString()} credits`}
                </span>
              </div>
            )}

            {selectedSnapshot.resetCredits && (
              <div className="space-y-1.5 rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center space-x-2">
                    <Clock className="h-3.5 w-3.5 text-[var(--app-text-muted)]" />
                    <span>{isZh ? "限额重置次数" : "Reset Credits"}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold">
                      {selectedSnapshot.resetCredits.availableCount}
                    </span>
                    {selectedSnapshot.resetCredits.availableCount > 0 && (
                      <button
                        type="button"
                        disabled={resettingLimit}
                        onClick={async () => {
                          if (resettingLimit) return;
                          setResettingLimit(true);
                          setResetOutcomeMsg(null);
                          try {
                            const outcome = await consumeCodexResetCredit({
                              accountId: selectedSnapshot.accountId,
                            });
                            setResetOutcomeMsg({
                              ok: outcome === "reset",
                              text: formatCodexResetOutcome(outcome, isZh),
                            });
                            await onRefresh?.();
                          } catch (err) {
                            setResetOutcomeMsg({
                              ok: false,
                              text: err instanceof Error ? err.message : "Reset failed",
                            });
                          } finally {
                            setResettingLimit(false);
                          }
                        }}
                        className="rounded-[7px] border border-[var(--app-border-strong)] bg-[var(--app-raised)] px-2 py-0.5 text-[11px] font-medium text-[var(--app-text)] hover:bg-[var(--app-accent-soft)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {resettingLimit
                          ? isZh
                            ? "重置中..."
                            : "Resetting..."
                          : isZh
                            ? "重置限额"
                            : "Reset Limit"}
                      </button>
                    )}
                  </div>
                </div>
                {resetOutcomeMsg && (
                  <div
                    className={cn(
                      "text-[11px] font-medium",
                      resetOutcomeMsg.ok ? "text-[var(--ok)]" : "text-[var(--warn)]",
                    )}
                  >
                    {resetOutcomeMsg.text}
                  </div>
                )}
              </div>
            )}

            {hasBalance && selectedSnapshot.balance && (
              <div className="space-y-1.5 rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-3 text-xs">
                <div className="flex items-center justify-between font-semibold">
                  <span>{isZh ? "账户余额" : "Balance"}</span>
                  <span className="font-mono text-[var(--ok)]">
                    {formatCurrencyAmount(
                      selectedSnapshot.balance.balances[0]?.totalBalance,
                      selectedSnapshot.balance.balances[0]?.currency,
                    )}
                  </span>
                </div>
              </div>
            )}

            <div className="rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-3">
              <div className="mb-2 text-[11px] font-semibold text-[var(--app-text-tertiary)]">
                {isZh ? "近 7 天峰值用量" : "7-Day Peak Usage"}
              </div>
              <div className="flex h-12 items-end justify-between gap-2 px-1">
                {barChartData.map((bar) => (
                  <div
                    key={bar.day}
                    className="flex h-full flex-1 flex-col items-center justify-end"
                  >
                    <div
                      className={cn(
                        "w-full rounded-t",
                        bar.peak ? "bg-[var(--app-accent)]" : "bg-[var(--app-track)]",
                      )}
                      style={{ height: `${bar.height}%` }}
                    />
                    <span className="mt-1 text-[9px] text-[var(--app-text-tertiary)]">
                      {bar.day}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1 text-xs">
              <button
                type="button"
                onClick={() => openExternal(meta.consoleUrl || "https://platform.openai.com/usage")}
                className="flex w-full items-center justify-between rounded-[10px] border border-[var(--app-border)] bg-[var(--app-surface)] p-2.5 text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] cursor-pointer"
              >
                <span>{t("ui.usage_dashboard", "Usage Dashboard")}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => openExternal(meta.docUrl || "https://status.openai.com")}
                className="flex w-full items-center justify-between rounded-[10px] border border-[var(--app-border)] bg-[var(--app-surface)] p-2.5 text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] cursor-pointer"
              >
                <span>{t("ui.status_page", "Status Page")}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {(activeTab === "overview" || searchQuery) && (
          <div className="space-y-2.5">
            {!searchQuery && (
              <AggregateBar
                aggregate={aggregate}
                now={now}
                horizon={horizon}
                weightMode={weightMode}
                onHorizonChange={setHorizon}
                onWeightModeChange={setWeightMode}
                onSelectProvider={(id) => setActiveTab(id)}
                compact
              />
            )}

            {frontmostInfo?.mappedProvider && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab(frontmostInfo.mappedProvider!);
                  setSearchQuery("");
                }}
                className="flex w-full items-center justify-between rounded-[12px] border border-[var(--app-border-strong)] bg-[var(--app-accent-soft)] p-2.5 text-left text-xs cursor-pointer"
              >
                <div className="min-w-0 truncate">
                  <span className="text-[var(--app-text-muted)]">{t("header.foreground")}: </span>
                  <strong className="font-semibold text-[var(--app-text)]">
                    {frontmostInfo.appName}
                  </strong>
                  <span className="ml-1 text-[11px] text-[var(--app-text-muted)]">
                    → {getProviderMeta(frontmostInfo.mappedProvider).shortName}
                  </span>
                </div>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--app-accent)]" />
              </button>
            )}

            <div className="flex items-center justify-between px-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--app-text-tertiary)]">
              <span>
                {isZh
                  ? `订阅与钱包 (${filteredSnapshots.length})`
                  : `SUBSCRIPTIONS (${filteredSnapshots.length})`}
              </span>
            </div>

            {filteredSnapshots.length === 0 ? (
              <div className="rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-5 text-center text-xs text-[var(--app-text-tertiary)]">
                {searchQuery
                  ? `No providers match "${searchQuery}"`
                  : isZh
                    ? "没有可读取的订阅，请打开控制台连接。"
                    : "No active providers connected."}
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredSnapshots.map((snap, idx) => {
                  const pMeta = getProviderMeta(snap.provider);
                  const brandColor = getProviderBrandColor(snap.provider, resolvedTheme, idx);
                  const pWindows = sortWindowsForDisplay(snap.windows);
                  const mainWin = pWindows[0];
                  const wPace = mainWin
                    ? windowPace(mainWin, now, { fetchedAt: snap.fetchedAt })
                    : null;
                  const legacyPace =
                    mainWin && wPace?.idealRemainingPercent == null
                      ? resolveIdealPace(mainWin, snap.provider, now)
                      : null;
                  const idealRem =
                    wPace?.idealRemainingPercent ?? legacyPace?.idealRemainingPercent ?? null;
                  const rem = wPace ? wPace.remaining * 100 : (mainWin?.remainingPercent ?? 0);
                  const isExhausted =
                    (mainWin?.remainingPercent != null && mainWin.remainingPercent <= 0) ||
                    snap.errorCode === "QUOTA_EXHAUSTED";

                  const snapKey = snap.accountId
                    ? `${snap.provider}:${snap.accountId}`
                    : snap.provider;
                  const accLabel = snap.accountLabel ?? snap.accountId;

                  return (
                    <div
                      key={snapKey}
                      onClick={() => {
                        setActiveTab(snapKey);
                        setSearchQuery("");
                      }}
                      className="flex cursor-pointer items-center justify-between rounded-[12px] border border-[var(--app-border)] bg-[var(--app-surface)] p-2.5 transition-colors hover:border-[var(--app-border-strong)] hover:bg-[var(--app-raised)]"
                    >
                      <div className="flex min-w-0 items-center space-x-2.5 pr-2">
                        <ProviderIcon provider={snap.provider} size={17} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[var(--app-text)]">
                            {accLabel ? `${pMeta.shortName} · ${accLabel}` : pMeta.shortName}
                          </div>
                          <div className="truncate text-[10px] text-[var(--app-text-tertiary)]">
                            {snap.planType || pMeta.defaultPlan}
                            {mainWin?.resetAt
                              ? ` · ⟳ ${formatRemainingDuration(Date.parse(mainWin.resetAt) - now.getTime())}`
                              : ""}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center space-x-2.5">
                        {pWindows.length > 0 && mainWin ? (
                          <>
                            <div className="w-16">
                              <PacedProgress
                                remainingPercent={rem}
                                idealRemainingPercent={idealRem}
                                quality={wPace?.quality ?? legacyPace?.quality ?? "inferred"}
                                freshness={wPace?.freshness ?? "fresh"}
                                notStarted={wPace?.status === "idle"}
                                fillColor={brandColor}
                                heightClass="h-1.5"
                                showLegend={false}
                                lang={lang}
                              />
                            </div>
                            <span
                              className={cn(
                                "w-10 text-right font-mono text-xs font-bold tabular-nums",
                                isExhausted || wPace?.status === "too_fast"
                                  ? "text-[var(--danger)]"
                                  : wPace?.status === "fast"
                                    ? "text-[var(--warn)]"
                                    : "text-[var(--app-text)]",
                              )}
                            >
                              {formatFractionPercent(rem / 100)}%
                            </span>
                          </>
                        ) : isBalanceFirst(snap) && snap.balance?.balances[0] ? (
                          <span className="font-mono text-xs font-bold text-[var(--ok)] tabular-nums">
                            {formatCurrencyAmount(
                              snap.balance.balances[0].totalBalance,
                              snap.balance.balances[0].currency,
                            )}
                          </span>
                        ) : (
                          <span className="text-[11px] text-[var(--app-text-tertiary)]">
                            {snap.status}
                          </span>
                        )}
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--app-text-tertiary)]" />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 5. Footer */}
      <div className="shrink-0 space-y-2 border-t border-[var(--app-border)] bg-[var(--app-sidebar)] p-3 text-xs">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[10.5px] font-medium text-[var(--app-text-tertiary)]">
            {t("tray.display_mode")}:
          </span>
          <div className="flex items-center space-x-0.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-[10px]">
            {[
              { id: "icon_only", label: t("tray.icon_only") },
              { id: "aggregate", label: isZh ? "综合 %" : "Agg %" },
              { id: "lowest_quota", label: t("tray.lowest_quota") },
              { id: "primary_percent", label: t("tray.primary_percent") },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleSetTrayMode(m.id as MenuBarDisplayMode)}
                className={cn(
                  "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                  trayMode === m.id
                    ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)]"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {updateCheck.result?.available && (
          <div className="flex items-center justify-between rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-accent-soft)] p-2 text-xs">
            <span className="text-[11px] font-semibold text-[var(--app-accent)]">
              v{updateCheck.result.targetVersion} {t("update.available")}
            </span>
            <button
              type="button"
              onClick={handleInstallUpdate}
              disabled={updateCheck.installing}
              className="rounded bg-[var(--app-accent)] px-2 py-0.5 text-[10px] font-medium text-white cursor-pointer disabled:opacity-50"
            >
              {updateCheck.installing ? t("update.installing") : t("update.install")}
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onRefresh?.()}
            className="flex items-center justify-between rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-3 py-1.5 font-medium text-[var(--app-text)] hover:bg-[var(--app-raised)] cursor-pointer"
          >
            <div className="flex items-center space-x-1.5">
              <RefreshCw className={cn("h-3 w-3", isRefreshing && "animate-spin")} />
              <span>{t("nav.refresh")}</span>
            </div>
            <span className="font-mono text-[10px] text-[var(--app-text-tertiary)]">⌘ R</span>
          </button>

          <button
            type="button"
            onClick={handleOpenDashboard}
            className="flex items-center justify-between rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-3 py-1.5 font-medium text-[var(--app-text)] hover:bg-[var(--app-raised)] cursor-pointer"
          >
            <div className="flex items-center space-x-1.5">
              <Settings className="h-3 w-3" />
              <span>{t("nav.settings")}...</span>
            </div>
            <span className="font-mono text-[10px] text-[var(--app-text-tertiary)]">⌘ ,</span>
          </button>
        </div>

        <div className="flex items-center justify-between px-1 pt-0.5 text-[11px] text-[var(--app-text-tertiary)]">
          <div className="flex items-center space-x-1.5">
            <span
              className="cursor-pointer hover:text-[var(--app-text)]"
              onClick={handleOpenDashboard}
            >
              Kuota v{CURRENT_APP_VERSION}
            </span>
            <span>·</span>
            <button
              type="button"
              disabled={updateCheck.checking || updateCheck.installing}
              onClick={handleCheckUpdates}
              className="flex items-center space-x-1 hover:text-[var(--app-text)] cursor-pointer disabled:opacity-50"
            >
              <span className="text-[10px]">
                {updateCheck.checking
                  ? t("update.checking")
                  : updateCheck.result?.available
                    ? `v${updateCheck.result.targetVersion}!`
                    : t("update.check")}
              </span>
            </button>
          </div>
          <button
            type="button"
            onClick={handleQuit}
            className="flex items-center space-x-1 font-mono hover:text-[var(--danger)] cursor-pointer"
          >
            <span>{t("nav.quit")}</span>
            <span>⌘ Q</span>
          </button>
        </div>
      </div>
    </div>
  );
}
