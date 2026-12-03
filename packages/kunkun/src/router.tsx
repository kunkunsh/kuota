import * as React from "react";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  createHashHistory,
  createMemoryHistory,
  RouterProvider,
  Outlet,
  Link,
  useNavigate,
  useRouterState,
  useRouteContext,
} from "@tanstack/react-router";
import {
  LayoutDashboard,
  LineChart,
  Layers,
  Cable,
  CircleDollarSign,
  FolderGit2,
  Activity,
  Database,
  Bell,
  Settings2,
  AppWindow,
  RefreshCw,
} from "lucide-react";
import type {
  AgentUsageSnapshotV1,
  QuotaForecastV1,
  QuotaHistoryEventV1,
  QuotaSnapshot,
} from "@kuota/core";
import { OverviewView } from "./components/views/overview-view.js";
import {
  HistoryView,
  type HistoryForecastMode,
  type HistoryRange,
} from "./components/views/history-view.js";
import { ProviderDetailView } from "./components/views/provider-detail-view.js";
import { ConnectionsView } from "./components/views/connections-view.js";
import { DurabilityView } from "./components/views/durability-view.js";
import { UsageView } from "./components/views/usage-view.js";
import { ProjectsView } from "./components/views/projects-view.js";
import { BenchmarksView } from "./components/views/benchmarks-view.js";
import { DataSyncView } from "./components/views/data-sync-view.js";
import { AlertsView } from "./components/views/alerts-view.js";
import { SettingsView } from "./components/views/settings-view.js";
import { IslandView } from "./components/views/island-view.js";
import { MenuBarPopoverView } from "./components/views/menu-bar-popover-view.js";
import { Loader } from "./components/kokonutui/loader.js";
import { ThemeToggleButton, useTheme } from "./lib/theme.js";
import { LanguageToggleButton, useI18n } from "./lib/i18n.js";

export type DashboardRoutePath =
  | "/overview"
  | "/history"
  | "/detail"
  | "/connections"
  | "/usage"
  | "/durability"
  | "/projects"
  | "/benchmarks"
  | "/data"
  | "/alerts"
  | "/settings"
  | "/island"
  | "/popover";

export interface KuotaRouterContext {
  snapshots: readonly QuotaSnapshot[];
  historyEvents: readonly QuotaHistoryEventV1[];
  forecasts: readonly QuotaForecastV1[];
  historyRange?: HistoryRange;
  forecastMode?: HistoryForecastMode;
  onHistoryQueryChange?: (query: {
    range: HistoryRange;
    mode: HistoryForecastMode;
  }) => void | Promise<void>;
  series: Readonly<Record<string, readonly number[]>>;
  statusError?: string | null;
  now: Date;
  isRefreshing: boolean;
  onRefresh?: () => void | Promise<void>;
  selectedProvider: string;
  setSelectedProvider: (id: string) => void;
  islandMode?: "launcher" | "island";
  agentUsage?: AgentUsageSnapshotV1 | null;
  agentUsageEnabled?: boolean;
  agentUsageError?: string | null;
  onAgentUsageRefresh?: () => void | Promise<void>;
  onAgentUsageEnable?: () => void | Promise<void>;
  onAgentUsageClear?: () => void | Promise<void>;
}

// 1. Root Route
const rootRoute = createRootRouteWithContext<KuotaRouterContext>()({
  component: () => <Outlet />,
});

const KuotaRouterReactContext = React.createContext<KuotaRouterContext | null>(null);

export function useKuotaRouterContext(): KuotaRouterContext {
  const reactCtx = React.useContext(KuotaRouterReactContext);
  const routeCtx = useRouteContext({ strict: false }) as unknown as KuotaRouterContext | undefined;
  return (
    reactCtx ??
    routeCtx ?? {
      snapshots: [],
      historyEvents: [],
      forecasts: [],
      series: {},
      now: new Date(),
      isRefreshing: false,
      selectedProvider: "codex",
      setSelectedProvider: () => {},
      agentUsage: null,
      agentUsageEnabled: false,
      agentUsageError: null,
    }
  );
}

