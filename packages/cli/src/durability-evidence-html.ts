// Renders offline-capable reset charts, capability comparisons, and source inventory.
import type { DurabilityReport } from "@kuota/core";

type Capability = DurabilityReport["capability"];
type Timeline = DurabilityReport["resetTimelines"][number];
type View = {
  escape: (value: string) => string;
  when: (value: string, zone: string) => string;
  name: (provider: string) => string;
  source: (source: Timeline["source"]) => string;
  compact: Intl.NumberFormat;
  exact: Intl.NumberFormat;
};

export const durabilityEvidenceStyles = `
.report-nav{display:flex;flex-wrap:wrap;gap:18px;margin-top:14px}
.reset-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.reset-grid .panel{padding-bottom:10px}.reset-chart{margin-top:7px}.reset-chart line{vector-effect:non-scaling-stroke}
.reset-chart g[tabindex]:focus{outline:2px solid var(--gold)}.reset-chart .reset-partial{color:var(--gold)}
.reset-chart .reset-standard{color:var(--violet)}.reset-chart circle{fill:var(--cyan)}
.reset-key{display:flex;gap:18px;flex-wrap:wrap;font-size:12px}.reset-key span:before{content:"";display:inline-block;width:15px;margin-right:6px;vertical-align:middle;border-top:2px solid var(--cyan)}
.reset-key .standard:before{border-color:var(--violet);border-top-style:dashed}.reset-key .partial:before{border-color:var(--gold);border-top-style:dashed}
.sources td{vertical-align:top}.sources code{overflow-wrap:anywhere;color:var(--cyan);font-size:12px}
.evidence-section{scroll-margin-top:12px}.capacity td:first-child{min-width:210px}
@media(max-width:760px){.reset-grid{grid-template-columns:1fr}}
`;

function resetPlot(timeline: Timeline, report: DurabilityReport, view: View): string {
  const { escape, exact, when } = view;
  const min = Date.parse(report.from);
  const max = Date.parse(report.generatedAt);
  const x = (at: string) => 48 + 508 * (Date.parse(at) - min) / Math.max(1, max - min);
  const y = (remaining: number) => 124 - remaining * 1.08;
  const sampleTraces = timeline.traces.map((trace) => {
    const path = trace.map((point) => `${x(point.at)},${y(point.remainingPercent)}`).join(" ");
    const interval = Math.max(1, Math.ceil(trace.length / 18));
    const points = trace.filter((_, index) => index % interval === 0 || index === trace.length - 1);
    return `<polyline points="${path}" fill="none" stroke="var(--cyan)" stroke-width="2"
      vector-effect="non-scaling-stroke"/>${points.map((point) =>
        `<circle cx="${x(point.at)}" cy="${y(point.remainingPercent)}" r="2.4"><title>${escape(point.at)} · ${exact.format(point.remainingPercent)}% remaining · ${escape(view.source(timeline.source))}</title></circle>`,
      ).join("")}`;
  }).join("");
  const markers = timeline.resets.map((reset) => {
    const timestamp = `${when(reset.at, report.timezone)} (${reset.at})`;
    const method = {
      "claude-desktop-observed": "Claude Desktop observation",
      "fixed-window-reset": "Fixed-window reset timestamp",
      "fixed-window-start": "Inferred from reset timestamp minus seven days",
    }[reset.source];
    const before = reset.beforeRemaining === null ? "prior reading unavailable" : `${exact.format(reset.beforeRemaining)}%`;
    const label = `${reset.kind === "standard" ? "Standard reset" : "Extra / partial reset"} · ${timestamp} · ${before} → ${exact.format(reset.afterRemaining)}% remaining · ${method}${reset.corroborationAt ? ` · Claude Code notice: ${reset.corroborationAt}` : ""}`;
    const px = x(reset.at);
    return `<g class="reset-${reset.kind}" tabindex="0" aria-label="${escape(label)}"><title>${escape(label)}</title>
      <rect x="${px - 5}" y="15" width="10" height="109" fill="transparent"/>
      <line x1="${px}" y1="16" x2="${px}" y2="124" stroke="currentColor" stroke-dasharray="4 4" opacity=".7"/>
      ${reset.beforeRemaining === null
        ? `<circle cx="${px}" cy="${y(reset.afterRemaining)}" r="3" style="fill:currentColor"/>`
        : `<line x1="${px}" y1="${y(reset.beforeRemaining)}" x2="${px}" y2="${y(reset.afterRemaining)}" stroke="currentColor" stroke-width="2.5"/>`}
      <path d="M${px - 3} 12h6l-3 4z" fill="currentColor"/></g>`;
  }).join("");
  const label = (at: number) => escape(new Intl.DateTimeFormat("en-GB", {
    timeZone: report.timezone, month: "short", day: "numeric",
  }).format(at));
  return `<svg class="chart reset-chart" viewBox="0 0 572 151" role="group" aria-label="Remaining quota over time">
    <path class="axis" d="M48 16H556 M48 70H556 M48 124H556" fill="none"/>
    <text x="0" y="20">100%</text><text x="7" y="74">50%</text><text x="14" y="128">0%</text>
    ${sampleTraces}${markers}
    <text x="48" y="146">${label(min)}</text><text x="302" y="146" text-anchor="middle">${label((min + max) / 2)}</text>
    <text x="556" y="146" text-anchor="end">${label(max)}</text></svg>`;
}

