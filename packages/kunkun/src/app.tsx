import * as React from "react";
import { ThemeProvider } from "./lib/theme.js";
import { I18nProvider } from "./lib/i18n.js";
import type {
  AgentUsageSnapshotV1,
  QuotaForecastV1,
  QuotaHistoryEventV1,
  QuotaSnapshot,
} from "@kuota/core";
import { MenuBarPopoverView } from "./components/views/menu-bar-popover-view.js";
import type { HistoryForecastMode, HistoryRange } from "./components/views/history-view.js";
import { createKuotaRouter, KuotaRouterProvider, type KuotaRouterContext } from "./router.js";

export type DashboardRoute =
  | "overview"
  | "history"
  | "detail"
  | "connections"
  | "usage"
  | "durability"
  | "projects"
  | "benchmarks"
  | "data"
  | "alerts"
  | "settings"
  | "island"
  | "popover";

export interface KuotaDashboardProps {
  initialRoute?: DashboardRoute;
  islandMode?: "launcher" | "island";
  snapshots?: readonly QuotaSnapshot[];
  historyEvents?: readonly QuotaHistoryEventV1[];
  events?: readonly QuotaHistoryEventV1[];
  forecasts?: readonly QuotaForecastV1[];
  historyRange?: HistoryRange;
  forecastMode?: HistoryForecastMode;
  onHistoryQueryChange?: (query: {
    range: HistoryRange;
    mode: HistoryForecastMode;
  }) => void | Promise<void>;
  series?: Readonly<Record<string, readonly number[]>>;
  statusError?: string | null;
  now?: Date;
  onRefresh?: () => void | Promise<void>;
  isRefreshing?: boolean;
  agentUsage?: AgentUsageSnapshotV1 | null;
  agentUsageEnabled?: boolean;
  agentUsageError?: string | null;
  onAgentUsageRefresh?: () => void | Promise<void>;
  onAgentUsageEnable?: () => void | Promise<void>;
  onAgentUsageClear?: () => void | Promise<void>;
}

const DEFAULT_SNAPSHOTS: QuotaSnapshot[] = [
  {
    provider: "claude",
    status: "ok",
    fetchedAt: new Date().toISOString(),
    source: "claude-oauth-usage",
    billingModel: "subscription",
    planType: "Max 20x",
    windows: [
      {
        windowId: "weekly.all",
        usedPercent: 55,
        remainingPercent: 45,
        resetAt: new Date(Date.now() + 3.5 * 86_400_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "all",
      },
      {
        windowId: "session.5h",
        usedPercent: 32,
        remainingPercent: 68,
        resetAt: new Date(Date.now() + 2.2 * 3_600_000).toISOString(),
        windowSeconds: 18_000,
        durationSource: "catalog",
        cadence: "session",
        scope: "all",
      },
    ],
    errorCode: null,
  },
  {
    provider: "codex",
    status: "ok",
    fetchedAt: new Date().toISOString(),
    source: "codex-app-server",
    billingModel: "subscription",
    planType: "Pro",
    windows: [
      {
        windowId: "secondary",
        usedPercent: 61,
        remainingPercent: 39,
        resetAt: new Date(Date.now() + 54 * 3_600_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
      {
        windowId: "primary",
        usedPercent: 18,
        remainingPercent: 82,
        resetAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
        windowSeconds: 18_000,
        durationSource: "provider",
        cadence: "session",
        scope: "all",
      },
    ],
    errorCode: null,
  },
  {
    provider: "antigravity",
    status: "ok",
    fetchedAt: new Date().toISOString(),
    source: "agy-cli-print",
    billingModel: "subscription",
    planType: "Ultra",
    windows: [
      {
        windowId: "gemini.weekly",
        usedPercent: 18,
        remainingPercent: 82,
        resetAt: new Date(Date.now() + 122 * 3_600_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "family",
        scopeLabel: "Gemini",
      },
      {
        windowId: "claude-gpt.weekly",
        usedPercent: 32,
        remainingPercent: 68,
        resetAt: new Date(Date.now() + 122 * 3_600_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "family",
        scopeLabel: "Claude + GPT",
      },
    ],
    errorCode: null,
  },
];

function KuotaDashboardInner({
  initialRoute = "overview",
  islandMode = "launcher",
  snapshots = DEFAULT_SNAPSHOTS,
  historyEvents,
  events,
  forecasts = [],
  historyRange,
  forecastMode,
  onHistoryQueryChange,
  series = {},
  statusError = null,
  now = new Date(),
  onRefresh,
  isRefreshing,
  agentUsage = null,
  agentUsageEnabled = false,
  agentUsageError = null,
  onAgentUsageRefresh,
  onAgentUsageEnable,
  onAgentUsageClear,
}: KuotaDashboardProps) {
  const resolvedEvents = events ?? historyEvents ?? [];
  const [selectedProvider, setSelectedProvider] = React.useState<string>("codex");
  const [internalRefreshing, setInternalRefreshing] = React.useState(false);

  const activeRefreshing = isRefreshing ?? internalRefreshing;

  const handleRefresh = React.useCallback(async () => {
    if (activeRefreshing || !onRefresh) return;
    setInternalRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setInternalRefreshing(false);
    }
  }, [activeRefreshing, onRefresh]);

  if (initialRoute === "popover") {
    return (
      <MenuBarPopoverView
        snapshots={snapshots}
        forecasts={forecasts}
        events={resolvedEvents}
        isRefreshing={activeRefreshing}
        onRefresh={handleRefresh}
      />
    );
  }

  const initialPath: string = initialRoute.startsWith("/") ? initialRoute : `/${initialRoute}`;
  const router = React.useMemo(() => createKuotaRouter(initialPath), [initialPath]);

  const routerContext: KuotaRouterContext = React.useMemo(
    () => ({
      snapshots,
      historyEvents: resolvedEvents,
      forecasts,
      historyRange,
      forecastMode,
      onHistoryQueryChange,
      series,
      statusError,
      now,
      isRefreshing: activeRefreshing,
      onRefresh: handleRefresh,
      selectedProvider,
      setSelectedProvider,
      islandMode,
      agentUsage,
      agentUsageEnabled,
      agentUsageError,
      onAgentUsageRefresh,
      onAgentUsageEnable,
      onAgentUsageClear,
    }),
    [
      snapshots,
      resolvedEvents,
      forecasts,
      historyRange,
      forecastMode,
      onHistoryQueryChange,
      series,
      statusError,
      now,
      activeRefreshing,
      handleRefresh,
      selectedProvider,
      islandMode,
      agentUsage,
      agentUsageEnabled,
      agentUsageError,
      onAgentUsageRefresh,
      onAgentUsageEnable,
      onAgentUsageClear,
    ],
  );

  return <KuotaRouterProvider router={router} context={routerContext} />;
}

export function KuotaDashboard(props: KuotaDashboardProps) {
  return (
    <ThemeProvider>
      <I18nProvider>
        <KuotaDashboardInner {...props} />
      </I18nProvider>
    </ThemeProvider>
  );
}