/** Sidebar navigation. Labels resolve through labelKey at render (see i18n.tsx). */
export const KUOTA_NAV_ITEMS = [
  { to: "/overview", labelKey: "nav.overview", fallback: "Overview", icon: LayoutDashboard },
  { to: "/history", labelKey: "nav.history", fallback: "History & Forecast", icon: LineChart },
  { to: "/detail", labelKey: "nav.detail", fallback: "Provider Detail", icon: Layers },
  { to: "/connections", labelKey: "nav.connections", fallback: "Connections", icon: Cable },
  { to: "/durability", labelKey: "nav.durability", fallback: "Durability & ROI", icon: Activity },
  { to: "/usage", labelKey: "nav.usage", fallback: "Usage & Value", icon: CircleDollarSign },
  { to: "/projects", labelKey: "nav.projects", fallback: "Projects", icon: FolderGit2 },
  { to: "/benchmarks", labelKey: "nav.benchmarks", fallback: "Benchmarks", icon: Activity },
  { to: "/data", labelKey: "nav.data", fallback: "Data & Sync", icon: Database },
  { to: "/alerts", labelKey: "nav.alerts", fallback: "Alerts", icon: Bell },
  { to: "/settings", labelKey: "nav.settings", fallback: "Settings", icon: Settings2 },
  { to: "/island", labelKey: "nav.island", fallback: "Island Preview", icon: AppWindow },
];

