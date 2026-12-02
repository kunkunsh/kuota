import type {
  AgentUsageSnapshotV1,
  QuotaForecastV1,
  QuotaHistoryEventV1,
  QuotaSnapshot,
} from "@kuota/core";

export const TELEMETRY_CACHE_KEYS = {
  status: "kuota_telemetry_cache_status_v1",
  agentUsage: "kuota_telemetry_cache_agent_usage_v1",
  history: "kuota_telemetry_cache_history_v1",
} as const;

export type TelemetryCacheScope = keyof typeof TELEMETRY_CACHE_KEYS;

export interface CachedStatus {
  snapshots: QuotaSnapshot[];
  cachedAt: string;
}

export interface CachedAgentUsage {
  agentUsage: AgentUsageSnapshotV1;
  cachedAt: string;
}

export interface CachedHistory {
  events: QuotaHistoryEventV1[];
  forecasts: QuotaForecastV1[];
  range: string;
  mode: string;
  cachedAt: string;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonRecord(key: string): Record<string, unknown> | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonRecord(key: string, payload: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore quota exceeded / private-mode storage errors.
  }
}

/** Read cached quota snapshots from localStorage, returning null when absent or malformed. */
export function readCachedStatus(): CachedStatus | null {
  const parsed = readJsonRecord(TELEMETRY_CACHE_KEYS.status);
  if (!parsed) return null;
  if (!Array.isArray(parsed.snapshots) || typeof parsed.cachedAt !== "string") {
    return null;
  }
  return {
    snapshots: parsed.snapshots as QuotaSnapshot[],
    cachedAt: parsed.cachedAt,
  };
}

/** Persist quota snapshots to localStorage with a timestamp for stale-while-revalidate startup. */
export function writeCachedStatus(
  snapshots: readonly QuotaSnapshot[],
  cachedAt = new Date().toISOString(),
): void {
  const payload: CachedStatus = {
    snapshots: [...snapshots],
    cachedAt,
  };
  writeJsonRecord(TELEMETRY_CACHE_KEYS.status, payload);
}

/** Read cached local agent usage snapshot from localStorage, returning null when absent or malformed. */
export function readCachedAgentUsage(): CachedAgentUsage | null {
  const parsed = readJsonRecord(TELEMETRY_CACHE_KEYS.agentUsage);
  if (!parsed) return null;
  if (!isRecord(parsed.agentUsage) || typeof parsed.cachedAt !== "string") {
    return null;
  }
  return {
    agentUsage: parsed.agentUsage as unknown as AgentUsageSnapshotV1,
    cachedAt: parsed.cachedAt,
  };
}

/** Persist local agent usage snapshot to localStorage. */
export function writeCachedAgentUsage(
  agentUsage: AgentUsageSnapshotV1,
  cachedAt = new Date().toISOString(),
): void {
  const payload: CachedAgentUsage = {
    agentUsage,
    cachedAt,
  };
  writeJsonRecord(TELEMETRY_CACHE_KEYS.agentUsage, payload);
}

/** Read cached quota history and forecast data from localStorage. */
export function readCachedHistory(): CachedHistory | null {
  const parsed = readJsonRecord(TELEMETRY_CACHE_KEYS.history);
  if (!parsed) return null;
  if (
    !Array.isArray(parsed.events) ||
    !Array.isArray(parsed.forecasts) ||
    typeof parsed.range !== "string" ||
    typeof parsed.mode !== "string" ||
    typeof parsed.cachedAt !== "string"
  ) {
    return null;
  }
  return {
    events: parsed.events as QuotaHistoryEventV1[],
    forecasts: parsed.forecasts as QuotaForecastV1[],
    range: parsed.range,
    mode: parsed.mode,
    cachedAt: parsed.cachedAt,
  };
}

/** Persist quota history events and forecasts for a given query range and mode. */
export function writeCachedHistory(
  entry: {
    events: readonly QuotaHistoryEventV1[];
    forecasts: readonly QuotaForecastV1[];
    range: string;
    mode: string;
    cachedAt?: string;
  },
  cachedAt?: string,
): void {
  const payload: CachedHistory = {
    events: [...entry.events],
    forecasts: [...entry.forecasts],
    range: entry.range,
    mode: entry.mode,
    cachedAt: cachedAt ?? entry.cachedAt ?? new Date().toISOString(),
  };
  writeJsonRecord(TELEMETRY_CACHE_KEYS.history, payload);
}

/** Clear all telemetry cache entries, or a single cache scope when specified. */
export function clearTelemetryCache(scope?: TelemetryCacheScope): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (scope) {
      storage.removeItem(TELEMETRY_CACHE_KEYS[scope]);
      return;
    }
    for (const key of Object.values(TELEMETRY_CACHE_KEYS)) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors.
  }
}
