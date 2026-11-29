import {
  DURATION_SOURCES,
  WINDOW_CADENCES,
  WINDOW_SCOPES,
  type DurationSource,
  type ProviderId,
  type QuotaSnapshot,
  type QuotaStatus,
  type QuotaWindow,
  type WindowCadence,
  type WindowScope,
} from "./types.js";

export interface WindowInput {
  windowId: string;
  usedPercent?: unknown;
  resetAt?: unknown;
  resetInferred?: unknown;
  windowSeconds?: unknown;
  durationSource?: unknown;
  cadence?: unknown;
  scope?: unknown;
  scopeLabel?: unknown;
  notStarted?: unknown;
}

function safePercent(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : null;
}

function safeIsoDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function safePositiveSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function normalizeWindow(input: WindowInput): QuotaWindow {
  const usedPercent = safePercent(input.usedPercent);
  const windowSeconds =
    input.windowSeconds === null
      ? null
      : input.windowSeconds !== undefined
        ? safePositiveSeconds(input.windowSeconds)
        : undefined;
  const durationSource: DurationSource | undefined = isOneOf(input.durationSource, DURATION_SOURCES)
    ? input.durationSource
    : undefined;
  const cadence: WindowCadence | undefined = isOneOf(input.cadence, WINDOW_CADENCES)
    ? input.cadence
    : undefined;
  const scope: WindowScope | undefined = isOneOf(input.scope, WINDOW_SCOPES)
    ? input.scope
    : undefined;
  const scopeLabel =
    input.scopeLabel === null
      ? null
      : typeof input.scopeLabel === "string" && input.scopeLabel.trim().length > 0
        ? input.scopeLabel.trim()
        : undefined;
  const notStarted = typeof input.notStarted === "boolean" ? input.notStarted : undefined;
  const resetInferred = typeof input.resetInferred === "boolean" ? input.resetInferred : undefined;

  return {
    windowId: input.windowId,
    usedPercent,
    remainingPercent: usedPercent === null ? null : Number((100 - usedPercent).toFixed(2)),
    resetAt: safeIsoDate(input.resetAt),
    ...(resetInferred !== undefined ? { resetInferred } : {}),
    ...(windowSeconds !== undefined ? { windowSeconds } : {}),
    ...(durationSource !== undefined ? { durationSource } : {}),
    ...(cadence !== undefined ? { cadence } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(scopeLabel !== undefined ? { scopeLabel } : {}),
    ...(notStarted !== undefined ? { notStarted } : {}),
  };
}

/** Whitelist public response fields: never forward token-like keys or provider raw payloads. */
export function redactSnapshot(input: Record<string, unknown>): QuotaSnapshot {
  const provider = input.provider;
  const status = input.status;
  const billingModel =
    input.billingModel === "subscription" ||
    input.billingModel === "balance" ||
    input.billingModel === "hybrid"
      ? input.billingModel
      : undefined;

  let balance = null;
  if (input.balance && typeof input.balance === "object") {
    const rawBal = input.balance as Record<string, unknown>;
    if (Array.isArray(rawBal.balances)) {
      balance = {
        balances: rawBal.balances
          .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object" && typeof b.totalBalance === "number" && Number.isFinite(b.totalBalance) && typeof b.currency === "string" && /^[A-Z]{3}$/.test(b.currency)))
          .map((b) => ({
            currency: String(b.currency || "USD"),
            totalBalance: Number(b.totalBalance),
            grantedBalance: b.grantedBalance != null ? Number(b.grantedBalance) : undefined,
            toppedUpBalance: b.toppedUpBalance != null ? Number(b.toppedUpBalance) : undefined,
          })),
        usage: rawBal.usage != null ? Number(rawBal.usage) : undefined,
        limit: rawBal.limit != null ? Number(rawBal.limit) : undefined,
        burnRateDaily: rawBal.burnRateDaily != null ? Number(rawBal.burnRateDaily) : undefined,
        estimatedDaysLeft:
          rawBal.estimatedDaysLeft != null ? Number(rawBal.estimatedDaysLeft) : undefined,
      };
    }
  }

  const result: QuotaSnapshot = {
    provider: typeof provider === "string" ? provider : "unknown",
    status:
      status === "ok" ||
      status === "partial" ||
      status === "unauthenticated" ||
      status === "unavailable" ||
      status === "unsupported" ||
      status === "error"
        ? (status as QuotaStatus)
        : "error",
    fetchedAt: safeIsoDate(input.fetchedAt) ?? new Date(0).toISOString(),
    source: typeof input.source === "string" ? input.source : "unknown",
    windows: Array.isArray(input.windows)
      ? input.windows.flatMap((window): QuotaWindow[] => {
          if (!window || typeof window !== "object") return [];
          const value = window as Record<string, unknown>;
          if (typeof value.windowId !== "string") return [];
          return [
            normalizeWindow({
              windowId: value.windowId,
              usedPercent: value.usedPercent,
              resetAt: value.resetAt,
              resetInferred: value.resetInferred,
              windowSeconds: value.windowSeconds,
              durationSource: value.durationSource,
              cadence: value.cadence,
              scope: value.scope,
              scopeLabel: value.scopeLabel,
              notStarted: value.notStarted,
            }),
          ];
        })
      : [],
    errorCode: typeof input.errorCode === "string" ? input.errorCode : null,
    ...(typeof input.accountId === "string" ? { accountId: input.accountId } : {}),
    ...(typeof input.accountLabel === "string" ? { accountLabel: input.accountLabel } : {}),
    ...(typeof input.planType === "string" ? { planType: input.planType } : {}),
    ...(billingModel !== undefined ? { billingModel } : {}),
    ...(balance !== null ? { balance } : {}),
  };
  return result;
}

export function makeUnavailableSnapshot(
  provider: ProviderId,
  errorCode: string,
  status: QuotaStatus = "unavailable",
): QuotaSnapshot {
  return {
    provider,
    status,
    fetchedAt: new Date().toISOString(),
    source: "local-probe",
    windows: [],
    errorCode,
  };
}
