// Credit history is fetched from the local Kuota server and grouped by currency.
import * as React from "react";
import { AlertTriangle } from "lucide-react";
import { creditPanels, creditSeriesInsight, creditSegments } from "@kuota/charts";
import type { CreditRecord } from "@kuota/core";
import { useI18n } from "../../lib/i18n.js";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import { ProviderIcon } from "../ui/provider-icon.js";

export interface CreditsSectionProps {
  initialRecords?: CreditRecord[];
  showWarnings?: boolean;
  onToggleWarnings?: () => void;
  onCloseWarnings?: () => void;
}

export interface CreditsWarningsControlProps {
  unavailableRecords: CreditRecord[];
  showWarnings: boolean;
  onToggle: () => void;
  popoverRef?: React.RefObject<HTMLDivElement | null>;
  t: (key: string, fallback?: string) => string;
}

/**
 * Deduplicate credit records by provider + source (keeping the latest observation)
 * and return only entries whose latest status is not "ok".
 */
export function getUnavailableCreditRecords(records: CreditRecord[]): CreditRecord[] {
  const latestBySource = new Map<string, CreditRecord>();
  const sorted = [...records].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  for (const record of sorted) {
    latestBySource.set(`${record.provider}-${record.source}`, record);
  }
  return [...latestBySource.values()].filter((r) => r.status !== "ok");
}