export function resetSection(report: DurabilityReport, view: View): string {
  const { escape, name, source } = view;
  const primary = new Map<string, Timeline>();
  const secondary: Timeline[] = [];
  const priority = { "claude-desktop": 3, "codex-session": 3, journal: 2, "codex-archive": 1 };
  for (const row of report.resetTimelines) {
    const key = `${row.provider}:${row.windowId}`;
    const previous = primary.get(key);
    if (!previous) primary.set(key, row);
    else if (priority[row.source] > priority[previous.source]) {
      primary.set(key, row);
      secondary.push(previous);
    } else secondary.push(row);
  }
  const card = (row: Timeline) => `<article class="panel"><h3>${escape(name(row.provider))} · ${escape(row.windowId)}</h3>
    <small>${escape(source(row.source))} · ${row.resets.length} reset markers${row.unverifiedScope ? " · scope unverified" : ""}</small>
    ${resetPlot(row, report, view)}</article>`;
  if (!primary.size) return "";
  return `<section class="section evidence-section" id="quota-resets"><h2>Remaining quota &amp; resets</h2>
    <p class="muted">Weekly remaining percentage across epochs. Fixed-window markers use the scheduled boundary or an inferred start when prior readings are unavailable. Claude markers use the first observation after the drop.</p>
    <p class="reset-key"><span>Observed remaining</span><span class="standard">Standard reset</span><span class="partial">Extra / partial reset</span></p>
    <div class="reset-grid">${[...primary.values()].map(card).join("")}</div>
    ${secondary.length ? `<details><summary>Other quota sources</summary><div class="reset-grid">${secondary.map(card).join("")}</div></details>` : ""}</section>`;
}

