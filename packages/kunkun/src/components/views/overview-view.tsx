import * as React from "react";
import { CreditsSection } from "./credits-section.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { PacedProgress } from "../paced-progress.js";
import { AggregateBar } from "../aggregate-bar.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { Loader } from "../kokonutui/loader.js";
import { cn } from "../../lib/utils.js";
import {
  aggregateProviderPool,
  aggregateQuota,
  computeWeeklyEquivalent,
  createDefaultPortfolio,
  formatCurrencyAmount,
  formatCycleDuration,
  formatFractionPercent,
  formatPaceDeltaLabel,
  formatPaceStatusLabel,
  formatRelativeAge,
  formatRemainingDuration,
  formatResetDate,
  formatWindowLabel,
  getProviderBrandColor,
  getProviderMeta,
  isBalanceFirst,
  PROVIDER_CATALOG,
  resolveIdealPace,
  resolveMonthlyBillingWindow,
  selectPortfolioWindow,
  sortWindowsForDisplay,
  windowPace,
  type AgentUsagePeriod,
  type AgentUsageSnapshotV1,
  type QuotaForecastV1,
  type QuotaHorizon,
  type QuotaPortfolio,
  type QuotaSnapshot,
  type QuotaWindow,
  type WeightMode,
  type WindowPaceResult,
} from "@kuota/core";
import {
  AlertTriangle,
  ArrowRight,
  CircleDollarSign,
  Activity,
  Clock,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useTheme } from "../../lib/theme.js";
import { useI18n, localizeWindowLabel } from "../../lib/i18n.js";
import { consumeCodexResetCredit, formatCodexResetOutcome } from "../../lib/codex-reset.js";
import {
  computeCacheHitPercent,
  computeRoiMultiplier,
  computeSubscriptionMonthlySpend,
  computeTokensTotal,
  formatCompactTokens,
  formatCompactUsd,
} from "../../lib/usage-metrics.js";

export interface OverviewViewProps {
  snapshots: readonly QuotaSnapshot[];
  forecasts?: readonly QuotaForecastV1[];
  series?: Readonly<Record<string, readonly number[]>>;
  agentUsage?: AgentUsageSnapshotV1 | null;
  statusError?: string | null;
  isRefreshing?: boolean;
  now?: Date;
  defaultSpendingPeriod?: AgentUsagePeriod;
  onSelectProvider?: (id: string) => void;
  onViewHistory?: () => void;
  onNavigateConnections?: () => void;
  onRefresh?: () => void | Promise<void>;
}

function readStoredJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function computeWindowPaceForView(
  win: QuotaWindow,
  snapshot: QuotaSnapshot,
  now: Date,
  billingDay?: number | null,
): WindowPaceResult | null {
  const bw =
    billingDay != null && win.cadence === "monthly"
      ? resolveMonthlyBillingWindow(billingDay, now)
      : null;
  const direct = windowPace(win, now, {
    fetchedAt: snapshot.fetchedAt,
    billingWindow: bw ? { windowSeconds: bw.windowSeconds, resetAt: bw.resetAt } : null,
  });
  if (
    direct &&
    (direct.idealRemaining !== null || direct.status === "idle" || direct.windowSeconds !== null)
  ) {
    return direct;
  }
  // Fallback only when windowSeconds is absent on legacy snapshots
  const legacy = resolveIdealPace(win, snapshot.provider, now);
  if (!legacy || win.usedPercent === null) return direct;
  const u = Math.max(0, Math.min(1, win.usedPercent / 100));
  const r = 1 - u;
  const e = legacy.idealUsedPercent / 100;
  const delta = u - e;
  return {
    used: u,
    remaining: r,
    elapsedFraction: e,
    idealRemaining: legacy.idealRemainingPercent / 100,
    idealRemainingPercent: legacy.idealRemainingPercent,
    idealUsedPercent: legacy.idealUsedPercent,
    usedPercent: win.usedPercent,
    remainingPercent: r * 100,
    delta,
    deltaPoints: delta * 100,
    status:
      u >= 0.995
        ? "exhausted"
        : e < 0.05
          ? "just_reset"
          : delta >= 0.15
            ? "too_fast"
            : delta >= 0.05
              ? "fast"
              : delta <= -0.05
                ? "under"
                : "on_pace",
    freshness: direct?.freshness ?? "fresh",
    quality: "inferred",
    durationSource: "inferred",
    windowSeconds: null,
    projectedExhaustAt: null,
    projectedDepletionLeadMs: null,
    projectedRemainingAtReset: null,
  };
}

function formatPaceTooltip(
  win: QuotaWindow,
  pace: WindowPaceResult | null,
  lang: "en" | "zh",
): string {
  if (!pace || pace.elapsedFraction === null || pace.delta === null) {
    return lang === "zh" ? "缺少重置时间或周期长度" : "Missing reset timestamp or cycle length";
  }
  const ideal = formatFractionPercent(1 - pace.elapsedFraction);
  const actual = formatFractionPercent(pace.remaining);
  const pts = Math.abs(Math.round(pace.delta * 100));
  const dir =
    pace.delta >= 0 ? (lang === "zh" ? "超前" : "fast") : lang === "zh" ? "富余" : "under";
  const cycle = formatCycleDuration(pace.windowSeconds, lang);
  const src = pace.durationSource;
  return lang === "zh"
    ? `匀速应剩 ${ideal}% · 实际 ${actual}% · ${dir} ${pts} 点 · 周期 ${cycle}（来源：${src}）`
    : `Ideal ${ideal}% left · Actual ${actual}% · ${pts} pts ${dir} · Cycle ${cycle} (${src})`;
}

function formatLinearForecast(
  win: QuotaWindow,
  pace: WindowPaceResult | null,
  now: Date,
  lang: "en" | "zh",
): string {
  if (!pace) return lang === "zh" ? "暂无有效读数" : "No valid reading";
  if (pace.freshness === "rolled") {
    return lang === "zh" ? "窗口已重置，等待新读数" : "Window rolled over, awaiting refresh";
  }
  if (pace.freshness === "stale") {
    return lang === "zh" ? "读数已过期，请刷新" : "Reading stale — refresh to update";
  }
  if (pace.status === "idle") {
    return lang === "zh"
      ? "当前没有进行中的会话窗口，额度完整可用"
      : "No active session window — full quota ready";
  }
  if (pace.elapsedFraction === null || pace.delta === null) {
    return lang === "zh" ? "缺少重置时间，无法计算节奏" : "No reset time — pace unavailable";
  }
  if (pace.status === "exhausted") {
    const resetWait = win.resetAt
      ? formatRemainingDuration(Date.parse(win.resetAt) - now.getTime())
      : "—";
    const pts = Math.round(pace.delta * 100);
    const notFast = pace.delta < 0.05 ? (lang === "zh" ? "（不算烧得快）" : " (normal pace)") : "";
    return lang === "zh"
      ? `${resetWait} 后恢复 · 用完时偏差 ${pts >= 0 ? `+${pts}` : pts} 点${notFast}`
      : `Resets in ${resetWait} · delta ${pts >= 0 ? `+${pts}` : pts} pts${notFast}`;
  }
  if (pace.elapsedFraction < 0.1) {
    return lang === "zh" ? "窗口刚开始，暂不外推" : "Cycle just started — projection pending";
  }
  if (pace.status === "on_pace") {
    return lang === "zh" ? "按当前速度大致能用到重置" : "On pace to last through reset";
  }
  if (pace.projectedDepletionLeadMs !== null && pace.projectedDepletionLeadMs > 0) {
    const lead = formatRemainingDuration(pace.projectedDepletionLeadMs);
    return lang === "zh"
      ? `按当前速度将比重置提前 ${lead} 用完`
      : `At current pace, runs out ${lead} before reset`;
  }
  if (pace.projectedRemainingAtReset !== null) {
    const remAtReset = Math.round(pace.projectedRemainingAtReset * 100);
    return lang === "zh"
      ? `按当前速度，到重置时预计还剩 ${remAtReset}%`
      : `Projected ${remAtReset}% left at reset`;
  }
  return lang === "zh" ? "按当前速度大致能用到重置" : "On pace through reset";
}