export function CreditsWarningsControl({
  unavailableRecords,
  showWarnings,
  onToggle,
  popoverRef,
  t,
}: CreditsWarningsControlProps) {
  return (
    <div ref={popoverRef} className="relative">
      <button
        type="button"
        aria-expanded={showWarnings}
        aria-haspopup="dialog"
        onClick={onToggle}
        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-600 transition-colors hover:bg-amber-500/15 dark:text-amber-400 cursor-pointer"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span className="tabular-nums">
          {unavailableRecords.length} {t("credits.unavailable_count_label", "unavailable")}
        </span>
      </button>
      {showWarnings && (
        <div
          role="dialog"
          aria-label={t("credits.unavailable_heading", "Unavailable credit sources")}
          className="absolute right-0 top-full z-20 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-raised)] p-3 shadow-xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--app-text)]">
              {t("credits.unavailable_heading", "Unavailable credit sources")}
            </span>
            <span className="text-[11px] text-[var(--app-text-tertiary)] tabular-nums">
              {unavailableRecords.length}
            </span>
          </div>
          <ul className="space-y-1.5">
            {unavailableRecords.map((r) => (
              <li
                key={`${r.provider}-${r.source}`}
                className="flex items-start gap-2 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] px-2.5 py-1.5 text-xs"
              >
                <ProviderIcon provider={r.provider} size={14} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-[var(--app-text)]">{r.provider}</span>{" "}
                  <span className="text-[var(--app-text-tertiary)]">({r.source})</span>:{" "}
                  <span className="text-[var(--app-text-muted)]">
                    {r.status === "error"
                      ? t("credits.error", "Could not read balance")
                      : t("credits.unavailable", "Balance unavailable via API")}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function CreditsSection({
  initialRecords,
  showWarnings: showWarningsProp,
  onToggleWarnings,
  onCloseWarnings,
}: CreditsSectionProps = {}) {
  const { t } = useI18n();
  const [records, setRecords] = React.useState<CreditRecord[]>(initialRecords ?? []);
  const [internalShowWarnings, setInternalShowWarnings] = React.useState(false);
  const popoverRef = React.useRef<HTMLDivElement>(null);

  const isWarningsControlled = showWarningsProp !== undefined;
  const showWarnings = isWarningsControlled ? showWarningsProp : internalShowWarnings;

  const handleToggleWarnings = React.useCallback(() => {
    onToggleWarnings?.();
    if (!isWarningsControlled) {
      setInternalShowWarnings((prev) => !prev);
    }
  }, [isWarningsControlled, onToggleWarnings]);

  React.useEffect(() => {
    if (initialRecords !== undefined) return;
    const controller = new AbortController();
    const request = isTauri()
      ? invokeTauri<{ records?: CreditRecord[] }>("get_credits", { since: "30d" })
      : fetch("/api/credits?since=30d", { signal: controller.signal }).then((res) =>
          res.ok ? (res.json() as Promise<{ records?: CreditRecord[] }>) : null,
        );
    void request
      .then((data) => {
        if (!controller.signal.aborted && Array.isArray(data?.records)) setRecords(data.records);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [initialRecords]);

  React.useEffect(() => {
    if (!showWarnings) return;
    function handleMouseDown(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        if (!isWarningsControlled) setInternalShowWarnings(false);
        else onCloseWarnings?.();
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!isWarningsControlled) setInternalShowWarnings(false);
        else onCloseWarnings?.();
      }
    }
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showWarnings, isWarningsControlled, onCloseWarnings]);

  const panels = creditPanels(records);
  const unavailableRecords = React.useMemo(
    () => getUnavailableCreditRecords(records),
    [records],
  );

  return (
    <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("credits.title", "Credits & Wallets")}</h2>
        {unavailableRecords.length > 0 && (
          <CreditsWarningsControl
            unavailableRecords={unavailableRecords}
            showWarnings={showWarnings}
            onToggle={handleToggleWarnings}
            popoverRef={popoverRef}
            t={t}
          />
        )}
      </div>
      {!panels.length && (
        <p className="mt-1 text-sm text-[var(--app-text-muted)]">
          {t("credits.empty", "No credit history yet.")}
        </p>
      )}
      {panels.map((panel) => {
        const points = [...panel.series.flatMap((series) => series.points), ...panel.grants];
        const times = points
          .flatMap((p) => [
            Date.parse(p.observedAt),
            ...(p.expiresAt ? [Date.parse(p.expiresAt)] : []),
            ...(p.grantedAt ? [Date.parse(p.grantedAt)] : []),
          ])
          .filter(Number.isFinite);
        const min = Math.min(...times),
          max = Math.max(...times),
          high = Math.max(1, ...points.map((p) => Math.max(p.remaining ?? 0, p.granted ?? 0)));
        const x = (time: string) => 50 + ((Date.parse(time) - min) / Math.max(1, max - min)) * 700;
        const y = (value: number) => 170 - (value / high) * 140;
        return (
          <div key={panel.currency}>
            <h3 className="mt-4 font-medium">{panel.currency}</h3>
            <svg
              viewBox="0 0 800 200"
              role="img"
              aria-label={`${panel.currency} balance history`}
              className="w-full"
            >
              <path d="M50 20V170H750" fill="none" stroke="currentColor" opacity="0.4" />
              <text x="0" y="25" fill="currentColor" fontSize="12">
                {high.toFixed(2)}
              </text>
              <text x="30" y="175" fill="currentColor" fontSize="12">
                0
              </text>
              <text x="50" y="195" fill="currentColor" fontSize="12">
                {new Date(min).toISOString().slice(0, 10)}
              </text>
              <text x="665" y="195" fill="currentColor" fontSize="12">
                {new Date(max).toISOString().slice(0, 10)}
              </text>
              {[
                ...new Map(
                  points
                    .filter((p) => p.grantedAt && p.granted !== null)
                    .map((p) => [`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`, p]),
                ).values(),
              ].map((p) => (
                <g key={`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`}>
                  <line
                    x1={x(p.grantedAt!)}
                    x2={x(p.grantedAt!)}
                    y1={y(0)}
                    y2={y(p.granted!)}
                    stroke="#22c55e"
                    strokeWidth="2"
                  />
                  <title>{`${t("credits.grant", "Grant")}: ${p.provider} (${p.accountLabel}) ${p.granted} ${panel.currency} · ${p.grantedAt}`}</title>
                </g>
              ))}
              {[...new Set(points.flatMap((p) => (p.expiresAt ? [p.expiresAt] : [])))].map(
                (date) => (
                  <g key={date}>
                    <line
                      x1={x(date)}
                      x2={x(date)}
                      y1="20"
                      y2="170"
                      stroke="#ef4444"
                      strokeDasharray="4 4"
                    />
                    <title>{`${t("credits.expiry", "Expiry")}: ${date}`}</title>
                  </g>
                ),
              )}
              {panel.series.map((series, i) => (
                <g key={`${series.provider}-${series.accountLabel}-${series.source}`}>
                  {creditSegments(series.points).map((segment, n) => (
                    <polyline
                      key={n}
                      fill="none"
                      stroke={["#38bdf8", "#f59e0b", "#a78bfa", "#34d399"][i % 4]}
                      strokeWidth="3"
                      points={segment.map((p) => `${x(p.observedAt)},${y(p.remaining ?? 0)}`).join(" ")}
                    />
                  ))}
                  {creditSegments(series.points).map((segment, n) => {
                    const last = segment.at(-1),
                      projection = creditSeriesInsight(segment);
                    if (!last?.expiresAt || projection?.unusedAtExpiry == null) return null;
                    const end = projection.exhaustionAt ?? last.expiresAt;
                    return (
                      <path
                        key={`projection-${n}`}
                        d={`M${x(last.observedAt)},${y(last.remaining ?? 0)} L${x(end)},${y(projection.unusedAtExpiry)} L${x(last.expiresAt)},${y(0)}`}
                        fill="none"
                        stroke="#ef4444"
                        strokeDasharray="5 4"
                      >
                        <title>{t("credits.projected", "Projected expiry cliff")}</title>
                      </path>
                    );
                  })}
                  {series.points.map((p, index) => (
                    <circle
                      key={index}
                      cx={x(p.observedAt)}
                      cy={y(p.remaining ?? 0)}
                      r="3"
                      fill="currentColor"
                    >
                      <title>{`${series.provider} ${p.observedAt}: ${p.remaining} ${panel.currency}`}</title>
                    </circle>
                  ))}
                </g>
              ))}
            </svg>
            {[
              ...new Map(
                panel.grants.map((p) => [
                  `${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`,
                  p,
                ]),
              ).values(),
            ].map((p) => (
              <p
                className="text-xs"
                key={`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`}
              >
                {t("credits.grant", "Grant")}: {p.provider} ({p.accountLabel}) {p.granted}{" "}
                {panel.currency} · {p.grantedAt?.slice(0, 10)}
              </p>
            ))}
            {panel.series.map((s) => {
              const insight = creditSeriesInsight(s.points);
              return (
                <p className="text-xs" key={`${s.provider}-${s.accountLabel}-${s.source}`}>
                  {s.provider} ({s.accountLabel},{" "}
                  {s.source === "user"
                    ? t("credits.estimated", "estimated")
                    : t("credits.official", "official")}
                  )
                  {insight &&
                    ` · ${t("credits.rate", "Spend rate")}: ${insight.spendPerDay.toFixed(2)} ${panel.currency}/day`}
                  {insight?.exhaustionAt &&
                    ` · ${t("credits.exhaustion", "Projected exhaustion")}: ${insight.exhaustionAt.slice(0, 10)}`}
                  {insight?.unusedAtExpiry != null &&
                    ` · ${insight.unusedAtExpiry.toFixed(2)} ${panel.currency} ${t("credits.unused", "projected unused at expiry")}`}
                </p>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
