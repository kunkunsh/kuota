// Renders offline evidence tables for capacity, the model catalog, and data sources.
import type { DurabilityReport } from "@kuota/core";

type Capability = DurabilityReport["capability"];
type View = {
  escape: (value: string) => string;
  when: (value: string, zone: string) => string;
  name: (provider: string) => string;
  compact: Intl.NumberFormat;
  exact: Intl.NumberFormat;
};

export const durabilityEvidenceStyles = `
.report-nav{display:flex;flex-wrap:wrap;gap:18px;margin-top:14px}
.sources td{vertical-align:top}.sources code{overflow-wrap:anywhere;color:var(--q-report-text);font-size:12px}
.evidence-section{scroll-margin-top:12px}.capacity td:first-child{min-width:210px}
`;

export function capabilitySection(report: DurabilityReport, view: View): string {
  const { escape, compact, name, when } = view;
  const rows = new Map<string, DurabilityReport["windows"][number]>();
  for (const w of report.windows) {
    if (w.durationMs !== 604_800_000 || (!w.observedInterval.weeklyCapacityCapability && !w.fullEpoch)) continue;
    const key = `${w.provider}:${w.windowId}`;
    const existing = rows.get(key);
    if (!existing || w.lastAt > existing.lastAt) rows.set(key, w);
  }
  const { benchmarks } = report.capabilityCatalog;
  const scores = new Map<string, { intelligence?: number; coding?: number }>(Object.entries(benchmarks.scores));
  const counts = (counters: Capability["raw"]) => `${compact.format(counters.freshInput)} in · ${compact.format(counters.output)} out`;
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
    <p class="muted">Fresh input (uncached input + cache writes) and output. Catalog v${report.capabilityCatalog.version} uses owner-supplied weights. Tier S includes frontier models, A includes coding workhorses, and B includes lightweight models.</p>
    <div class="table"><table><thead><tr><th>Lookback</th>${headings}</tr></thead><tbody><tr><td>Local usage</td>${columns(report.capability)}</tr></tbody></table></div>
    <p class="muted">Unmapped usage stays in raw totals · ${counts(report.capability.unmapped)}.</p>
    <h3>Projected capacity at 100% of a weekly quota</h3>
    ${capacity ? `<div class="table"><table class="capacity"><thead><tr><th>Quota / Basis</th>${headings}</tr></thead><tbody>${capacity}</tbody></table></div>`
      : '<p class="muted">No comparable weekly estimates in this range.</p>'}
    <details><summary>Catalog weights and AA reference</summary>
      <p class="muted">${escape(benchmarks.label)} · <a rel="noopener noreferrer" href="${escape(benchmarks.intelligenceSource)}">Intelligence v${benchmarks.intelligenceVersion}</a> · <a rel="noopener noreferrer" href="${escape(benchmarks.codingSource)}">Coding v${benchmarks.codingVersion}</a></p>
      <div class="table"><table><thead><tr><th>Model</th><th>Tier</th><th>Sol weight</th><th>AA Intelligence</th><th>AA Coding</th><th>Notes</th></tr></thead>
      <tbody>${report.capabilityCatalog.entries.map((entry) => `<tr><td>${escape(entry.model)}${entry.variants ? "*" : ""}</td><td>${entry.tier}</td>
      <td>${entry.weight}×</td><td>${scores.get(entry.model)?.intelligence ?? "—"}</td><td>${scores.get(entry.model)?.coding ?? "—"}</td>
      <td>${"note" in entry ? escape(entry.note) : ""}</td></tr>`).join("")}</tbody></table></div></details></section>`;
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