function formatElapsedCompact(startedAt: string, now: Date): string {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "—";
  const secs = Math.max(0, Math.floor((now.getTime() - start) / 1000));
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return `${String(mins).padStart(2, "0")}:${String(remSecs).padStart(2, "0")}`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function OverviewView({
  snapshots,
  forecasts: _forecasts = [],
  series: _series = {},
  agentUsage = null,
  statusError = null,
  isRefreshing = false,
  now = new Date(),
  defaultSpendingPeriod = "today",
  onSelectProvider,
  onViewHistory,
  onNavigateConnections,
  onRefresh,
}: OverviewViewProps) {
  const { resolvedTheme } = useTheme();
  const { t, lang } = useI18n();
  const isZh = lang === "zh";

  // K-5 fix: all React hooks unconditionally at the top level
  const [filter, setFilter] = React.useState<"all" | "subscription" | "balance">("all");
  const [spendingPeriod, setSpendingPeriod] =
    React.useState<AgentUsagePeriod>(defaultSpendingPeriod);
  const [cardView, setCardView] = React.useState<"single" | "multi">("multi");
  const [groupMode, setGroupMode] = React.useState<"account" | "pool">(() =>
    readStoredJson<"account" | "pool">("kuota_overview_group_mode", "pool"),
  );
  const [horizon, setHorizon] = React.useState<QuotaHorizon>(() =>
    readStoredJson<QuotaHorizon>("kuota_portfolio_horizon", "budget"),
  );
  const [weightMode, setWeightMode] = React.useState<WeightMode>(() =>
    readStoredJson<WeightMode>("kuota_portfolio_weight", "price"),
  );
  const [billingDays, setBillingDays] = React.useState<Record<string, number>>(() =>
    readStoredJson<Record<string, number>>("kuota_billing_days", {}),
  );
  const [visibility, setVisibility] = React.useState<Record<string, boolean>>(() =>
    readStoredJson<Record<string, boolean>>("kuota_provider_visibility", {}),
  );
  const [showCustomizeModal, setShowCustomizeModal] = React.useState(false);
  const [resettingKey, setResettingKey] = React.useState<string | null>(null);
  const [resetFeedback, setResetFeedback] = React.useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const handleConsumeResetCredit = React.useCallback(
    async (e: React.MouseEvent, snap: QuotaSnapshot, snapKey: string) => {
      e.stopPropagation();
      if (resettingKey) return;
      setResettingKey(snapKey);
      setResetFeedback((prev) => {
        const next = { ...prev };
        delete next[snapKey];
        return next;
      });
      try {
        const outcome = await consumeCodexResetCredit({ accountId: snap.accountId });
        setResetFeedback((prev) => ({
          ...prev,
          [snapKey]: {
            ok: outcome === "reset",
            message: formatCodexResetOutcome(outcome, isZh),
          },
        }));
        await onRefresh?.();
      } catch (err) {
        setResetFeedback((prev) => ({
          ...prev,
          [snapKey]: {
            ok: false,
            message: err instanceof Error ? err.message : "Reset failed",
          },
        }));
      } finally {
        setResettingKey(null);
      }
    },
    [resettingKey, isZh, onRefresh],
  );

  React.useEffect(() => {
    let active = true;
    async function loadConfig() {
      try {
        if (
          typeof window !== "undefined" &&
          ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
        ) {
          const { invoke } = await import("@tauri-apps/api/core");
          const cfg = (await invoke("get_user_config")) as {
            visibility?: Record<string, boolean>;
            portfolio?: QuotaPortfolio;
          };
          if (!active || !cfg) return;
          if (cfg.visibility && Object.keys(cfg.visibility).length > 0) {
            setVisibility((prev) => ({ ...cfg.visibility, ...prev }));
          }
          if (cfg.portfolio) {
            setHorizon(cfg.portfolio.horizon);
            setWeightMode(cfg.portfolio.weightMode);
          }
        } else {
          const res = await fetch("/api/config");
          if (!res.ok) return;
          const data = (await res.json()) as {
            visibility?: Record<string, boolean>;
            portfolio?: QuotaPortfolio;
          };
          if (!active) return;
          if (data.visibility && Object.keys(data.visibility).length > 0) {
            setVisibility((prev) => ({ ...data.visibility, ...prev }));
          }
          if (data.portfolio) {
            setHorizon(data.portfolio.horizon);
            setWeightMode(data.portfolio.weightMode);
          }
        }
      } catch {
        // ignore offline config fetch error
      }
    }
    void loadConfig();
    return () => {
      active = false;
    };
  }, []);

  const persistPortfolioPrefs = React.useCallback(
    (
      nextHorizon: QuotaHorizon,
      nextWeight: WeightMode,
      nextBillingDays: Record<string, number>,
    ) => {
      try {
        localStorage.setItem("kuota_portfolio_horizon", JSON.stringify(nextHorizon));
        localStorage.setItem("kuota_portfolio_weight", JSON.stringify(nextWeight));
        localStorage.setItem("kuota_billing_days", JSON.stringify(nextBillingDays));
      } catch {
        // ignore
      }
      const portfolio = createDefaultPortfolio(snapshots, {
        horizon: nextHorizon,
        weightMode: nextWeight,
        overrides: Object.entries(nextBillingDays).map(([providerId, billingDay]) => ({
          providerId,
          billingDay,
        })),
      });
      void (async () => {
        try {
          if (
            typeof window !== "undefined" &&
            ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
          ) {
            const { invoke } = await import("@tauri-apps/api/core");
            const existing = ((await invoke("get_user_config")) as Record<string, unknown>) || {};
            await invoke("save_user_config", { config: { ...existing, portfolio } });
          } else {
            await fetch("/api/config", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ portfolio }),
            });
          }
        } catch {
          // ignore
        }
      })();
    },
    [snapshots],
  );

  const handleHorizonChange = (next: QuotaHorizon) => {
    setHorizon(next);
    persistPortfolioPrefs(next, weightMode, billingDays);
  };

  const handleWeightModeChange = (next: WeightMode) => {
    setWeightMode(next);
    persistPortfolioPrefs(horizon, next, billingDays);
  };

  const handleGroupModeChange = (next: "account" | "pool") => {
    setGroupMode(next);
    try {
      localStorage.setItem("kuota_overview_group_mode", JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleBillingDayChange = (providerId: string, day: number) => {
    const next = { ...billingDays, [providerId]: day };
    setBillingDays(next);
    persistPortfolioPrefs(horizon, weightMode, next);
  };

  const handleToggleVisibility = (providerId: string) => {
    setVisibility((prev) => {
      const next = { ...prev, [providerId]: !prev[providerId] };
      try {
        localStorage.setItem("kuota_provider_visibility", JSON.stringify(next));
      } catch {
        // ignore
      }
      void (async () => {
        try {
          if (
            typeof window !== "undefined" &&
            ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
          ) {
            const { invoke } = await import("@tauri-apps/api/core");
            const existing = ((await invoke("get_user_config")) as Record<string, unknown>) || {};
            await invoke("save_user_config", { config: { ...existing, visibility: next } });
          } else {
            await fetch("/api/config", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ visibility: next }),
            });
          }
        } catch {
          // ignore
        }
      })();
      return next;
    });
  };

  const isProviderConfigured = (s: QuotaSnapshot): boolean => {
    if (s.status === "ok" || s.status === "partial") return true;
    if (s.windows.length > 0) return true;
    if (s.balance && s.balance.balances.length > 0) return true;
    return false;
  };

  const shouldDisplayProvider = (s: QuotaSnapshot): boolean => {
    if (visibility[s.provider] !== undefined) {
      return visibility[s.provider]!;
    }
    return isProviderConfigured(s);
  };

  const displayedSnapshots = React.useMemo(
    () => snapshots.filter(shouldDisplayProvider),
    [snapshots, visibility],
  );

  const filteredSnapshots = React.useMemo(
    () =>
      displayedSnapshots.filter((s) => {
        if (filter === "all") return true;
        if (filter === "subscription") {
          return s.billingModel === "subscription" || (s.windows.length > 0 && !isBalanceFirst(s));
        }
        return s.billingModel === "balance" || s.billingModel === "hybrid" || isBalanceFirst(s);
      }),
    [displayedSnapshots, filter],
  );

  // Portfolio & Aggregate calculation (uses all subscription snapshots visible or configured)
  const portfolio = React.useMemo(() => {
    const subscriptionSnapshots = displayedSnapshots.filter(
      (s) => s.billingModel === "subscription" || (s.windows.length > 0 && !isBalanceFirst(s)),
    );
    const source = subscriptionSnapshots.length > 0 ? subscriptionSnapshots : snapshots;
    return createDefaultPortfolio(source, {
      horizon,
      weightMode,
      overrides: Object.entries(billingDays).map(([providerId, billingDay]) => ({
        providerId,
        billingDay,
      })),
    });
  }, [displayedSnapshots, snapshots, horizon, weightMode, billingDays]);

  const aggregate = React.useMemo(
    () => aggregateQuota(snapshots, portfolio, now),
    [snapshots, portfolio, now],
  );

  const upcomingResets = React.useMemo(
    () =>
      displayedSnapshots
        .flatMap((s) =>
          s.windows.map((w) => {
            const resetDate = w.resetAt ? new Date(w.resetAt) : null;
            const resetMs = resetDate ? resetDate.getTime() - now.getTime() : null;
            return {
              provider: s.provider,
              windowId: w.windowId,
              scopeLabel: w.scopeLabel,
              remainingPercent: w.remainingPercent,
              resetDate,
              resetMs,
            };
          }),
        )
        .filter((w) => w.resetDate !== null && (w.resetMs ?? 0) > 0)
        .sort((a, b) => (a.resetMs ?? 0) - (b.resetMs ?? 0)),
    [displayedSnapshots, now],
  );

  const selectedSpendingSummary = agentUsage?.periods[spendingPeriod];
  const spendingTotals = selectedSpendingSummary?.totals;
  const spendingProviders = selectedSpendingSummary?.providers ?? [];
  const spendingTokens = computeTokensTotal(spendingTotals?.tokens);
  const spendingCompactTokens = formatCompactTokens(spendingTokens);
  const spendingCacheHitPercent = computeCacheHitPercent(spendingTotals?.tokens);
  const monthlySubscriptionSpend = React.useMemo(
    () => computeSubscriptionMonthlySpend(snapshots),
    [snapshots],
  );
  const spendingRoi = computeRoiMultiplier(
    spendingTotals?.estimatedUsd,
    monthlySubscriptionSpend,
    spendingPeriod,
  );

  return (
    <div className="flex flex-col space-y-4">
      <CreditsSection />
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-[20px] leading-[26px] font-semibold tracking-[-0.02em] text-[var(--app-text)]">
            {t("ui.overview_0efc2e", "Overview")}
          </h1>
          <span className="text-xs text-[var(--app-text-tertiary)] tabular-nums">
            ·{" "}
            {now.toLocaleTimeString(isZh ? "zh-CN" : "en-US", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Filter segmented pill */}
          <div className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-xs">
            {(
              [
                { id: "all", label: `${isZh ? "全部" : "All"} (${displayedSnapshots.length})` },
                { id: "subscription", label: isZh ? "订阅" : "Quota" },
                { id: "balance", label: isZh ? "余额" : "Wallets" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={cn(
                  "rounded-[7px] px-2.5 py-1 transition-colors cursor-pointer",
                  filter === item.id
                    ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Per-Account / Pool segmented toggle */}
          <div className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-xs">
            {(
              [
                { id: "pool", label: t("ui.pool_778627", "Pool") },
                { id: "account", label: isZh ? "分账号" : "Per-Account" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={groupMode === item.id}
                onClick={() => handleGroupModeChange(item.id)}
                className={cn(
                  "rounded-[7px] px-2.5 py-1 transition-colors cursor-pointer",
                  groupMode === item.id
                    ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Single / Multi-window segmented toggle */}
          <div className="inline-flex rounded-[9px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-xs">
            {(
              [
                { id: "single", label: isZh ? "单窗口" : "Single" },
                { id: "multi", label: isZh ? "多窗口" : "Multi" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={cardView === item.id}
                onClick={() => setCardView(item.id)}
                className={cn(
                  "rounded-[7px] px-2.5 py-1 transition-colors cursor-pointer",
                  cardView === item.id
                    ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                    : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowCustomizeModal(true)}
            className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--app-border-strong)] bg-transparent px-2.5 py-1 text-xs text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{isZh ? "自定义" : "Customize"}</span>
          </button>
        </div>
      </div>

      {/* Honest diagnostic banner if live probe failed (D5) */}
      {statusError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-[var(--warn)]"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{statusError}</span>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="rounded-md border border-amber-500/40 px-2.5 py-1 font-medium hover:bg-amber-500/15 cursor-pointer"
            >
              {isZh ? "重试" : "Retry"}
            </button>
          )}
        </div>
      )}

      {snapshots.length === 0 && isRefreshing ? (
        <Card
          role="status"
          aria-live="polite"
          className="border-[var(--app-border-strong)] bg-[var(--app-surface)]"
        >
          <CardContent className="flex items-center gap-4 p-5">
            <Loader size="sm" variant="emerald" title="" subtitle="" className="shrink-0 p-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--app-text)]">
                {isZh
                  ? "正在连接本地 AI 配额服务商..."
                  : "Connecting to local AI quota providers..."}
              </div>
              <p className="mt-1 text-xs text-[var(--app-text-muted)]">
                {t("ui.querying_live_telemetry_from_antigravity_76541a", "Querying live telemetry from Antigravity, Claude Code, and Codex in the background.")}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* (1) Top Aggregate Card with White Pace Bar & Hover Breakdown */}
          <AggregateBar
            aggregate={aggregate}
            now={now}
            horizon={horizon}
            weightMode={weightMode}
            onHorizonChange={handleHorizonChange}
            onWeightModeChange={handleWeightModeChange}
            onConnectProviders={onNavigateConnections}
            onSelectProvider={onSelectProvider}
          />

          {/* (2) Provider Cards Grid (Per-Account or Multi-Account Provider Pool, >= 300px) */}
          {filteredSnapshots.length === 0 ? (
            <div className="rounded-[14px] border border-[var(--app-border)] bg-[var(--app-surface)] p-8 text-center">
              <p className="text-sm text-[var(--app-text-muted)]">
                {isZh
                  ? "没有匹配当前筛选条件的已连接订阅或钱包。"
                  : "No active providers matching the current filter."}
              </p>
              <p className="mt-1 text-xs text-[var(--app-text-tertiary)]">
                {t("ui.click_customize_above_to_toggle_visibili_fc9259", "Click Customize above to toggle visibility, or connect credentials in Connections / Settings.")}
              </p>
            </div>
          ) : (
        <section
          aria-label={isZh ? "订阅与余额" : "Providers"}
          className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]"
        >
          {(() => {
            const renderSnapshotCard = (snapshot: QuotaSnapshot, idx: number) => {
              const providerId = snapshot.provider;
              const snapKey = snapshot.accountId
                ? `${providerId}:${snapshot.accountId}`
                : providerId;
              const accountSuffix = snapshot.accountLabel ?? snapshot.accountId;
              const meta = getProviderMeta(providerId);
              const brandColor = getProviderBrandColor(providerId, resolvedTheme, idx);
              const sortedWindows = sortWindowsForDisplay(snapshot.windows);
              const hasBalance = Boolean(snapshot.balance && snapshot.balance.balances.length > 0);
              const isBalancePriority = isBalanceFirst(snapshot);

              // Signed-out / empty state card (E2/E3)
              if (
                snapshot.errorCode === "SCOPE_USAGE_READ_REQUIRED" ||
                (!hasBalance && sortedWindows.length === 0)
              ) {
                return (
                  <Card
                    key={snapKey}
                    onClick={() => onSelectProvider?.(providerId)}
                    className="cursor-pointer transition-colors hover:border-[var(--app-border-strong)]"
                  >
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border border-[var(--app-border)] bg-[var(--app-raised)]">
                          <ProviderIcon provider={providerId} size={15} />
                        </span>
                        <div className="min-w-0 truncate text-sm font-semibold">
                          {meta.shortName}
                          {accountSuffix ? ` · ${accountSuffix}` : ""}{" "}
                          <span className="font-normal text-[var(--app-text-tertiary)]">
                            · {snapshot.source}
                          </span>
                        </div>
                        <span
                          className="ml-auto h-2 w-2 shrink-0 rounded-full bg-[var(--app-text-tertiary)]"
                          title={snapshot.status}
                        />
                      </div>
                      <div className="mt-3 text-xs text-[var(--app-text-muted)]">
                        {snapshot.errorCode === "SCOPE_USAGE_READ_REQUIRED"
                          ? isZh
                            ? "需要 api.usage.read 权限以读取账单"
                            : "Requires api.usage.read scope for billing"
                          : isZh
                            ? `未登录或无可用读数 (${snapshot.errorCode ?? snapshot.status})`
                            : `Unavailable (${snapshot.errorCode ?? snapshot.status})`}
                      </div>
                      <div className="kuota-hatch mt-2.5 h-1.5 rounded-full bg-[var(--app-track)]" />
                      <div className="mt-3 flex items-center justify-between border-t border-[var(--app-border)] pt-2.5 text-[11px] text-[var(--app-text-tertiary)]">
                        <span>{isZh ? "未计入综合" : "Excluded from aggregate"}</span>
                        <span className="rounded-[8px] border border-[var(--app-border-strong)] bg-[var(--app-raised)] px-2 py-0.5 text-[var(--app-text)]">
                          {isZh ? "去连接" : "Connect"}
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                );
              }

              // Pure Balance Provider (E21)
              if (isBalancePriority && hasBalance && snapshot.balance) {
                const sortedBalances = [...snapshot.balance.balances].sort((a, b) => {
                  if (a.totalBalance > 0 && b.totalBalance <= 0) return -1;
                  if (b.totalBalance > 0 && a.totalBalance <= 0) return 1;
                  return Math.abs(b.totalBalance) - Math.abs(a.totalBalance);
                });
                const primaryBalance = sortedBalances[0];
                const hasFunded = sortedBalances.some(
                  (b) => b.totalBalance > (b.currency === "CNY" ? 7 : 1),
                );

                return (
                  <Card
                    key={snapKey}
                    onClick={() => onSelectProvider?.(providerId)}
                    className="cursor-pointer transition-colors hover:border-[var(--app-border-strong)]"
                  >
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border border-[var(--app-border)] bg-[var(--app-raised)]">
                          <ProviderIcon provider={providerId} size={15} />
                        </span>
                        <div className="min-w-0 truncate text-sm font-semibold">
                          {meta.shortName}
                          {accountSuffix ? ` · ${accountSuffix}` : ""}{" "}
                          <span className="font-normal text-[var(--app-text-tertiary)]">
                            · {isZh ? "余额" : "Wallet"}
                          </span>
                        </div>
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                          style={{
                            color: brandColor,
                            backgroundColor: `color-mix(in srgb, ${brandColor} 16%, transparent)`,
                          }}
                        >
                          {meta.defaultPlan}
                        </span>
                        <span
                          className={cn(
                            "ml-auto h-2 w-2 shrink-0 rounded-full",
                            hasFunded ? "bg-[var(--ok)]" : "bg-[var(--warn)]",
                          )}
                        />
                      </div>

                      <div className="mt-3 flex items-baseline justify-between gap-2 tabular-nums">
                        <span className="text-2xl font-bold tracking-tight">
                          {primaryBalance?.usage != null && primaryBalance.totalBalance === 0
                            ? `$${primaryBalance.usage.toFixed(2)}`
                            : formatCurrencyAmount(
                                primaryBalance?.totalBalance,
                                primaryBalance?.currency,
                              )}
                        </span>
                        <span className="text-[11px] text-[var(--app-text-tertiary)]">
                          {primaryBalance?.currency ?? "USD"} ·{" "}
                          {hasFunded ? (isZh ? "可用" : "Funded") : isZh ? "余额偏低" : "Low"}
                        </span>
                      </div>

                      <div className="mt-2.5 space-y-1 rounded-[9px] border border-[var(--app-border)] bg-[var(--app-raised)] px-2.5 py-2 text-[11px] tabular-nums">
                        {sortedBalances.map((b) => (
                          <div key={b.currency} className="flex items-center justify-between">
                            <span className="text-[var(--app-text-muted)]">{b.currency}</span>
                            <span className="font-semibold text-[var(--app-text)]">
                              {formatCurrencyAmount(b.totalBalance, b.currency)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-[var(--app-border)] pt-2.5 text-[11px] text-[var(--app-text-tertiary)]">
                        <span>
                          {formatRelativeAge(now.getTime() - Date.parse(snapshot.fetchedAt), lang)}
                        </span>
                        <span>{isZh ? "纯余额（不进综合）" : "Pay-as-you-go"}</span>
                      </div>
                    </CardContent>
                  </Card>
                );
              }

              // Subscription & Hybrid Cards
              const picked = selectPortfolioWindow(snapshot, horizon);
              const mainWindow =
                picked.kind === "window"
                  ? picked.window
                  : picked.kind === "composite_family"
                    ? picked.windows[0]!
                    : sortedWindows[0]!;
              const otherWindows = sortedWindows.filter((w) => w.windowId !== mainWindow?.windowId);
              const memberBillingDay = billingDays[providerId] ?? null;
              const mainPace = mainWindow
                ? computeWindowPaceForView(mainWindow, snapshot, now, memberBillingDay)
                : null;

              const isNAInSession =
                horizon === "session" &&
                selectPortfolioWindow(snapshot, "session").kind === "not_applicable";

              const dotColor =
                mainPace?.freshness === "aging"
                  ? "bg-[var(--warn)]"
                  : mainPace?.status === "exhausted"
                    ? "bg-[var(--danger)]"
                    : "bg-[var(--ok)]";

              const weeklyEq =
                mainWindow &&
                mainPace?.windowSeconds &&
                mainPace.windowSeconds > 8 * 86_400 &&
                mainPace.elapsedFraction !== null
                  ? computeWeeklyEquivalent(
                      mainPace.used,
                      mainPace.elapsedFraction,
                      mainPace.windowSeconds,
                    )
                  : null;

              const renderWindowRow = (
                w: QuotaWindow,
                p: WindowPaceResult | null,
                minor: boolean,
              ) => {
                const resetMs = w.resetAt ? Date.parse(w.resetAt) - now.getTime() : null;
                const remStr =
                  p === null
                    ? "—"
                    : `${p.freshness === "aging" ? "≤" : ""}${formatFractionPercent(p.remaining)}%`;
                const numCls =
                  p?.status === "exhausted" || p?.status === "too_fast"
                    ? "text-[var(--danger)]"
                    : p?.status === "fast"
                      ? "text-[var(--warn)]"
                      : "text-[var(--app-text)]";

                return (
                  <div
                    key={w.windowId}
                    className={minor ? "mt-2.5" : "mt-3"}
                    title={formatPaceTooltip(w, p, lang)}
                  >
                    <div
                      className={cn(
                        "flex items-baseline gap-2 tabular-nums",
                        minor ? "mb-1" : "mb-1.5",
                      )}
                    >
                      <span
                        className={cn(
                          minor
                            ? "text-xs font-medium text-[var(--app-text-muted)]"
                            : "text-[13px] font-semibold text-[var(--app-text)]",
                        )}
                      >
                        {localizeWindowLabel(formatWindowLabel(w.windowId, w.scopeLabel), t)}
                      </span>
                      <span className="text-xs text-[var(--app-text-tertiary)]">
                        {p?.status === "idle"
                          ? isZh
                            ? "未开始"
                            : "Not started"
                          : w.resetAt
                            ? `⟳ ${formatRemainingDuration(resetMs)}${w.resetInferred ? (isZh ? " 推" : " est.") : ""}`
                            : memberBillingDay != null && w.cadence === "monthly"
                              ? `⟳ ${formatRemainingDuration(
                                  Date.parse(
                                    resolveMonthlyBillingWindow(memberBillingDay, now)?.resetAt ??
                                      "",
                                  ) - now.getTime(),
                                )}`
                              : isZh
                                ? "无重置时间"
                                : "No reset time"}
                      </span>
                      <span
                        className={cn(
                          "ml-auto font-semibold",
                          minor ? "text-xs" : "text-[15px]",
                          numCls,
                        )}
                      >
                        {remStr} {isZh ? "剩余" : "left"}
                      </span>
                    </div>
                    <PacedProgress
                      remainingPercent={p ? p.remaining * 100 : w.remainingPercent}
                      idealRemainingPercent={p?.idealRemainingPercent ?? null}
                      quality={p?.quality ?? "inferred"}
                      freshness={p?.freshness ?? "fresh"}
                      notStarted={p?.status === "idle"}
                      fillColor={brandColor}
                      heightClass={minor ? "h-[3px]" : "h-[6px]"}
                      showLegend={false}
                      lang={lang}
                    />
                  </div>
                );
              };

              const ageMs = Math.max(0, now.getTime() - Date.parse(snapshot.fetchedAt));
              const hasCreditsTag =
                Boolean(snapshot.credits?.hasCredits) || Boolean(snapshot.resetCredits);

              return (
                <Card
                  key={snapKey}
                  onClick={() => onSelectProvider?.(providerId)}
                  className="cursor-pointer transition-colors hover:border-[var(--app-border-strong)]"
                >
                  <CardContent className="p-4">
                    {/* Card Header */}
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border border-[var(--app-border)] bg-[var(--app-raised)]">
                        <ProviderIcon provider={providerId} size={15} />
                      </span>
                      <div className="min-w-0 truncate text-sm font-semibold text-[var(--app-text)]">
                        {meta.shortName}
                        {accountSuffix ? ` · ${accountSuffix}` : ""}{" "}
                        <span className="font-normal text-[var(--app-text-tertiary)]">
                          · {snapshot.source}
                        </span>
                      </div>
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          color: brandColor,
                          backgroundColor: `color-mix(in srgb, ${brandColor} 16%, transparent)`,
                        }}
                      >
                        {snapshot.planType || meta.defaultPlan}
                      </span>
                      {hasCreditsTag && (
                        <span className="shrink-0 rounded-full border border-[var(--app-border-strong)] bg-[var(--app-raised)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--app-text-muted)]">
                          {t("ui.credits", "+credits")}
                        </span>
                      )}
                      <span
                        className={cn("ml-auto h-2 w-2 shrink-0 rounded-full", dotColor)}
                        title={
                          mainPace?.freshness === "aging"
                            ? isZh
                              ? "读数稍旧"
                              : "Aging reading"
                            : isZh
                              ? "实时"
                              : "Live"
                        }
                      />
                    </div>

                    {/* Primary Window */}
                    {mainWindow && renderWindowRow(mainWindow, mainPace, false)}

                    {/* Read-only Weekly Equivalent for Monthly Plans (§4.4) */}
                    {weeklyEq && (
                      <div className="mt-2 text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
                        {isZh
                          ? `折合成周：已用 ≈${weeklyEq.usedWeeks.toFixed(1)} 周的量 · 时间过了 ${weeklyEq.elapsedWeeks.toFixed(1)} 周（一个周期 ${weeklyEq.cycleWeeks.toFixed(1)} 周）`
                          : `Weekly eq: ≈${weeklyEq.usedWeeks.toFixed(1)}w used · ${weeklyEq.elapsedWeeks.toFixed(1)}w elapsed (${weeklyEq.cycleWeeks.toFixed(1)}w cycle)`}
                      </div>
                    )}

                    {/* Monthly Billing Day Prompt (E20) when resetAt is missing */}
                    {mainWindow &&
                      mainWindow.cadence === "monthly" &&
                      !mainWindow.resetAt &&
                      memberBillingDay == null && (
                        <div
                          className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--app-border)] bg-[var(--app-raised)] px-2.5 py-1.5 text-[11px]"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="text-[var(--app-text-muted)]">
                            {isZh ? "填写账单日以显示节奏：" : "Billing day for pace:"}
                          </span>
                          <select
                            aria-label={`${meta.shortName} billing day`}
                            defaultValue=""
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              if (val >= 1 && val <= 31) handleBillingDayChange(providerId, val);
                            }}
                            className="rounded border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-1.5 py-0.5 text-[11px] text-[var(--app-text)]"
                          >
                            <option value="">{isZh ? "选择日期" : "Day"}</option>
                            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                    {/* Pace Status + Linear Extrapolation Forecast */}
                    {mainWindow && mainPace && (
                      <div className="mt-2 text-xs text-[var(--app-text-tertiary)]">
                        <span
                          className={cn(
                            "font-semibold",
                            mainPace.status === "exhausted" || mainPace.status === "too_fast"
                              ? "text-[var(--danger)]"
                              : mainPace.status === "fast"
                                ? "text-[var(--warn)]"
                                : "text-[var(--app-text-muted)]",
                          )}
                        >
                          {formatPaceStatusLabel(mainPace.status, lang)}
                          {mainPace.delta !== null &&
                          mainPace.status !== "just_reset" &&
                          mainPace.status !== "idle" &&
                          mainPace.status !== "exhausted"
                            ? ` (${formatPaceDeltaLabel(mainPace.delta, lang)})`
                            : ""}
                        </span>{" "}
                        · {formatLinearForecast(mainWindow, mainPace, now, lang)}
                      </div>
                    )}

                    {/* Multi-window sub-rows */}
                    {cardView === "multi" &&
                      otherWindows.map((w) =>
                        renderWindowRow(
                          w,
                          computeWindowPaceForView(w, snapshot, now, memberBillingDay),
                          true,
                        ),
                      )}

                    {/* Credits & Rate-Limit Resets */}
                    {(snapshot.credits?.hasCredits || snapshot.resetCredits) && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--app-border)] bg-[var(--app-raised)] px-2.5 py-2 text-[11px] tabular-nums"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          {snapshot.credits?.hasCredits && (
                            <span className="font-medium text-[var(--app-text)]">
                              {snapshot.credits.unlimited
                                ? isZh
                                  ? "无限额度"
                                  : "Unlimited credits"
                                : isZh
                                  ? `${snapshot.credits.balance.toLocaleString()} credits 可用`
                                  : `${snapshot.credits.balance.toLocaleString()} credits available`}
                            </span>
                          )}
                          {snapshot.resetCredits && (
                            <span className="text-[var(--app-text-muted)]">
                              {isZh
                                ? `${snapshot.resetCredits.availableCount} 次限额重置可用`
                                : `${snapshot.resetCredits.availableCount} rate-limit resets available`}
                            </span>
                          )}
                          {resetFeedback[snapKey] && (
                            <span
                              className={cn(
                                "text-[10px] font-medium",
                                resetFeedback[snapKey]!.ok
                                  ? "text-[var(--ok)]"
                                  : "text-[var(--warn)]",
                              )}
                            >
                              {resetFeedback[snapKey]!.message}
                            </span>
                          )}
                        </div>
                        {snapshot.resetCredits && snapshot.resetCredits.availableCount > 0 && (
                          <button
                            type="button"
                            disabled={resettingKey === snapKey}
                            onClick={(e) => void handleConsumeResetCredit(e, snapshot, snapKey)}
                            className="shrink-0 rounded-[7px] border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-2 py-1 text-[11px] font-medium text-[var(--app-text)] hover:bg-[var(--app-accent-soft)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {resettingKey === snapKey
                              ? isZh
                                ? "重置中..."
                                : "Resetting..."
                              : isZh
                                ? "重置限额"
                                : "Reset Limit"}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Card Footer */}
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--app-border)] pt-2.5 text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
                      <span className="truncate">
                        {formatRelativeAge(ageMs, lang)}
                        {mainPace?.freshness === "aging"
                          ? isZh
                            ? " · 旧读数是剩余的上界"
                            : " · Upper bound (aging)"
                          : ""}
                        {isNAInSession
                          ? isZh
                            ? " · 没有 5h 限制，不计入会话综合"
                            : " · No 5h limit"
                          : ""}
                      </span>
                      <span className="shrink-0">
                        {cardView === "multi"
                          ? isZh
                            ? `${sortedWindows.length} 个窗口`
                            : `${sortedWindows.length} windows`
                          : otherWindows.length > 0
                            ? isZh
                              ? `另有 ${otherWindows.length} 个窗口`
                              : `+${otherWindows.length} more`
                            : ""}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              );
            };

            if (groupMode === "account") {
              return filteredSnapshots.map((snap, idx) => renderSnapshotCard(snap, idx));
            }

            // Pool mode: group providers having >1 configured account into a Provider Pool card
            const groups = new Map<string, QuotaSnapshot[]>();
            for (const snap of filteredSnapshots) {
              const list = groups.get(snap.provider) ?? [];
              list.push(snap);
              groups.set(snap.provider, list);
            }

            return Array.from(groups.entries()).map(([providerId, groupSnaps], idx) => {
              if (groupSnaps.length === 1) {
                return renderSnapshotCard(groupSnaps[0]!, idx);
              }
              const meta = getProviderMeta(providerId);
              const brandColor = getProviderBrandColor(providerId, resolvedTheme, idx);
              const poolAgg = aggregateProviderPool(groupSnaps, providerId, portfolio, now);
              const statusColor =
                poolAgg.status === "exhausted" || poolAgg.status === "too_fast"
                  ? "text-[var(--danger)]"
                  : poolAgg.status === "fast"
                    ? "text-[var(--warn)]"
                    : "text-[var(--app-text)]";

              return (
                <Card
                  key={`pool:${providerId}`}
                  onClick={() => handleGroupModeChange("account")}
                  className="cursor-pointer transition-colors hover:border-[var(--app-border-strong)]"
                >
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border border-[var(--app-border)] bg-[var(--app-raised)]">
                        <ProviderIcon provider={providerId} size={15} />
                      </span>
                      <div className="min-w-0 truncate text-sm font-semibold text-[var(--app-text)]">
                        {meta.shortName}{" "}
                        <span className="font-normal text-[var(--app-text-tertiary)]">
                          {t("ui.pool_4e09f4", "· Pool (")}{groupSnaps.length} {isZh ? "账号" : "accounts"})
                        </span>
                      </div>
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          color: brandColor,
                          backgroundColor: `color-mix(in srgb, ${brandColor} 16%, transparent)`,
                        }}
                      >
                        {weightMode === "price"
                          ? isZh
                            ? "按月费"
                            : "Weighted"
                          : isZh
                            ? "等权"
                            : "Equal"}
                      </span>
                      <span
                        className={cn(
                          "ml-auto h-2 w-2 shrink-0 rounded-full",
                          poolAgg.status === "exhausted" || poolAgg.status === "too_fast"
                            ? "bg-[var(--danger)]"
                            : poolAgg.status === "fast"
                              ? "bg-[var(--warn)]"
                              : "bg-[var(--ok)]",
                        )}
                      />
                    </div>

                    <div className="mt-3">
                      <div className="mb-1.5 flex items-baseline gap-2 tabular-nums">
                        <span className="text-[13px] font-semibold text-[var(--app-text)]">
                          {t("ui.pooled_quota_2b5188", "Pooled Quota")}
                        </span>
                        <span className="text-xs text-[var(--app-text-tertiary)]">
                          {isZh
                            ? `匀速应剩 ${formatFractionPercent(poolAgg.expectedRemaining)}%`
                            : `Ideal ${formatFractionPercent(poolAgg.expectedRemaining)}%`}
                        </span>
                        <span className={cn("ml-auto text-[15px] font-semibold", statusColor)}>
                          {poolAgg.status === "insufficient"
                            ? "—"
                            : `${formatFractionPercent(poolAgg.remaining)}% ${isZh ? "剩余" : "left"}`}
                        </span>
                      </div>
                      <PacedProgress
                        remainingPercent={
                          poolAgg.status === "insufficient" ? null : poolAgg.remaining * 100
                        }
                        idealRemainingPercent={
                          poolAgg.status === "insufficient" ? null : poolAgg.expectedRemaining * 100
                        }
                        quality="exact"
                        freshness={poolAgg.approximate ? "aging" : "fresh"}
                        fillColor={brandColor}
                        heightClass="h-[6px]"
                        showLegend={false}
                        lang={lang}
                      />
                    </div>

                    {poolAgg.worst && (
                      <div className="mt-2 text-[11px] text-[var(--warn)] tabular-nums">
                        {isZh ? "最先告警：" : "Attention: "}
                        <strong>
                          {poolAgg.worst.accountLabel ?? poolAgg.worst.accountId ?? meta.shortName}
                        </strong>{" "}
                        ·{" "}
                        {poolAgg.worst.kind === "exhausted"
                          ? isZh
                            ? `已耗尽（${formatRemainingDuration(poolAgg.worst.resetsAt - now.getTime())} 后恢复）`
                            : `Exhausted (resets in ${formatRemainingDuration(poolAgg.worst.resetsAt - now.getTime())})`
                          : isZh
                            ? `超前 ${Math.round(poolAgg.worst.delta * 100)} 点`
                            : `Too fast +${Math.round(poolAgg.worst.delta * 100)} pts`}
                      </div>
                    )}

                    <div className="mt-3 space-y-2 border-t border-[var(--app-border)] pt-2.5">
                      {groupSnaps.map((accSnap) => {
                        const accPicked = selectPortfolioWindow(accSnap, horizon);
                        const accWin =
                          accPicked.kind === "window"
                            ? accPicked.window
                            : accPicked.kind === "composite_family"
                              ? accPicked.windows[0]
                              : accSnap.windows[0];
                        const accPace = accWin
                          ? computeWindowPaceForView(accWin, accSnap, now, billingDays[providerId])
                          : null;
                        const label = accSnap.accountLabel ?? accSnap.accountId ?? "Default";
                        return (
                          <div
                            key={`${accSnap.provider}:${accSnap.accountId ?? "default"}`}
                            className="space-y-1 text-xs tabular-nums"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-[var(--app-text-muted)]">
                                {label}
                                <span className="ml-1.5 text-[10px] text-[var(--app-text-tertiary)]">
                                  {accSnap.planType || meta.defaultPlan}
                                  {accWin?.resetAt
                                    ? ` · ⟳ ${formatRemainingDuration(Date.parse(accWin.resetAt) - now.getTime())}`
                                    : ""}
                                </span>
                              </span>
                              <span className="shrink-0 font-semibold text-[var(--app-text)]">
                                {accPace
                                  ? `${formatFractionPercent(accPace.remaining)}%`
                                  : accWin?.remainingPercent != null
                                    ? `${accWin.remainingPercent}%`
                                    : "—"}
                              </span>
                            </div>
                            {accWin && (
                              <PacedProgress
                                remainingPercent={
                                  accPace ? accPace.remaining * 100 : accWin.remainingPercent
                                }
                                idealRemainingPercent={accPace?.idealRemainingPercent ?? null}
                                quality={accPace?.quality ?? "inferred"}
                                freshness={accPace?.freshness ?? "fresh"}
                                notStarted={accPace?.status === "idle"}
                                fillColor={brandColor}
                                heightClass="h-[3px]"
                                showLegend={false}
                                lang={lang}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-[var(--app-border)] pt-2 text-[11px] text-[var(--app-text-tertiary)]">
                      <span>{formatPaceStatusLabel(poolAgg.status, lang)}</span>
                      <span>{isZh ? "点击拆分为单账号" : "Click for per-account view"}</span>
                    </div>
                  </CardContent>
                </Card>
              );
            });
          })()}
        </section>
          )}
        </>
      )}

      {/* (3) Spending + Now (matches 02-kuota-standalone-concept.html) */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs">
              <CircleDollarSign className="h-4 w-4 text-[var(--app-text-muted)]" />
              <span className="font-semibold text-[var(--app-text)]">{t("ui.spending", "Spending")}</span>
              <div
                role="group"
                aria-label={isZh ? "消费统计周期" : "Spending period"}
                className="ml-auto inline-flex rounded-[8px] border border-[var(--app-border)] bg-[var(--app-track)] p-0.5 text-[11px]"
              >
                {(
                  [
                    { id: "today", label: "1d" },
                    { id: "week", label: "7d" },
                    { id: "month", label: "30d" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={spendingPeriod === item.id}
                    onClick={() => setSpendingPeriod(item.id)}
                    className={cn(
                      "rounded-[6px] px-2 py-0.5 transition-colors cursor-pointer",
                      spendingPeriod === item.id
                        ? "bg-[var(--app-surface)] text-[var(--app-text)] shadow-[0_0_0_1px_var(--app-border-strong)] font-medium"
                        : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-baseline gap-2">
              <div
                className="text-[28px] leading-[32px] font-semibold tracking-[-0.02em] tabular-nums"
                title={
                  spendingTotals?.estimatedUsd != null
                    ? `$${spendingTotals.estimatedUsd.toFixed(2)}`
                    : undefined
                }
              >
                {spendingTotals?.estimatedUsd != null
                  ? `≥ ${formatCompactUsd(spendingTotals.estimatedUsd)}`
                  : "—"}
                <small className="ml-1.5 text-xs font-normal tracking-normal text-[var(--app-text-tertiary)]">
                  {isZh ? "API 等价" : "API value"}
                </small>
              </div>
              {spendingRoi !== null && (
                <Badge
                  variant="success"
                  className="ml-auto tabular-nums"
                  title={
                    monthlySubscriptionSpend !== null
                      ? `Estimated API value divided by prorated $${monthlySubscriptionSpend.toFixed(0)}/mo subscription spend`
                      : undefined
                  }
                >
                  {spendingRoi}×
                </Badge>
              )}
            </div>
            {agentUsage ? (
              <>
                <div className="mt-2.5 flex h-1.5 gap-1">
                  {spendingProviders.length > 0 ? (
                    spendingProviders.map((p, i) => (
                      <div
                        key={p.id}
                        className="rounded-full"
                        style={{
                          flex: Math.max(2, p.sharePercent),
                          backgroundColor: getProviderBrandColor(p.name, resolvedTheme, i),
                        }}
                      />
                    ))
                  ) : (
                    <div className="flex-1 rounded-full bg-[var(--app-track)]" />
                  )}
                </div>
                <div
                  className="mt-2 text-xs text-[var(--app-text-muted)] tabular-nums"
                  title={`${spendingTokens.toLocaleString()} tokens`}
                >
                  {spendingCompactTokens} {t("ui.tokens_453977", "tokens ·")} {spendingCacheHitPercent}%{" "}
                  {isZh ? "来自缓存" : "from cache"}
                </div>
              </>
            ) : (
              <div className="mt-2 text-xs text-[var(--app-text-tertiary)]">
                {t("ui.enable_local_agent_tracking_in_usage_to__e5f3f4", "Enable local agent tracking in Usage to see API-equivalent token spend.")}
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-[var(--app-text-tertiary)]">
              {isZh
                ? "本地日志估算，不上传。订阅用户的实际花费为固定月费。"
                : "Estimated from local logs; subscription billing remains flat-rate."}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="mb-1 flex items-center gap-2 text-xs">
              <Activity className="h-4 w-4 text-[var(--q-claude)]" />
              <span className="font-semibold text-[var(--app-text)]">{t("ui.now_e3b820", "Now")}</span>
              {agentUsage && agentUsage.live.length > 0 && (
                <span className="ml-auto h-2 w-2 rounded-full bg-[var(--q-claude)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--q-claude)_25%,transparent)]" />
              )}
            </div>
            {agentUsage && agentUsage.live.length > 0 ? (
              <div className="divide-y divide-[var(--app-border)]">
                {agentUsage.live.slice(0, 4).map((session, i) => {
                  const color = getProviderBrandColor(session.provider, resolvedTheme, i);
                  const tok =
                    session.tokens.input +
                    session.tokens.cacheRead +
                    session.tokens.cacheWrite +
                    session.tokens.output;
                  return (
                    <div
                      key={`${session.provider}:${session.id}`}
                      className="flex items-center gap-2.5 py-2 text-xs"
                    >
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-[var(--app-border)] bg-[var(--app-raised)]">
                        <ProviderIcon provider={session.provider} size={13} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-[var(--app-text)]">
                          {session.project || session.provider}
                        </div>
                        <div className="truncate text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
                          {session.model} · {tok.toLocaleString()} {t("ui.tokens", "tokens")}
                          {session.estimatedUsd != null
                            ? ` · $${session.estimatedUsd.toFixed(2)}`
                            : ""}
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold tabular-nums" style={{ color }}>
                        {formatElapsedCompact(session.startedAt, now)}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-5 text-xs text-[var(--app-text-tertiary)]">
                {t("ui.no_active_local_agent_sessions_right_now_758e59", "No active local agent sessions right now.")}
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* (4) Upcoming Cycle Resets */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-sm font-semibold">
              {isZh ? "即将重置的周期" : "Upcoming Cycle Resets"}
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              {isZh
                ? "按时间顺序排列的所有已验证窗口重置计划。"
                : "Dynamic reset schedule sorted chronologically across verified windows."}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {onViewHistory && (
              <button
                type="button"
                onClick={onViewHistory}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--app-accent)] hover:opacity-80 cursor-pointer"
              >
                <span>{isZh ? "完整历史" : "History"}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
            <Badge
              variant="outline"
              className="border-[var(--app-border-strong)] bg-[var(--app-raised)] text-[10px] text-[var(--app-text-muted)]"
            >
              {upcomingResets.length} {isZh ? "项" : "Scheduled"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          {upcomingResets.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--app-text-tertiary)]">
              <Clock className="mx-auto mb-1.5 h-4 w-4 opacity-50" />
              {isZh
                ? "当前没有检测到带重置时间的活跃周期窗口。"
                : "No active reset windows detected."}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--app-border)] text-[11px] font-semibold text-[var(--app-text-tertiary)]">
                    <th className="pb-2">{isZh ? "服务商" : "Provider"}</th>
                    <th className="pb-2">{isZh ? "窗口" : "Window"}</th>
                    <th className="pb-2">{isZh ? "剩余" : "Remaining"}</th>
                    <th className="pb-2">{isZh ? "倒计时" : "Reset In"}</th>
                    <th className="pb-2">{isZh ? "精确时刻" : "Timestamp"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--app-border)]">
                  {upcomingResets.map((reset, idx) => {
                    const meta = getProviderMeta(reset.provider);
                    const isAtRisk =
                      reset.remainingPercent !== null && reset.remainingPercent <= 20;
                    return (
                      <tr
                        key={`${reset.provider}-${reset.windowId}-${idx}`}
                        className="hover:bg-[var(--app-raised)] transition-colors"
                      >
                        <td className="flex items-center gap-2 py-2 font-medium text-[var(--app-text)]">
                          <ProviderIcon provider={reset.provider} size={14} />
                          <span>{meta.shortName}</span>
                        </td>
                        <td className="py-2 font-mono text-[11px] text-[var(--app-text-muted)]">
                          {localizeWindowLabel(formatWindowLabel(reset.windowId, reset.scopeLabel), t)}
                        </td>
                        <td className="py-2">
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold",
                              isAtRisk
                                ? "bg-amber-500/15 text-[var(--warn)] border border-amber-500/30"
                                : "bg-[var(--app-raised)] text-[var(--app-text-muted)] border border-[var(--app-border)]",
                            )}
                          >
                            {reset.remainingPercent !== null
                              ? `${formatFractionPercent(reset.remainingPercent / 100)}%`
                              : "N/A"}
                          </span>
                        </td>
                        <td className="py-2 font-mono text-[11px] font-medium text-[var(--app-text)]">
                          {formatRemainingDuration(reset.resetMs)}
                        </td>
                        <td className="py-2 font-mono text-[11px] text-[var(--app-text-tertiary)]">
                          {reset.resetDate ? formatResetDate(reset.resetDate) : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Customize Providers Modal */}
      {showCustomizeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg space-y-4 rounded-[14px] border border-[var(--app-border-strong)] bg-[var(--app-surface)] p-5 text-[var(--app-text)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--app-border)] pb-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-semibold">
                  <SlidersHorizontal className="h-4 w-4 text-[var(--app-accent)]" />
                  <span>{isZh ? "自定义显示卡片" : "Customize Visible Cards"}</span>
                </h3>
                <p className="mt-0.5 text-xs text-[var(--app-text-muted)]">
                  {t("ui.choose_which_ai_providers_to_display_on__9b491b", "Choose which AI providers to display on your dashboard overview.")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomizeModal(false)}
                className="rounded-md p-1 text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[380px] space-y-2 overflow-y-auto pr-1">
              {PROVIDER_CATALOG.map((p) => {
                const snapshot = snapshots.find((s) => s.provider === p.id);
                const isConfigured = snapshot ? isProviderConfigured(snapshot) : false;
                const isVisible = visibility[p.id] !== undefined ? visibility[p.id]! : isConfigured;
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-[10px] border border-[var(--app-border)] bg-[var(--app-raised)] p-2.5"
                  >
                    <div className="flex items-center gap-3">
                      <div className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] p-1.5">
                        <ProviderIcon provider={p.id} size={16} />
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-medium">
                          <span>{p.name}</span>
                          {isConfigured && (
                            <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 text-[10px] text-[var(--ok)]">
                              {t("ui.active", "Active")}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-[var(--app-text-tertiary)] capitalize">
                          {p.category.replace("_", " ")} · {p.defaultPlan}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Toggle ${p.name} visibility`}
                      onClick={() => handleToggleVisibility(p.id)}
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors",
                        isVisible ? "bg-[var(--ok)]" : "bg-[var(--app-track)]",
                      )}
                    >
                      <span
                        className={cn(
                          "pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
                          isVisible ? "translate-x-4" : "translate-x-0",
                        )}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
