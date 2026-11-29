// Currency-separated credit series, shared by browser and offline report hosts.
import { creditProjection, type CreditRecord } from "@kuota/core";
export function creditPanels(records: readonly CreditRecord[]) {
  const currencies = [...new Set(records.flatMap((row) => row.currency && (row.remaining !== null && row.status === "ok" || row.grantedAt && row.granted !== null) ? [row.currency] : []))].sort();
  return currencies.map((currency) => {
    const rows = records.filter((row) => row.currency === currency && row.remaining !== null && row.status === "ok");
    const names = [...new Set(rows.map((row) => JSON.stringify([row.provider, row.accountLabel, row.source])))].sort();
    const grants = records.filter((row) => row.currency === currency && row.grantedAt && row.granted !== null);
    return { currency, grants, series: names.map((name) => {
      const points = rows.filter((row) => JSON.stringify([row.provider, row.accountLabel, row.source]) === name).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
      return { provider: points[0]!.provider, accountLabel: points[0]!.accountLabel, source: points[0]!.source, points };
    }) };
  });
}

export function creditSegments(points: readonly CreditRecord[]): CreditRecord[][] {
  const segments: CreditRecord[][] = [];
  for (const row of points) {
    const current = segments.at(-1), previous = current?.at(-1);
    if (!current || (previous?.expiresAt && previous.expiresAt !== row.expiresAt)) segments.push([row]);
    else current.push(row);
  }
  return segments;
}

/** Self-contained SVG suitable for offline HTML exports. */
export function creditsHtml(records: readonly CreditRecord[]): string {
  const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const panels = creditPanels(records);
  if (!panels.length) return '<section><h2>Credits &amp; Wallets</h2><p>No credit history.</p></section>';
  return `<section><h2>Credits &amp; Wallets</h2>${panels.map((panel) => {
    const points = [...panel.series.flatMap((series) => series.points), ...panel.grants];
    const times = points.flatMap((p) => [Date.parse(p.observedAt), ...(p.grantedAt ? [Date.parse(p.grantedAt)] : []), ...(p.expiresAt ? [Date.parse(p.expiresAt)] : [])]).filter(Number.isFinite);
    const min = Math.min(...times), max = Math.max(...times), high = Math.max(1, ...points.map((p) => Math.max(p.remaining ?? 0, p.granted ?? 0)));
    const x = (date: string) => 50 + (Date.parse(date) - min) / Math.max(1, max - min) * 700;
    const y = (value: number) => 170 - value / high * 140;
    const lines = panel.series.map((series, i) => creditSegments(series.points).map((segment) => `<polyline fill="none" stroke="${["#0284c7", "#d97706", "#7c3aed", "#059669"][i % 4]}" stroke-width="3" points="${segment.map((p) => `${x(p.observedAt)},${y(p.remaining ?? 0)}`).join(" ")}"/>`).join("")).join("");
    const markers = [...new Map(points.filter((p) => p.grantedAt && p.granted !== null).map((p) => [`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`, p])).values()].map((p) => `<line x1="${x(p.grantedAt!)}" x2="${x(p.grantedAt!)}" y1="${y(0)}" y2="${y(p.granted!)}" stroke="#16a34a"><title>Grant: ${esc(p.provider)} (${esc(p.accountLabel)}): ${p.granted} ${esc(panel.currency)}</title></line>`).join("");
    const projections = panel.series.flatMap((series) => creditSegments(series.points)).map((segment) => { const last = segment.at(-1), projection = creditSeriesInsight(segment); if (!last?.expiresAt || projection?.unusedAtExpiry == null) return ""; const end = projection.exhaustionAt ?? last.expiresAt; return `<path d="M${x(last.observedAt)},${y(last.remaining ?? 0)} L${x(end)},${y(projection.unusedAtExpiry)} L${x(last.expiresAt)},${y(0)}" fill="none" stroke="#ef4444" stroke-dasharray="5 4"><title>Projected expiry: ${esc(last.expiresAt)}</title></path>`; }).join("");
    const grantList = [...new Map(panel.grants.map((p) => [`${p.provider}-${p.accountLabel}-${p.source}-${p.grantedAt}`, p])).values()].map((p) => `<p>Grant: ${esc(p.provider)} (${esc(p.accountLabel)}) ${p.granted} ${esc(panel.currency)} · ${esc(p.grantedAt ?? "")}</p>`).join("");
    const summaries = panel.series.map((series) => { const insight = creditSeriesInsight(series.points); return `<p>${esc(series.provider)} (${esc(series.accountLabel)}, ${esc(series.source)})${insight ? ` · Spend rate: ${insight.spendPerDay.toFixed(2)} ${esc(panel.currency)}/day` : ""}${insight?.unusedAtExpiry != null ? ` · ${insight.unusedAtExpiry.toFixed(2)} ${esc(panel.currency)} projected unused at expiry` : ""}${insight?.exhaustionAt ? ` · Projected exhaustion ${esc(insight.exhaustionAt)}` : ""}</p>`; }).join("");
    return `<h3>${esc(panel.currency)}</h3><svg viewBox="0 0 800 200" role="img" aria-label="${esc(panel.currency)} balance history"><path d="M50 20V170H750" fill="none" stroke="currentColor"/><text x="0" y="25" fill="currentColor">${high.toFixed(2)}</text>${markers}${lines}${projections}</svg>${grantList}${summaries}`;
  }).join("")}</section>`;
}

export function creditSeriesInsight(points: readonly CreditRecord[]) {
  const latest = points.at(-1), previous = points.at(-2);
  if (!latest || !previous || latest.remaining === null || previous.remaining === null || latest.expiresAt !== previous.expiresAt || latest.remaining > previous.remaining) return null;
  const days = (Date.parse(latest.observedAt) - Date.parse(previous.observedAt)) / 86_400_000;
  if (!(days > 0)) return null;
  const spendPerDay = (previous.remaining - latest.remaining) / days;
  return { spendPerDay, ...creditProjection(latest.remaining, spendPerDay, latest.expiresAt, new Date(latest.observedAt)) };
}