export function capabilitySection(report: DurabilityReport, view: View): string {
  const { escape, compact, name, when } = view;
  const rows = new Map<string, DurabilityReport["windows"][number]>();
  for (const w of report.windows) {
    if (w.durationMs !== 604_800_000 || (!w.observedInterval.weeklyCapacityCapability && !w.fullEpoch)) continue;
    const key = `${w.provider}:${w.windowId}`;
    const existing = rows.get(key);
    if (!existing || w.lastAt > existing.lastAt) rows.set(key, w);
  }
  const counts = (counters: Capability["raw"]) => `${compact.format(counters.uncachedInput)} in · ${compact.format(counters.output)} out`;
  const columns = (comparison: Capability) =>
    `<td>${counts(comparison.raw)}</td><td>${counts(comparison.tierSA)}</td><td>${counts(comparison.solEquivalent)}</td>`;
  const headings = '<th>Raw</th><th>Tier S+A</th><th>Sol-equivalent</th>';
  const capacity = [...rows.values()].flatMap((row) => {
    const label = `${escape(name(row.provider))} · ${escape(row.windowId)}`;
    const observed = row.observedInterval.weeklyCapacityCapability;
    const full = row.fullEpoch;
    return [
      observed ? `<tr><td>${label}<br><small>Observed interval · ${escape(when(row.firstAt, report.timezone))} → ${escape(when(row.lastAt, report.timezone))}</small></td>${columns(observed)}</tr>` : "",
      full ? `<tr><td>${label}<br><small>Full epoch · ${full.basis === "observed-zero-sample" ? "observed zero" : "inferred zero"} · ${escape(when(full.startAt, report.timezone))}</small></td>${columns(full.capability)}</tr>` : "",
    ];
  }).join("");
  return `<section class="panel section evidence-section" id="capability"><h2>Capability tiers &amp; Sol-equivalent tokens</h2>
    <p class="muted">Uncached input and output. Catalog v${report.capabilityCatalog.version} uses owner-supplied weights. Tier S includes frontier models, A includes coding workhorses, and B includes lightweight models.</p>
    <div class="table"><table><thead><tr><th>Lookback</th>${headings}</tr></thead><tbody><tr><td>Local usage</td>${columns(report.capability)}</tr></tbody></table></div>
    <p class="muted">Unmapped usage stays in raw totals · ${counts(report.capability.unmapped)}.</p>
    <h3>Projected capacity at 100% of a weekly quota</h3>
    ${capacity ? `<div class="table"><table class="capacity"><thead><tr><th>Quota / Basis</th>${headings}</tr></thead><tbody>${capacity}</tbody></table></div>`
      : '<p class="muted">No comparable weekly estimates in this range.</p>'}
    <details><summary>Catalog weights and AA reference</summary><div class="table"><table><thead><tr><th>Model</th><th>Tier</th><th>Sol weight</th><th>Notes</th></tr></thead>
      <tbody>${report.capabilityCatalog.entries.map((entry) => `<tr><td>${escape(entry.model)}${entry.variants ? "*" : ""}</td><td>${entry.tier}</td>
      <td>${entry.weight}×</td><td>${"note" in entry ? escape(entry.note) : ""}</td></tr>`).join("")}</tbody></table></div></details></section>`;
}

export function provenanceSection(report: DurabilityReport, view: View): string {
  const { escape, name, when, exact } = view;
  if (!report.sources.length) return "";
  return `<section class="panel section evidence-section" id="sources"><h2>Where quota &amp; token data comes from</h2>
    <p class="muted">Counts are per source within the selected lookback. Mirrored data can appear in multiple sources.</p>
    <div class="table"><table class="sources"><thead><tr><th>Provider / Data</th><th>Local source / Parser</th><th>Samples</th><th>Latest observation</th></tr></thead><tbody>
    ${[...report.sources].sort((a, b) => a.provider.localeCompare(b.provider) || a.kind.localeCompare(b.kind)).map((row) =>
      `<tr><td>${escape(name(row.provider))}<br><small>${escape(row.kind)}</small></td><td><code>${escape(row.path)}</code><br><span class="muted">${escape(row.method)}</span></td>
      <td class="num">${exact.format(row.sampleCount)}${row.readFailures ? `<br><small>${row.readFailures} read issues</small>` : ""}</td><td>${row.latestObservationAt
        ? `<time datetime="${escape(row.latestObservationAt)}" title="${escape(row.latestObservationAt)}">${escape(when(row.latestObservationAt, report.timezone))}</time>`
        : "—"}</td></tr>`).join("")}
    </tbody></table></div></section>`;
}