/** Live refresh status in the header: "healthy" when idle, "updating" while refreshing. */
export function DashboardStatusBadge({ isRefreshing }: { isRefreshing: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className="flex items-center space-x-1.5 text-[11px] text-[var(--app-text-tertiary)]"
      data-no-drag
      title={
        isRefreshing
          ? t("ui.refreshing_live_quota_telemetry", "Refreshing live quota telemetry in background")
          : t("ui.all_adapters_healthy", "All adapters healthy")
      }
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${
          isRefreshing ? "bg-[var(--warn)] animate-ping" : "bg-[var(--ok)]"
        }`}
      />
      <span className="font-mono text-[10px] text-[var(--app-text-tertiary)]">
        {isRefreshing ? t("ui.status_updating", "updating") : t("ui.status_healthy", "healthy")}
      </span>
    </span>
  );
}

// 2. Dashboard Layout Component
function DashboardLayout() {
  const ctx = useKuotaRouterContext();
  const routerState = useRouterState();
  const currentPath = routerState.location.pathname;
  const { t, lang } = useI18n();
  const isOverviewRoute =
    currentPath === "/overview" || currentPath === "/" || currentPath === "";

  const handleToggleMaximize = React.useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, select, textarea, [data-no-drag]")) {
      return;
    }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().toggleMaximize();
    } catch {}
  }, []);

  const navItems = KUOTA_NAV_ITEMS;

  const currentTitle = React.useMemo(() => {
    const matched = navItems.find((n) => n.to === currentPath);
    if (matched) return t(matched.labelKey, matched.fallback);
    if (currentPath === "/" || currentPath === "") return t("nav.overview", "Overview");
    return "Kuota";
  }, [currentPath, t, navItems]);

  return (
    <div className="flex h-screen w-full bg-[var(--app-bg)] text-[var(--app-text)] font-sans antialiased overflow-hidden transition-colors duration-200">
      {/* Sidebar Navigation */}
      <aside className="w-52 flex-shrink-0 border-r border-[var(--app-border)] bg-[var(--app-sidebar)] flex flex-col justify-between select-none">
        <div className="flex flex-col">
          {/* Top Window Drag Header */}
          <div
            data-tauri-drag-region
            onDoubleClick={handleToggleMaximize}
            className="h-11 border-b border-[var(--app-border)] select-none cursor-default"
          />

          <nav className="flex flex-col space-y-1 p-2.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive =
                currentPath === item.to ||
                (item.to === "/overview" && (currentPath === "/" || currentPath === ""));
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  data-no-drag
                  className={`flex items-center space-x-2.5 px-2.5 py-2 rounded-[8px] text-xs font-medium transition-colors duration-150 ${
                    isActive
                      ? "bg-[var(--app-accent-soft)] text-[var(--app-text)] font-semibold"
                      : "text-[var(--app-text-muted)] hover:bg-[var(--app-raised)] hover:text-[var(--app-text)]"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      isActive ? "text-[var(--app-accent)]" : "text-[var(--app-text-muted)]"
                    }`}
                  />
                  <span>{t(item.labelKey, item.fallback)}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="p-3 border-t border-[var(--app-border)] text-[10px] text-[var(--app-text-tertiary)] flex justify-between items-center">
          <div className="flex items-center space-x-1.5">
            <span
              className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]"
              title={t("ui.all_adapters_healthy", "All adapters healthy")}
            />
            <span>v0.1.2</span>
          </div>
          <div className="flex items-center space-x-1">
            <LanguageToggleButton />
            <ThemeToggleButton />
          </div>
        </div>
      </aside>

      {/* Main Content Pane with Header Chrome */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-[var(--app-bg)] transition-colors duration-200">
        {/* Top Header Drag Bar */}
        <header
          data-tauri-drag-region
          onDoubleClick={handleToggleMaximize}
          className="h-11 shrink-0 border-b border-[var(--app-border)] bg-[var(--app-surface)]/80 flex items-center justify-between px-4 select-none cursor-default backdrop-blur-md"
        >
          <div data-tauri-drag-region className="flex items-center space-x-2 flex-1 h-full">
            <span
              data-tauri-drag-region
              className="pointer-events-none text-xs font-semibold text-[var(--app-text)] capitalize"
            >
              {currentTitle}
            </span>
            <span
              data-tauri-drag-region
              className="pointer-events-none text-[var(--app-text-tertiary)] text-xs"
            >
              •
            </span>
            <span
              data-tauri-drag-region
              className="pointer-events-none text-[11px] text-[var(--app-text-tertiary)]"
            >
              {t("ui.live_quota_telemetry_pacing", "Live Quota Telemetry & Pacing")}
            </span>
          </div>

          <div data-tauri-drag-region className="flex-1 h-full" />

          <div className="flex items-center space-x-3 text-xs" data-no-drag>
            {ctx.onRefresh && (
              <button
                type="button"
                data-no-drag
                disabled={ctx.isRefreshing}
                onClick={() => ctx.onRefresh?.()}
                className="flex items-center space-x-1.5 px-2.5 py-1 rounded-[8px] bg-transparent hover:bg-[var(--app-raised)] text-[var(--app-text-muted)] hover:text-[var(--app-text)] text-[11px] font-medium transition-colors border border-[var(--app-border-strong)] cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed"
                title={t("ui.trigger_immediate_live_quota_probe", "Trigger immediate live quota probe")}
              >
                <RefreshCw
                  className={`w-3 h-3 ${
                    ctx.isRefreshing
                      ? "animate-spin text-[var(--app-accent)]"
                      : "text-[var(--app-text-muted)]"
                  }`}
                />
                <span className={ctx.isRefreshing ? "text-[var(--app-accent)] font-medium" : undefined}>
                  {ctx.isRefreshing
                    ? lang === "zh"
                      ? "更新中..."
                      : "Updating..."
                    : t("nav.refresh")}
                </span>
              </button>
            )}
            <DashboardStatusBadge isRefreshing={ctx.isRefreshing} />
          </div>
        </header>

        {/* Dynamic Route View */}
        <main className="flex-1 overflow-y-auto p-5 scroll-smooth">
          {ctx.isRefreshing && ctx.snapshots.length === 0 && !isOverviewRoute && (
            <div className="p-3 mb-4 rounded-[12px] bg-[var(--app-accent-soft)] border border-[var(--app-border-strong)] text-[var(--app-accent)] text-xs flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <Loader size="xs" variant="emerald" />
                <span className="font-medium">
                  {t("ui.connecting_to_local_ai_quota_providers_a", "Connecting to local AI quota providers (Antigravity · Claude · Codex)...")}
                </span>
              </div>
              <span className="text-[10px] opacity-80 font-mono">{t("ui.updating", "updating...")}</span>
            </div>
          )}
          <Outlet />
        </main>
      </div>
    </div>
  );
}

// 3. Define Route Nodes
const layoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "dashboard-layout",
  component: DashboardLayout,
});

// Index Route (maps to Overview)
const indexRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/",
  component: OverviewRouteComponent,
});

const overviewRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/overview",
  component: OverviewRouteComponent,
});

function OverviewRouteComponent() {
  const ctx = useKuotaRouterContext();
  const navigate = useNavigate();

  return (
    <OverviewView
      snapshots={ctx.snapshots}
      forecasts={ctx.forecasts}
      series={ctx.series}
      agentUsage={ctx.agentUsage}
      statusError={ctx.statusError}
      isRefreshing={ctx.isRefreshing}
      now={ctx.now}
      onSelectProvider={(id) => {
        ctx.setSelectedProvider(id);
        navigate({ to: "/detail" });
      }}
      onViewHistory={() => navigate({ to: "/history" })}
      onNavigateConnections={() => navigate({ to: "/connections" })}
      onRefresh={() => ctx.onRefresh?.()}
    />
  );
}

const historyRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/history",
  component: function HistoryRouteComponent() {
    const ctx = useKuotaRouterContext();
    return (
      <HistoryView
        events={ctx.historyEvents}
        forecasts={ctx.forecasts}
        range={ctx.historyRange}
        mode={ctx.forecastMode}
        onQueryChange={ctx.onHistoryQueryChange}
      />
    );
  },
});

const detailRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/detail",
  component: function DetailRouteComponent() {
    const ctx = useKuotaRouterContext();
    return (
      <ProviderDetailView
        snapshots={ctx.snapshots}
        selectedId={ctx.selectedProvider}
        onSelectProvider={ctx.setSelectedProvider}
      />
    );
  },
});

const connectionsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/connections",
  component: function ConnectionsRouteComponent() {
    const ctx = useKuotaRouterContext();
    const navigate = useNavigate();
    return (
      <ConnectionsView
        snapshots={ctx.snapshots}
        onRefresh={ctx.onRefresh}
        onNavigate={(target) => {
          navigate({ to: `/${target}` as any });
        }}
      />
    );
  },
});

const usageRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/usage",
  component: function UsageRouteComponent() {
    const ctx = useKuotaRouterContext();
    return (
      <UsageView
        snapshots={ctx.snapshots}
        agentUsage={ctx.agentUsage}
        agentUsageEnabled={ctx.agentUsageEnabled}
        agentUsageError={ctx.agentUsageError}
        onAgentUsageRefresh={ctx.onAgentUsageRefresh}
        onAgentUsageEnable={ctx.onAgentUsageEnable}
        onAgentUsageClear={ctx.onAgentUsageClear}
        now={ctx.now}
      />
    );
  },
});

const durabilityRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/durability",
  component: DurabilityView,
});

const projectsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/projects",
  component: function ProjectsRouteComponent() {
    const ctx = useKuotaRouterContext();
    return (
      <ProjectsView
        agentUsage={ctx.agentUsage}
        agentUsageEnabled={ctx.agentUsageEnabled}
        agentUsageError={ctx.agentUsageError}
        onAgentUsageRefresh={ctx.onAgentUsageRefresh}
        onAgentUsageEnable={ctx.onAgentUsageEnable}
        onAgentUsageClear={ctx.onAgentUsageClear}
      />
    );
  },
});

const benchmarksRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/benchmarks",
  component: function BenchmarksRouteComponent() {
    const ctx = useKuotaRouterContext();
    return <BenchmarksView snapshots={ctx.snapshots} agentUsage={ctx.agentUsage} />;
  },
});

const dataRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/data",
  component: function DataRouteComponent() {
    const ctx = useKuotaRouterContext();
    return <DataSyncView events={ctx.historyEvents} snapshots={ctx.snapshots} />;
  },
});

const alertsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/alerts",
  component: function AlertsRouteComponent() {
    const ctx = useKuotaRouterContext();
    return <AlertsView snapshots={ctx.snapshots} now={ctx.now} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/settings",
  component: function SettingsRouteComponent() {
    const ctx = useKuotaRouterContext();
    return <SettingsView snapshots={ctx.snapshots} now={ctx.now} />;
  },
});

const islandRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: "/island",
  component: function IslandRouteComponent() {
    const ctx = useKuotaRouterContext();
    const navigate = useNavigate();
    return (
      <IslandView
        snapshots={ctx.snapshots}
        now={ctx.now}
        mode={ctx.islandMode}
        onOpenDashboard={() => navigate({ to: "/overview" })}
        onRefresh={ctx.onRefresh}
        onNavigate={(path) => navigate({ to: path as any })}
      />
    );
  },
});

// Standalone Popover Route (full-bleed for compact menu bar HUD)
const popoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/popover",
  component: function PopoverRouteComponent() {
    const ctx = useKuotaRouterContext();
    const navigate = useNavigate();
    return (
      <MenuBarPopoverView
        snapshots={ctx.snapshots}
        forecasts={ctx.forecasts}
        events={ctx.historyEvents}
        isRefreshing={ctx.isRefreshing}
        onRefresh={ctx.onRefresh}
        onOpenDashboard={() => {
          navigate({ to: "/overview" });
        }}
      />
    );
  },
});

// 4. Build Route Tree
const routeTree = rootRoute.addChildren([
  layoutRoute.addChildren([
    indexRoute,
    overviewRoute,
    historyRoute,
    detailRoute,
    connectionsRoute,
    usageRoute,
    durabilityRoute,
    projectsRoute,
    benchmarksRoute,
    dataRoute,
    alertsRoute,
    settingsRoute,
    islandRoute,
  ]),
  popoverRoute,
]);

// 5. Create Router instance with Hash History for desktop Tauri & SPA safety
export function createKuotaRouter(initialPath?: string) {
  const isBrowser = typeof window !== "undefined" && typeof window.history !== "undefined";

  let initialEntries: string[] = ["/overview"];
  if (initialPath) {
    const formatted = initialPath.startsWith("/") ? initialPath : `/${initialPath}`;
    initialEntries = [formatted];
    if (isBrowser && (!window.location.hash || window.location.hash === "#/")) {
      window.location.hash = formatted;
    }
  } else if (isBrowser) {
    const urlParams = new URLSearchParams(window.location.search);
    const hash = window.location.hash.replace(/^#/, "");
    if (urlParams.get("view") === "popover" || urlParams.get("tray") === "true") {
      initialEntries = ["/popover"];
    } else if (hash.startsWith("/")) {
      initialEntries = [hash];
    }
  }

  const history = isBrowser ? createHashHistory() : createMemoryHistory({ initialEntries });

  return createRouter({
    routeTree,
    history,
    defaultPreload: "intent",
    context: {
      snapshots: [],
      historyEvents: [],
      forecasts: [],
      series: {},
      now: new Date(),
      isRefreshing: false,
      selectedProvider: "codex",
      setSelectedProvider: () => {},
      agentUsage: null,
      agentUsageEnabled: false,
      agentUsageError: null,
    },
  });
}

export type KuotaRouter = ReturnType<typeof createKuotaRouter>;

export interface KuotaRouterProviderProps {
  router: KuotaRouter;
  context: KuotaRouterContext;
}

export function KuotaRouterProvider({ router, context }: KuotaRouterProviderProps) {
  return (
    <KuotaRouterReactContext.Provider value={context}>
      <RouterProvider router={router} context={context} />
    </KuotaRouterReactContext.Provider>
  );
}
