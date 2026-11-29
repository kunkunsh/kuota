// Credit history is fetched from the local Kuota server and grouped by currency.
import * as React from "react";
import { creditPanels, creditSeriesInsight, creditSegments } from "@kuota/charts";
import type { CreditRecord } from "@kuota/core";
import { useI18n } from "../../lib/i18n.js";

export function CreditsSection() {
  const { t } = useI18n();
  const [records, setRecords] = React.useState<CreditRecord[]>([]);
  React.useEffect(() => {
    const controller = new AbortController();
    fetch("/api/credits?since=30d", { signal: controller.signal }).then((res) => res.ok ? res.json() : null)
      .then((data: { records?: CreditRecord[] } | null) => { if (Array.isArray(data?.records)) setRecords(data.records); }).catch(() => {});
    return () => controller.abort();
  }, []);
  const panels = creditPanels(records);
  return <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-4">
    <h2 className="text-lg font-semibold">{t("credits.title", "Credits & Wallets")}</h2>
    {!panels.length && <p className="text-sm text-[var(--app-text-muted)]">{t("credits.empty", "No credit history yet.")}</p>}
    {[...new Map([...records].sort((a, b) => a.observedAt.localeCompare(b.observedAt)).map((r) => [`${r.provider}-${r.source}`, r])).values()].filter((r) => r.status !== "ok").map((r) => <p className="text-xs text-[var(--app-text-muted)]" key={`${r.provider}-${r.source}`}>{r.provider} ({r.source}): {r.status === "error" ? t("credits.error", "Could not read balance") : t("credits.unavailable", "Balance unavailable via API")}</p>)}
    {panels.map((panel) => {
      const points = [...panel.series.flatMap((series) => series.points), ...panel.grants];
      const times = points.flatMap((p) => [Date.parse(p.observedAt), ...(p.expiresAt ? [Date.parse(p.expiresAt)] : []), ...(p.grantedAt ? [Date.parse(p.grantedAt)] : [])]).filter(Number.isFinite);
      const min = Math.min(...times), max = Math.max(...times), high = Math.max(1, ...points.map((p) => Math.max(p.remaining ?? 0, p.granted ?? 0)));
      const x = (time: string) => 50 + (Date.parse(time) - min) / Math.max(1, max - min) * 700;
      const y = (value: number) => 170 - value / high * 140;
      return <div key={panel.currency}><h3 className="mt-4 font-medium">{panel.currency}</h3>
        <svg viewBox="0 0 800 200" role="img" aria-label={`${panel.currency} balance history`} className="w-full">
          <path d="M50 20V170H750" fill="none" stroke="currentColor" opacity="0.4" />
          <text x="0" y="25" fill="currentColor" fontSize="12">{high.toFixed(2)}</text><text x="30" y="175" fill="currentColor" fontSize="12">0</text><text x="50" y="195" fill="currentColor" fontSize="12">{new Date(min).toISOString().slice(0, 10)}</text><text x="665" y="195" fill="currentColor" fontSize="12">{new Date(max).toISOString().slice(0, 10)}</text>
          {[...new Map(points.filter((p) => p.grantedAt && p.granted !== null).map((p) => [`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`, p])).values()].map((p) => <g key={`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`}><line x1={x(p.grantedAt!)} x2={x(p.grantedAt!)} y1={y(0)} y2={y(p.granted!)} stroke="#22c55e" strokeWidth="2"/><title>{`${t("credits.grant", "Grant")}: ${p.provider} (${p.accountLabel}) ${p.granted} ${panel.currency} · ${p.grantedAt}`}</title></g>)}
          {[...new Set(points.flatMap((p) => p.expiresAt ? [p.expiresAt] : []))].map((date) => <g key={date}><line x1={x(date)} x2={x(date)} y1="20" y2="170" stroke="#ef4444" strokeDasharray="4 4"/><title>{`${t("credits.expiry", "Expiry")}: ${date}`}</title></g>)}
          {panel.series.map((series, i) => <g key={`${series.provider}-${series.accountLabel}-${series.source}`}>
            {creditSegments(series.points).map((segment, n) => <polyline key={n} fill="none" stroke={["#38bdf8", "#f59e0b", "#a78bfa", "#34d399"][i % 4]} strokeWidth="3" points={segment.map((p) => `${x(p.observedAt)},${y(p.remaining ?? 0)}`).join(" ")} />)}
            {creditSegments(series.points).map((segment, n) => { const last = segment.at(-1), projection = creditSeriesInsight(segment); if (!last?.expiresAt || projection?.unusedAtExpiry == null) return null; const end = projection.exhaustionAt ?? last.expiresAt; return <path key={`projection-${n}`} d={`M${x(last.observedAt)},${y(last.remaining ?? 0)} L${x(end)},${y(projection.unusedAtExpiry)} L${x(last.expiresAt)},${y(0)}`} fill="none" stroke="#ef4444" strokeDasharray="5 4"><title>{t("credits.projected", "Projected expiry cliff")}</title></path>; })}
            {series.points.map((p, index) => <circle key={index} cx={x(p.observedAt)} cy={y(p.remaining ?? 0)} r="3" fill="currentColor"><title>{`${series.provider} ${p.observedAt}: ${p.remaining} ${panel.currency}`}</title></circle>)}
          </g>)}
        </svg>
        {[...new Map(panel.grants.map((p) => [`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`, p])).values()].map((p) => <p className="text-xs" key={`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`}>{t("credits.grant", "Grant")}: {p.provider} ({p.accountLabel}) {p.granted} {panel.currency} · {p.grantedAt?.slice(0, 10)}</p>)}
        {panel.series.map((s) => { const insight = creditSeriesInsight(s.points); return <p className="text-xs" key={`${s.provider}-${s.accountLabel}-${s.source}`}>{s.provider} ({s.accountLabel}, {s.source === "user" ? t("credits.estimated", "estimated") : t("credits.official", "official")}) {insight && `· ${t("credits.rate", "Spend rate")}: ${insight.spendPerDay.toFixed(2)} ${panel.currency}/day`}{insight?.exhaustionAt && ` · ${t("credits.exhaustion", "Projected exhaustion")}: ${insight.exhaustionAt.slice(0, 10)}`}{insight?.unusedAtExpiry != null && ` · ${insight.unusedAtExpiry.toFixed(2)} ${panel.currency} ${t("credits.unused", "projected unused at expiry")}`}</p>; })}
      </div>;
    })}
  </section>;
}
