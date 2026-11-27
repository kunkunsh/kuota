import "./style.css";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { KuotaDashboard, type DashboardRoute } from "./app.js";
import { MenuBarPopoverView } from "./components/views/menu-bar-popover-view.js";
import { Loader } from "./components/kokonutui/loader.js";
import { ThemeProvider } from "./lib/theme.js";
import { I18nProvider } from "./lib/i18n.js";
import {
  computeTrayTitle,
  detectQuotaAlertEvents,
  getProviderMeta,
  type AgentUsageSnapshotV1,
  type MenuBarDisplayMode,
  type QuotaSnapshot,
  type QuotaForecastV1,
  type QuotaHistoryEventV1,
} from "@kuota/core";
import {
  clearAgentUsageArchive,
  loadAgentUsageEnabled,
  loadAgentUsageSnapshot,
  saveAgentUsageEnabled,
} from "./agent-usage-client.js";

const H_MS = 3_600_000;
const M_MS = 60_000;
const D_MS = 24 * H_MS;

function buildDemoSnapshots(scenario: string): QuotaSnapshot[] {
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  const fetchedFresh = new Date(now - 40_000).toISOString();
  const fetchedAging = new Date(now - 2 * H_MS).toISOString();

  if (scenario === "fast") {
    return [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 83,
            remainingPercent: 17,
            resetAt: iso(87 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "session.5h",
            usedPercent: 91,
            remainingPercent: 9,
            resetAt: iso(72 * M_MS),
            windowSeconds: 5 * 3600,
            durationSource: "catalog",
            cadence: "session",
            scope: "all",
          },
          {
            windowId: "weekly.opus",
            usedPercent: 96,
            remainingPercent: 4,
            resetAt: iso(87 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "model",
            scopeLabel: "Opus",
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 88,
            remainingPercent: 12,
            resetAt: iso(54 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "primary",
            usedPercent: 64,
            remainingPercent: 36,
            resetAt: iso(180 * M_MS),
            windowSeconds: 5 * 3600,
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
        fetchedAt: fetchedFresh,
        source: "agy-cli-print",
        billingModel: "subscription",
        planType: "Ultra",
        windows: [
          {
            windowId: "gemini.weekly",
            usedPercent: 22,
            remainingPercent: 78,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Gemini",
          },
          {
            windowId: "claude-gpt.weekly",
            usedPercent: 48,
            remainingPercent: 52,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Claude + GPT",
          },
        ],
        errorCode: null,
      },
    ];
  }

  if (scenario === "exhausted") {
    return [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 83,
            remainingPercent: 17,
            resetAt: iso(87 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "session.5h",
            usedPercent: 58,
            remainingPercent: 42,
            resetAt: iso(160 * M_MS),
            windowSeconds: 5 * 3600,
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
        fetchedAt: fetchedFresh,
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: iso(193 * M_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "primary",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: iso(100 * M_MS),
            windowSeconds: 5 * 3600,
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
        fetchedAt: fetchedFresh,
        source: "agy-cli-print",
        billingModel: "subscription",
        planType: "Ultra",
        windows: [
          {
            windowId: "gemini.weekly",
            usedPercent: 20,
            remainingPercent: 80,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Gemini",
          },
          {
            windowId: "claude-gpt.weekly",
            usedPercent: 38,
            remainingPercent: 62,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Claude + GPT",
          },
        ],
        errorCode: null,
      },
    ];
  }

  if (scenario === "pool") {
    return [
      {
        provider: "claude",
        accountId: "personal",
        accountLabel: "Personal",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 83,
            remainingPercent: 17,
            resetAt: iso(87 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "session.5h",
            usedPercent: 42,
            remainingPercent: 58,
            resetAt: iso(110 * M_MS),
            windowSeconds: 5 * 3600,
            durationSource: "catalog",
            cadence: "session",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "claude",
        accountId: "work",
        accountLabel: "Work",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 16,
            remainingPercent: 84,
            resetAt: iso(108 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "weekly.fable",
            usedPercent: 12,
            remainingPercent: 88,
            resetAt: iso(108 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "model",
            scopeLabel: "Fable",
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        accountId: "main",
        accountLabel: "Main Pro",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 100,
            remainingPercent: 0,
            resetAt: iso(193 * M_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        accountId: "team",
        accountLabel: "Team Pool",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Team",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 32,
            remainingPercent: 68,
            resetAt: iso(120 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "antigravity",
        accountId: "primary",
        accountLabel: "Ultra",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "agy-cli-print",
        billingModel: "subscription",
        planType: "Ultra",
        windows: [
          {
            windowId: "gemini.weekly",
            usedPercent: 26,
            remainingPercent: 74,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Gemini",
          },
          {
            windowId: "claude-gpt.weekly",
            usedPercent: 34,
            remainingPercent: 66,
            resetAt: iso(122 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "family",
            scopeLabel: "Claude + GPT",
          },
        ],
        errorCode: null,
      },
    ];
  }

  if (scenario === "degraded") {
    return [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: fetchedFresh,
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 44,
            remainingPercent: 56,
            resetAt: iso(87 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
          {
            windowId: "session.5h",
            usedPercent: 0,
            remainingPercent: 100,
            resetAt: null,
            windowSeconds: 5 * 3600,
            durationSource: "catalog",
            cadence: "session",
            scope: "all",
            notStarted: true,
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        status: "ok",
        fetchedAt: fetchedAging,
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 61,
            remainingPercent: 39,
            resetAt: iso(54 * H_MS),
            windowSeconds: 7 * 86_400,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "antigravity",
        status: "unauthenticated",
        fetchedAt: fetchedFresh,
        source: "agy-cli-print",
        billingModel: "subscription",
        windows: [],
        errorCode: "AUTH_REQUIRED",
      },
    ];
  }

  // "normal" scenario
  return [
    {
      provider: "claude",
      status: "ok",
      fetchedAt: fetchedFresh,
      source: "claude-oauth-usage",
      billingModel: "subscription",
      planType: "Max 20x",
      windows: [
        {
          windowId: "weekly.all",
          usedPercent: 44,
          remainingPercent: 56,
          resetAt: iso(87 * H_MS),
          windowSeconds: 7 * 86_400,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "all",
        },
        {
          windowId: "session.5h",
          usedPercent: 32,
          remainingPercent: 68,
          resetAt: iso(130 * M_MS),
          windowSeconds: 5 * 3600,
          durationSource: "catalog",
          cadence: "session",
          scope: "all",
        },
        {
          windowId: "weekly.opus",
          usedPercent: 51,
          remainingPercent: 49,
          resetAt: iso(87 * H_MS),
          windowSeconds: 7 * 86_400,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "model",
          scopeLabel: "Opus",
        },
      ],
      errorCode: null,
    },
    {
      provider: "codex",
      status: "ok",
      fetchedAt: fetchedFresh,
      source: "codex-app-server",
      billingModel: "subscription",
      planType: "Pro",
      windows: [
        {
          windowId: "secondary",
          usedPercent: 61,
          remainingPercent: 39,
          resetAt: iso(54 * H_MS),
          windowSeconds: 7 * 86_400,
          durationSource: "provider",
          cadence: "weekly",
          scope: "all",
        },
        {
          windowId: "primary",
          usedPercent: 18,
          remainingPercent: 82,
          resetAt: iso(245 * M_MS),
          windowSeconds: 5 * 3600,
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
      fetchedAt: fetchedFresh,
      source: "agy-cli-print",
      billingModel: "subscription",
      planType: "Ultra",
      windows: [
        {
          windowId: "gemini.weekly",
          usedPercent: 18,
          remainingPercent: 82,
          resetAt: iso(122 * H_MS),
          windowSeconds: 7 * 86_400,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "family",
          scopeLabel: "Gemini",
        },
        {
          windowId: "claude-gpt.weekly",
          usedPercent: 32,
          remainingPercent: 68,
          resetAt: iso(122 * H_MS),
          windowSeconds: 7 * 86_400,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "family",
          scopeLabel: "Claude + GPT",
        },
      ],
      errorCode: null,
    },
    {
      provider: "mimo",
      status: "ok",
      fetchedAt: fetchedFresh,
      source: "xiaomi-token-plan",
      billingModel: "subscription",
      planType: "Token Plan",
      windows: [
        {
          windowId: "monthly.token_plan",
          usedPercent: 40,
          remainingPercent: 60,
          resetAt: iso(18 * D_MS),
          windowSeconds: 30 * 86_400,
          durationSource: "catalog",
          cadence: "monthly",
          scope: "all",
        },
      ],
      errorCode: null,
    },
  ];
}

function computeSeriesFromEvents(events: readonly QuotaHistoryEventV1[]): Record<string, number[]> {
  const result: Record<string, number[]> = {};
  for (const e of events) {
    if (
      e.kind === "quota_observed" &&
      "windowId" in e &&
      e.windowId &&
      typeof e.usedPercent === "number"
    ) {
      const key = `${e.provider}/${e.windowId}`;
      if (!result[key]) result[key] = [];
      result[key]!.push(e.usedPercent);
    }
  }
  return result;
}

async function loadHistoryData(): Promise<{
  events: QuotaHistoryEventV1[];
  forecasts: QuotaForecastV1[];
}> {
  let events: QuotaHistoryEventV1[] = [];
  let forecasts: QuotaForecastV1[] = [];

  const isTauri =
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const hRes = (await invoke("get_quota_history", {})) as { events?: QuotaHistoryEventV1[] };
      if (hRes && Array.isArray(hRes.events)) events = hRes.events;
      const fRes = (await invoke("get_quota_forecast", {})) as { forecasts?: QuotaForecastV1[] };
      if (fRes && Array.isArray(fRes.forecasts)) forecasts = fRes.forecasts;
      return { events, forecasts };
    } catch {
      // ignore
    }
  }

  try {
    const hRes = await fetch("/api/history");
    if (hRes.ok) {
      const hJson = (await hRes.json()) as { events?: QuotaHistoryEventV1[] };
      if (hJson && Array.isArray(hJson.events)) events = hJson.events;
    }
    const fRes = await fetch("/api/forecast");
    if (fRes.ok) {
      const fJson = (await fRes.json()) as { forecasts?: QuotaForecastV1[] };
      if (fJson && Array.isArray(fJson.forecasts)) forecasts = fJson.forecasts;
    }
  } catch {
    // ignore
  }

  return { events, forecasts };
}

async function loadQuotaStatus(
  forceFresh = false,
): Promise<{ snapshots: QuotaSnapshot[] | null; error: string | null }> {
  const isTauri =
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const command = forceFresh ? "refresh_quota" : "get_quota_status";
      const json = (await invoke(command, { fresh: forceFresh })) as {
        providers?: QuotaSnapshot[];
      };
      if (json && Array.isArray(json.providers) && json.providers.length > 0) {
        return { snapshots: json.providers, error: null };
      }
      return {
        snapshots: null,
        error: "Desktop CLI probe returned no provider snapshots.",
      };
    } catch (err) {
      return {
        snapshots: null,
        error: `Could not reach Kuota desktop probe: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  try {
    const endpoint = forceFresh ? "/api/status?fresh=1" : "/api/status";
    const res = await fetch(endpoint);
    if (res.ok) {
      const json = (await res.json()) as { providers?: QuotaSnapshot[] };
      if (json && Array.isArray(json.providers) && json.providers.length > 0) {
        return { snapshots: json.providers, error: null };
      }
      return {
        snapshots: null,
        error: "Local API returned empty provider list.",
      };
    }
    return {
      snapshots: null,
      error: `Local status API returned HTTP ${res.status}.`,
    };
  } catch {
    return {
      snapshots: null,
      error:
        "Could not connect to Kuota local status server (/api/status). Start `kuota web` or `kuota serve` to load live provider quotas.",
    };
  }
}

function detectIsTray(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  if (
    params.get("window") === "tray" ||
    params.get("view") === "popover" ||
    params.get("route") === "popover" ||
    params.get("tray") === "true"
  ) {
    return true;
  }
  if (window.location.hash.includes("popover")) {
    return true;
  }
  try {
    const label = (
      window as unknown as {
        __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: string } } };
      }
    )?.__TAURI_INTERNALS__?.metadata?.currentWebview?.label;
    if (label === "tray") return true;
  } catch {}
  return false;
}

function DevApp() {
  const params = new URLSearchParams(window.location.search);
  const initialRoute = (params.get("route") || "overview") as DashboardRoute;
  const islandMode = (params.get("mode") || "launcher") as "launcher" | "island";
  const demoScenario = params.get("demo");
  const [isTray, setIsTray] = React.useState<boolean>(detectIsTray);
  const [snapshots, setSnapshots] = React.useState<QuotaSnapshot[]>(() =>
    demoScenario ? buildDemoSnapshots(demoScenario) : [],
  );
  const [statusError, setStatusError] = React.useState<string | null>(null);
  const [historyEvents, setHistoryEvents] = React.useState<QuotaHistoryEventV1[]>([]);
  const [forecasts, setForecasts] = React.useState<QuotaForecastV1[]>([]);
  const [loading, setLoading] = React.useState(!demoScenario);
  const [agentUsage, setAgentUsage] = React.useState<AgentUsageSnapshotV1 | null>(null);
  const [agentUsageEnabled, setAgentUsageEnabled] = React.useState(false);
  const [agentUsageError, setAgentUsageError] = React.useState<string | null>(null);
  const agentUsageRefreshInFlight = React.useRef(false);
  const agentUsageRequestVersion = React.useRef(0);
  const agentUsagePreferenceVersion = React.useRef(0);
  const prevSnapshotsRef = React.useRef<QuotaSnapshot[]>([]);

  React.useEffect(() => {
    let active = true;
    const preferenceVersion = agentUsagePreferenceVersion.current;
    void loadAgentUsageEnabled()
      .then((enabled) => {
        if (active && preferenceVersion === agentUsagePreferenceVersion.current) {
          setAgentUsageEnabled(enabled);
        }
      })
      .catch(() => {
        if (active && preferenceVersion === agentUsagePreferenceVersion.current) {
          setAgentUsageError("Could not read the local tracking preference. Tracking stays off.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshAgentUsage = React.useCallback(async () => {
    if (!agentUsageEnabled || agentUsageRefreshInFlight.current) return;
    agentUsageRefreshInFlight.current = true;
    const requestVersion = agentUsageRequestVersion.current;
    try {
      const snapshot = await loadAgentUsageSnapshot();
      if (requestVersion === agentUsageRequestVersion.current) {
        setAgentUsage(snapshot);
        setAgentUsageError(null);
      }
    } catch {
      if (requestVersion === agentUsageRequestVersion.current) {
        setAgentUsage(null);
        setAgentUsageError("Could not load local agent usage. Try refreshing.");
      }
    } finally {
      agentUsageRefreshInFlight.current = false;
    }
  }, [agentUsageEnabled]);

  React.useEffect(() => {
    if (agentUsageEnabled) {
      void refreshAgentUsage();
    }
  }, [agentUsageEnabled, refreshAgentUsage]);

  const enableAgentUsage = React.useCallback(async () => {
    agentUsagePreferenceVersion.current += 1;
    try {
      await saveAgentUsageEnabled(true);
      agentUsageRequestVersion.current += 1;
      setAgentUsage(null);
      setAgentUsageError(null);
      setAgentUsageEnabled(true);
    } catch {
      setAgentUsageError(
        "Could not enable local agent tracking. Check local config and try again.",
      );
    }
  }, []);

  const clearAgentUsage = React.useCallback(async () => {
    agentUsagePreferenceVersion.current += 1;
    try {
      await saveAgentUsageEnabled(false);
    } catch {
      setAgentUsageError("Could not pause local agent tracking. Saved data was left untouched.");
      return;
    }

    agentUsageRequestVersion.current += 1;
    setAgentUsageEnabled(false);
    setAgentUsage(null);
    try {
      await clearAgentUsageArchive();
      setAgentUsageError(null);
    } catch {
      setAgentUsageError("Tracking is paused, but saved local agent data could not be cleared.");
    }
  }, []);

  React.useEffect(() => {
    if (
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
    ) {
      import("@tauri-apps/api/webviewWindow")
        .then(({ getCurrentWebviewWindow }) => {
          try {
            const win = getCurrentWebviewWindow();
            if (win && win.label === "tray") {
              setIsTray(true);
            }
          } catch {}
        })
        .catch(() => {});
    }
  }, []);

  const fetchLiveStatus = React.useCallback(
    async (forceFresh = false) => {
      if (demoScenario) {
        setSnapshots(buildDemoSnapshots(demoScenario));
        setStatusError(null);
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        const [statusRes, histData] = await Promise.all([
          loadQuotaStatus(forceFresh),
          loadHistoryData(),
        ]);

        if (histData) {
          setHistoryEvents(histData.events);
          setForecasts(histData.forecasts);
        }

        if (statusRes.snapshots && statusRes.snapshots.length > 0) {
          setSnapshots(statusRes.snapshots);
          setStatusError(null);
          if (
            typeof window !== "undefined" &&
            ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
          ) {
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const userCfg =
                ((await invoke("get_user_config")) as {
                  menuBarDisplayMode?: MenuBarDisplayMode;
                  enableNotifications?: boolean;
                  notificationThreshold?: number;
                }) || {};
              const displayMode = (userCfg.menuBarDisplayMode || "icon_only") as MenuBarDisplayMode;
              const title = computeTrayTitle(statusRes.snapshots, displayMode);
              await invoke("update_tray_title", { title });

              if (userCfg.enableNotifications !== false && prevSnapshotsRef.current.length > 0) {
                const threshold = userCfg.notificationThreshold || 15;
                const alerts = detectQuotaAlertEvents(
                  statusRes.snapshots,
                  prevSnapshotsRef.current,
                  threshold,
                );
                for (const alert of alerts) {
                  const pMeta = getProviderMeta(alert.provider);
                  if (alert.type === "low_quota") {
                    await invoke("send_desktop_notification", {
                      title: "Kuota · Low Quota Warning",
                      subtitle: `${pMeta.name} is running low`,
                      body: `Remaining quota is down to ${alert.remainingPercent}%. Time to pace or switch.`,
                      sound: true,
                    });
                  } else if (alert.type === "quota_reset") {
                    await invoke("send_desktop_notification", {
                      title: "Kuota · Quota Restored",
                      subtitle: `${pMeta.name} reset completed`,
                      body: `Quota has been restored to ${alert.remainingPercent}%. Ready to build!`,
                      sound: true,
                    });
                  }
                }
              }
              prevSnapshotsRef.current = statusRes.snapshots;
            } catch {}
          }
        } else {
          // D5 fix: never silently fake live data with mockSnapshots
          setStatusError(statusRes.error ?? "No provider snapshots returned.");
        }
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [demoScenario],
  );

  React.useEffect(() => {
    (window as unknown as { __KUOTA_REFRESH?: () => Promise<void> }).__KUOTA_REFRESH = () =>
      fetchLiveStatus(true);
    void fetchLiveStatus(false);
  }, [fetchLiveStatus]);

  const directDurability = initialRoute === "durability" || window.location.hash === "#/durability";
  if (loading && snapshots.length === 0 && !directDurability) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-[var(--app-bg)] text-[var(--app-text)]">
        <Loader
          size="md"
          title="Connecting to local AI quota providers..."
          subtitle="Querying live telemetry from Antigravity, Claude Code, and Codex"
        />
      </div>
    );
  }

  if (isTray) {
    return (
      <MenuBarPopoverView
        snapshots={snapshots}
        forecasts={forecasts}
        events={historyEvents}
        isRefreshing={loading}
        onRefresh={() => fetchLiveStatus(true)}
      />
    );
  }

  return (
    <KuotaDashboard
      initialRoute={initialRoute}
      islandMode={islandMode}
      snapshots={snapshots}
      forecasts={forecasts}
      series={computeSeriesFromEvents(historyEvents)}
      events={historyEvents}
      statusError={statusError}
      isRefreshing={loading}
      onRefresh={() => fetchLiveStatus(true)}
      agentUsage={agentUsage}
      agentUsageEnabled={agentUsageEnabled}
      agentUsageError={agentUsageError}
      onAgentUsageRefresh={refreshAgentUsage}
      onAgentUsageEnable={enableAgentUsage}
      onAgentUsageClear={clearAgentUsage}
    />
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <ThemeProvider>
      <I18nProvider>
        <DevApp />
      </I18nProvider>
    </ThemeProvider>,
  );
}
